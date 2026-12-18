//! Local counters observe live turns only. No history scans, transcript access or background uploads.
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use piui_nano::account::business::{BusinessScope, BusinessStamp, CounterState, Source};
use piui_runtime::workspace_usage::NativeUsage;
use sha2::{Digest, Sha256};

use super::{
    HarnessKind, LiveState, PersistedSession, SessionStatus, WorkspaceHost, WorkspaceHostInner,
    is_nano_model,
};

/// Largest integer that can pass a JS number preview without rounding.
const MAX_EXACT_JS_INTEGER: u64 = (1 << 53) - 1;

#[derive(Default)]
pub(super) struct NativeCounters(Mutex<Vec<Counter>>);

struct Counter {
    generation: BusinessStamp,
    since: String,
    source: Source,
    scope: BusinessScope,
    version: String,
    live: HashSet<String>,
    readings: Readings,
}

#[derive(Default)]
struct Readings {
    published_at_start: Option<u64>,
    // Only eligible changes per native receipt, held in this process.
    deltas: HashMap<[u8; 32], Option<u64>>,
}

impl Counter {
    fn matches(&self, scope: &BusinessScope, state: &CounterState) -> bool {
        self.scope.workspace_id == scope.workspace_id
            && Some(&self.since) == state.since_utc.as_ref()
            && self.scope.device_id == scope.device_id
            && self.source == state.source
            && self.version == state.version
    }
}

impl Readings {
    fn value(&self) -> Option<u64> {
        if self.deltas.is_empty() {
            return self.published_at_start;
        }
        let mut used = self.published_at_start.unwrap_or(0);
        for &change in self.deltas.values() {
            used = used.checked_add(change?)?;
        }
        (used <= MAX_EXACT_JS_INTEGER).then_some(used)
    }
}

impl WorkspaceHost {
    pub(crate) fn refresh_counter_scope(
        &self,
        scope: &BusinessScope,
        states: &[CounterState],
        generation: BusinessStamp,
    ) {
        if let Ok(mut active) = self.inner.business_counters.0.lock() {
            active.retain(|item| {
                item.generation == generation
                    && states
                        .iter()
                        .any(|row| row.enabled && row.available && item.matches(scope, row))
            });
        }
    }

    pub(crate) fn start_counter(
        &self,
        scope: &BusinessScope,
        row: &CounterState,
        generation: BusinessStamp,
    ) {
        // The usage window is a manual percent reading, never a token counter.
        if row.source == Source::CodexWindow {
            return;
        }
        if let Some(since) = &row.since_utc
            && let Ok(mut active) = self.inner.business_counters.0.lock()
        {
            active.retain(|item| {
                item.generation == generation
                    && (item.source != row.source || item.matches(scope, row))
            });
            if row.enabled
                && row.available
                && row.since_utc.is_some()
                && !active.iter().any(|item| item.matches(scope, row))
            {
                active.push(Counter {
                    since: since.clone(),
                    generation,
                    source: row.source,
                    scope: scope.clone(),
                    version: row.version.clone(),
                    live: HashSet::new(),
                    readings: Readings {
                        published_at_start: row
                            .snapshot
                            .as_ref()
                            .and_then(|s| s.published_tokens()),
                        ..Default::default()
                    },
                });
            }
        }
    }

    pub(crate) fn counting(&self, scope: &BusinessScope, state: &CounterState) -> bool {
        self.inner
            .business_counters
            .0
            .lock()
            .is_ok_and(|items| items.iter().any(|item| item.matches(scope, state)))
    }

    pub(crate) fn stop_counter(&self, scope: &BusinessScope, source: Source) {
        if let Ok(mut active) = self.inner.business_counters.0.lock() {
            active.retain(|item| {
                item.source != source
                    || item.scope.device_id != scope.device_id
                    || item.scope.workspace_id != scope.workspace_id
            });
        }
    }

    pub(crate) fn counter_preview(
        &self,
        scope: &BusinessScope,
        state: &CounterState,
    ) -> Option<u64> {
        if !state.enabled || !state.available {
            return None;
        }
        self.inner
            .business_counters
            .0
            .lock()
            .ok()?
            .iter()
            .find(|item| item.matches(scope, state))?
            .readings
            .value()
    }
}

/// Only a transition into a new live turn can join a counter. Opening a transcript
/// or opting in halfway through an already running turn cannot contribute receipts.
pub(super) fn transition(
    host: &WorkspaceHostInner,
    state: &LiveState,
    session_id: &str,
    next: SessionStatus,
) {
    let Ok(mut active) = host.business_counters.0.lock() else {
        return;
    };
    if active.is_empty() || state.orchestrated {
        return;
    }
    if next != SessionStatus::Running {
        for counter in active.iter_mut() {
            counter.live.remove(session_id);
        }
    } else if state
        .status
        .try_lock()
        .is_ok_and(|s| *s != SessionStatus::Running)
    {
        for counter in active.iter_mut() {
            counter.live.insert(session_id.to_owned());
        }
    }
}

pub(super) fn observe(
    host: &WorkspaceHostInner,
    state: &LiveState,
    record: &PersistedSession,
    usage: &NativeUsage,
) {
    if record.nano_connector
        || state.orchestrated
        || usage.id.is_empty()
        || is_nano_model(record.harness, record.model.as_ref())
        || !state
            .status
            .try_lock()
            .is_ok_and(|s| *s == SessionStatus::Running)
    {
        return;
    }
    let source = match record.harness {
        HarnessKind::Codex => Source::Codex,
        HarnessKind::ClaudeCode => Source::Claude,
        HarnessKind::Pi => Source::Pi,
        HarnessKind::PrimeAgent => Source::Prime,
        HarnessKind::Acp(_) => Source::Acp,
        _ => return,
    };
    let Ok(mut active) = host.business_counters.0.lock() else {
        return;
    };
    let Some(counter) = active
        .iter_mut()
        .find(|item| item.source == source && item.live.contains(&record.id))
    else {
        return;
    };
    let Some(nano) = host.nano.try_lock().ok().and_then(|s| s.clone()) else {
        return;
    };
    let Ok(account) = nano.live_account() else {
        return;
    };
    if account.business_custody(&counter.scope).ok() != Some(counter.generation) {
        return;
    }
    counter
        .readings
        .observe(source, &record.id, &record.usage, usage);
}

impl Readings {
    fn observe(
        &mut self,
        source: Source,
        session: &str,
        prior_usage: &[NativeUsage],
        usage: &NativeUsage,
    ) {
        let Some(amount) = usage.total_tokens else {
            return;
        };
        let mut hash = Sha256::new();
        for part in [session, usage.id.as_str()] {
            hash.update((part.len() as u64).to_be_bytes());
            hash.update(part.as_bytes());
        }
        let key: [u8; 32] = hash.finalize().into();
        let prior = prior_usage.iter().find(|row| row.id == usage.id);
        let first = match prior {
            Some(row) => match row.total_tokens {
                Some(total) => total,
                None => return,
            },
            // A first cumulative reading might include resumed history. Let the native registry
            // anchor it. Only a later change counts.
            // Codex reports a cumulative session total. ACP emits a new per-turn receipt.
            None if matches!(source, Source::Codex) || self.deltas.contains_key(&key) => return,
            None => 0,
        };
        // Compare with the native registry on every event. It also contains excluded turns
        // (for example a switch to a company model) which must never inflate this counter.
        if prior.is_some() && first >= amount && !self.deltas.contains_key(&key) {
            return;
        }
        let entry = self.deltas.entry(key).or_insert(Some(0));
        *entry = entry.and_then(|used| {
            if amount >= first {
                used.checked_add(amount - first)
            } else {
                used.checked_sub(first - amount)
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use piui_runtime::workspace_usage::merge_usage;

    fn record(
        readings: &mut Readings,
        prior: &mut Vec<NativeUsage>,
        source: Source,
        amount: Option<u64>,
    ) {
        let receipt = NativeUsage {
            id: "native-id".into(),
            input_tokens: None,
            output_tokens: None,
            cache_read_tokens: None,
            cache_write_tokens: None,
            total_tokens: amount,
        };
        readings.observe(source, "local", prior, &receipt);
        merge_usage(prior, receipt);
    }

    #[test]
    fn business_codex_ignores_history_and_replaces_corrections() {
        let mut seen = Readings::default();
        let mut prior = Vec::new();
        record(&mut seen, &mut prior, Source::Codex, Some(500));
        assert_eq!(seen.value(), None);
        for n in [520, 520, 530] {
            record(&mut seen, &mut prior, Source::Codex, Some(n));
            assert_eq!(seen.value(), Some(n - 500));
        }
        // An excluded model used the same cumulative receipt. The local registry still saw it.
        prior[0].total_tokens = Some(5_000);
        record(&mut seen, &mut prior, Source::Codex, Some(5_100));
        assert_eq!(seen.value(), Some(130));
        record(&mut seen, &mut prior, Source::Codex, Some(100));
        assert_eq!(seen.value(), None);
    }

    #[test]
    fn business_discrete_receipts_count_new_turns_once() {
        for source in [Source::Pi, Source::Prime, Source::Claude, Source::Acp] {
            let mut seen = Readings::default();
            let mut prior = Vec::new();
            for amount in [10, 10, 7] {
                record(&mut seen, &mut prior, source, Some(amount));
                assert_eq!(seen.value(), Some(amount));
            }
        }
    }

    #[test]
    fn business_record_uses_exact_numbers_and_keeps_unknown_separate() {
        let mut seen = Readings::default();
        record(&mut seen, &mut Vec::new(), Source::Acp, None);
        assert_eq!(seen.value(), None);
        let mut prior = Vec::new();
        seen.published_at_start = Some(5);
        for n in [0, 1, 1, 7] {
            record(&mut seen, &mut prior, Source::Acp, Some(n));
            assert_eq!(seen.value(), Some(n + 5));
        }
        record(
            &mut seen,
            &mut prior,
            Source::Acp,
            Some(MAX_EXACT_JS_INTEGER),
        );
        assert_eq!(seen.value(), None);
    }
}
