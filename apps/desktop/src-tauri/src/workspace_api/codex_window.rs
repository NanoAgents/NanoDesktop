//! A manual read of the account-wide Codex usage window (ADR-085).
//!
//! One button press asks one already running personal Codex chat. Nothing is
//! started, no second chat is tried and nothing is read in the background.
//! Only the last reading is kept, in this process, until it is shared once,
//! replaced by a newer read or invalidated.
use std::sync::{Arc, Mutex, MutexGuard};

use chrono::{DateTime, SecondsFormat, Utc};
use piui_nano::account::business::{BoundBusinessScope, BusinessScope, BusinessStamp};
use piui_runtime::workspace_runtime::{
    NativeAccountWindowReason, NativeAccountWindowV1, NativeRuntime,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{HarnessKind, SessionStatus, WorkspaceHost, is_nano_model, lock};

/// Why no reading is shown. Fixed codes; the interface explains each one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum CodexWindowReason {
    /// No personal Codex chat is open in this app.
    NoRunningCodex,
    /// Open chats use different Codex sign-ins; none is chosen for the person.
    SeveralAccounts,
    NotSubscription,
    NoWindow,
    UnsupportedVersion,
    NotRead,
    /// The Codex sign-in changed, or a newer read replaced this one.
    Changed,
    /// Codex returned a window that resets at or before the server time of
    /// this read, or that has already reset by the device clock.
    Outdated,
}

impl From<NativeAccountWindowReason> for CodexWindowReason {
    fn from(reason: NativeAccountWindowReason) -> Self {
        match reason {
            NativeAccountWindowReason::NotSubscription => Self::NotSubscription,
            NativeAccountWindowReason::NoWindow => Self::NoWindow,
            NativeAccountWindowReason::UnsupportedVersion => Self::UnsupportedVersion,
            NativeAccountWindowReason::NotRead => Self::NotRead,
            NativeAccountWindowReason::Changed => Self::Changed,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub(crate) enum CodexWindowView {
    #[serde(rename_all = "camelCase")]
    Available {
        reading_id: String,
        version: String,
        used_percent: u8,
        remaining_percent: u8,
        resets_at_utc: Option<String>,
        observed_at_utc: String,
    },
    Unavailable {
        reason: CodexWindowReason,
    },
}

/// The person's explicit share of exactly the values on screen.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CodexWindowShare {
    pub scope: BoundBusinessScope,
    pub version: String,
    pub reading_id: String,
    pub used_percent: u8,
    pub resets_at_utc: Option<String>,
    pub observed_at_utc: String,
}

/// A reading that matched the share request and is still current.
pub(crate) struct ConfirmedWindow {
    pub used_percent: u8,
    pub resets_at_utc: Option<String>,
    pub observed_at_utc: String,
    pub version: String,
    pub generation: BusinessStamp,
    resets_at: Option<DateTime<Utc>>,
}

impl ConfirmedWindow {
    /// False once the window this reading describes has reset.
    pub(crate) fn current(&self) -> bool {
        self.resets_at.is_none_or(|at| Utc::now() < at)
    }
}

struct Reading {
    id: String,
    scope: BusinessScope,
    generation: BusinessStamp,
    version: String,
    session_id: String,
    instance_id: Uuid,
    epoch: u64,
    used_percent: u8,
    resets_at: Option<DateTime<Utc>>,
    resets_at_utc: Option<String>,
    observed_at_utc: String,
}

struct Slot<T> {
    /// Bumped by every read, share and invalidation; a slower read that
    /// finishes after a newer action is discarded.
    serial: u64,
    reading: Option<T>,
}

impl<T> Default for Slot<T> {
    fn default() -> Self {
        Self {
            serial: 0,
            reading: None,
        }
    }
}

impl<T> Slot<T> {
    /// Starts a read: the previous reading is dropped even if this one fails.
    fn begin(&mut self) -> u64 {
        self.serial = self.serial.wrapping_add(1);
        self.reading = None;
        self.serial
    }

    /// Keeps the reading only if no newer read, share or invalidation began.
    fn store(&mut self, serial: u64, reading: T) -> bool {
        if self.serial != serial {
            return false;
        }
        self.reading = Some(reading);
        true
    }

    /// Single use, and also discards any read still in flight.
    fn take(&mut self) -> Option<T> {
        self.serial = self.serial.wrapping_add(1);
        self.reading.take()
    }
}

#[derive(Default)]
pub(super) struct LastReading(Mutex<Slot<Reading>>);

impl LastReading {
    fn slot(&self) -> MutexGuard<'_, Slot<Reading>> {
        self.0.lock().unwrap_or_else(|poison| poison.into_inner())
    }

    fn begin(&self) -> u64 {
        self.slot().begin()
    }

    fn store(&self, serial: u64, reading: Reading) -> bool {
        self.slot().store(serial, reading)
    }

    fn take(&self) -> Option<Reading> {
        self.slot().take()
    }
}

struct Source {
    session_id: String,
    instance_id: Uuid,
    runtime: Arc<NativeRuntime>,
}

/// The server's own time from the fresh consent row (`serverUtc`). It is sent
/// back as `observedAtUtc` with the server's digits, sub-second ones included,
/// so device clock drift can never make it lie in the server's future or
/// before the consent's `sinceUtc`.
pub(crate) struct ServerTime {
    text: String,
    at: DateTime<Utc>,
}

impl ServerTime {
    /// Accepts only an RFC 3339 UTC instant. Its digits are kept unchanged;
    /// the other valid UTC spellings (`z`, `+00:00`, a lowercase `t`) are
    /// normalized to `T…Z`, the one form the server reads back as UTC.
    /// `-00:00` (unknown offset), other offsets and a space separator are refused.
    pub(crate) fn parse(text: &str) -> Option<Self> {
        let stem = text
            .strip_suffix('Z')
            .or_else(|| text.strip_suffix('z'))
            .or_else(|| text.strip_suffix("+00:00"))?;
        let (date, time) = (stem.get(..10)?, stem.get(10..)?);
        let time = time.strip_prefix('T').or_else(|| time.strip_prefix('t'))?;
        let text = format!("{date}T{time}Z");
        let at = DateTime::parse_from_rfc3339(&text).ok()?;
        Some(Self {
            at: at.with_timezone(&Utc),
            text,
        })
    }
}

/// A live chat that is not part of a coordinated or pooled run (whose shared
/// transport does not deliver sign-in changes) and whose bridge is up. Callers
/// also exclude pipeline runs and Fusion sidekicks.
fn personal_bridge(slot: &super::LiveSession) -> bool {
    !slot.state.orchestrated
        && lock(&slot.state.status).is_ok_and(|status| {
            matches!(
                *status,
                SessionStatus::Idle | SessionStatus::Running | SessionStatus::Stopping
            )
        })
}

fn utc(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Secs, true)
}

const fn unavailable(reason: CodexWindowReason) -> CodexWindowView {
    CodexWindowView::Unavailable { reason }
}

impl WorkspaceHost {
    /// Drops the last reading, e.g. when consent is withdrawn or lost.
    pub(crate) fn forget_codex_window(&self) {
        drop(self.inner.codex_window.take());
    }

    /// The one running personal Codex source, chosen without asking any chat.
    /// Only an ordinary open chat qualifies: coordinated, pooled or pipeline
    /// runs and Fusion sidekicks never do. Ordinary chats share the person's
    /// own native home and sign-in, so any of them gives the same account
    /// answer. A chat on the app-owned profile of a transferred session may be
    /// signed in differently: when both kinds are open, no source is guessed.
    fn codex_window_source(&self) -> Result<Source, CodexWindowReason> {
        let live: Vec<(String, Uuid, Arc<NativeRuntime>, bool)> = lock(&self.inner.live)
            .map_err(|_| CodexWindowReason::NotRead)?
            .iter()
            .filter(|(_, slot)| personal_bridge(slot))
            .map(|(id, slot)| {
                (
                    id.clone(),
                    slot.instance_id,
                    Arc::clone(&slot.runtime),
                    slot.state.managed_profile,
                )
            })
            .collect();
        let mut eligible = {
            let registry = lock(&self.inner.registry).map_err(|_| CodexWindowReason::NotRead)?;
            live.into_iter()
                .filter(|(id, ..)| {
                    registry.session(id).is_some_and(|record| {
                        record.harness == HarnessKind::Codex
                            && record.run_id.is_none()
                            && !record.nano_connector
                            && !is_nano_model(record.harness, record.model.as_ref())
                    })
                })
                .collect::<Vec<_>>()
        };
        // Outside the registry lock: Fusion hooks take their own locks.
        eligible.retain(|(id, ..)| !self.is_fusion_sidekick(id));
        eligible.sort_by(|a, b| a.0.cmp(&b.0));
        let Some(profile) = eligible.first().map(|item| item.3) else {
            return Err(CodexWindowReason::NoRunningCodex);
        };
        if eligible.iter().any(|item| item.3 != profile) {
            return Err(CodexWindowReason::SeveralAccounts);
        }
        let (session_id, instance_id, runtime, _) = eligible.swap_remove(0);
        Ok(Source {
            session_id,
            instance_id,
            runtime,
        })
    }

    /// The same open personal bridge the reading came from, if still running.
    fn live_runtime_instance(
        &self,
        session_id: &str,
        instance_id: Uuid,
    ) -> Option<Arc<NativeRuntime>> {
        let runtime = lock(&self.inner.live)
            .ok()?
            .get(session_id)
            .filter(|slot| slot.instance_id == instance_id && personal_bridge(slot))
            .map(|slot| Arc::clone(&slot.runtime))?;
        (!self.is_fusion_sidekick(session_id)).then_some(runtime)
    }

    /// One explicit read. A failure never falls back to another chat.
    /// `observed` is the server time of the consent row fetched for this read.
    pub(crate) async fn read_codex_window(
        &self,
        scope: &BusinessScope,
        version: &str,
        generation: BusinessStamp,
        observed: ServerTime,
    ) -> CodexWindowView {
        let serial = self.inner.codex_window.begin();
        let source = match self.codex_window_source() {
            Ok(source) => source,
            Err(reason) => return unavailable(reason),
        };
        let answer = source.runtime.account_window_v1().await;
        let (used_percent, resets_at, epoch) = match answer {
            Ok(NativeAccountWindowV1::Available {
                used_percent,
                resets_at,
                epoch,
            }) => (used_percent, resets_at, epoch),
            Ok(NativeAccountWindowV1::Unavailable(reason)) => return unavailable(reason.into()),
            Err(_) => return unavailable(CodexWindowReason::NotRead),
        };
        let resets_at = match resets_at.map(|seconds| DateTime::from_timestamp(seconds, 0)) {
            None => None,
            Some(Some(at)) => Some(at),
            Some(None) => return unavailable(CodexWindowReason::UnsupportedVersion),
        };
        // The server refuses a reading observed at or after its own reset;
        // the device clock is checked too, as before sharing.
        if resets_at.is_some_and(|at| at <= observed.at || at <= Utc::now()) {
            return unavailable(CodexWindowReason::Outdated);
        }
        // The answer belongs to this chat's bridge only while it is still open.
        if self
            .live_runtime_instance(&source.session_id, source.instance_id)
            .is_none()
        {
            return unavailable(CodexWindowReason::NoRunningCodex);
        }
        let reading = Reading {
            id: Uuid::new_v4().to_string(),
            scope: scope.clone(),
            generation,
            version: version.to_owned(),
            session_id: source.session_id,
            instance_id: source.instance_id,
            epoch,
            used_percent,
            resets_at,
            resets_at_utc: resets_at.map(utc),
            observed_at_utc: observed.text,
        };
        let view = CodexWindowView::Available {
            reading_id: reading.id.clone(),
            version: reading.version.clone(),
            used_percent,
            remaining_percent: 100 - used_percent,
            resets_at_utc: reading.resets_at_utc.clone(),
            observed_at_utc: reading.observed_at_utc.clone(),
        };
        if self.inner.codex_window.store(serial, reading) {
            view
        } else {
            unavailable(CodexWindowReason::Changed)
        }
    }

    /// Consumes the last reading (single use, even when it does not match) and
    /// returns it only when it is exactly the one shown, its chat is still the
    /// same open bridge, the Codex sign-in did not change (the bridge confirms
    /// it with one `account/read`) and its window has not reset.
    pub(crate) async fn take_codex_window(
        &self,
        request: &CodexWindowShare,
    ) -> Option<ConfirmedWindow> {
        let reading = self.inner.codex_window.take()?;
        if reading.id != request.reading_id
            || reading.scope.workspace_id != request.scope.workspace_id
            || reading.scope.device_id != request.scope.device_id
            || reading.version != request.version
            || reading.used_percent != request.used_percent
            || reading.resets_at_utc != request.resets_at_utc
            || reading.observed_at_utc != request.observed_at_utc
        {
            return None;
        }
        let runtime = self.live_runtime_instance(&reading.session_id, reading.instance_id)?;
        if runtime.account_epoch_v1().await.ok()? != reading.epoch {
            return None;
        }
        let confirmed = ConfirmedWindow {
            used_percent: reading.used_percent,
            resets_at_utc: reading.resets_at_utc,
            observed_at_utc: reading.observed_at_utc,
            version: reading.version,
            generation: reading.generation,
            resets_at: reading.resets_at,
        };
        confirmed.current().then_some(confirmed)
    }
}

#[cfg(test)]
mod tests {
    use super::{ServerTime, Slot};

    #[test]
    fn server_time_is_kept_verbatim_with_microseconds() {
        let time = ServerTime::parse("2026-12-17T00:15:00.123456Z").unwrap();
        assert_eq!(time.text, "2026-12-17T00:15:00.123456Z");
        assert_eq!(time.at.timestamp_subsec_micros(), 123_456);
        assert!(ServerTime::parse("2026-12-17T03:15:00.123456+03:00").is_none());
        assert!(ServerTime::parse("2026-12-17 00:15:00").is_none());
        assert!(ServerTime::parse("").is_none());
    }

    #[test]
    fn server_time_normalizes_other_utc_spellings_to_z_keeping_digits() {
        for (text, normal) in [
            ("2026-12-17T00:15:00+00:00", "2026-12-17T00:15:00Z"),
            (
                "2026-12-17T00:15:00.1234567+00:00",
                "2026-12-17T00:15:00.1234567Z",
            ),
            ("2026-12-17t00:15:00.5z", "2026-12-17T00:15:00.5Z"),
        ] {
            let time = ServerTime::parse(text).unwrap();
            assert_eq!(time.text, normal);
            assert_eq!(time.at, ServerTime::parse(normal).unwrap().at);
        }
        let ticks = ServerTime::parse("2026-12-17T00:15:00.1234567+00:00").unwrap();
        assert_eq!(ticks.at.timestamp_subsec_nanos(), 123_456_700);
        // Unknown offset, a space separator and a missing offset are refused.
        assert!(ServerTime::parse("2026-12-17T00:15:00-00:00").is_none());
        assert!(ServerTime::parse("2026-12-17 00:15:00Z").is_none());
        assert!(ServerTime::parse("2026-12-17T00:15:00").is_none());
        assert!(ServerTime::parse("2026-12-17T25:15:00Z").is_none());
    }

    #[test]
    fn last_reading_is_single_use() {
        let mut slot = Slot::default();
        let serial = slot.begin();
        assert!(slot.store(serial, 37));
        assert_eq!(slot.take(), Some(37));
        assert_eq!(slot.take(), None);
    }

    #[test]
    fn a_newer_read_replaces_and_discards_a_slower_one() {
        let mut slot = Slot::default();
        let first = slot.begin();
        assert!(slot.store(first, 10));
        let slower = slot.begin();
        let newer = slot.begin();
        // Starting a read drops the previous reading even if the read fails.
        assert!(!slot.store(slower, 20));
        assert_eq!(slot.reading, None);
        assert!(slot.store(newer, 30));
        assert_eq!(slot.take(), Some(30));
    }

    #[test]
    fn an_invalidation_during_a_read_discards_its_result() {
        let mut slot = Slot::default();
        let serial = slot.begin();
        // Consent lost, a share attempt or sign-out while Codex answers.
        assert_eq!(slot.take(), None);
        assert!(!slot.store(serial, 37));
        assert_eq!(slot.take(), None);
    }

    #[test]
    fn the_read_serial_survives_wrapping() {
        let mut slot = Slot {
            serial: u64::MAX,
            reading: None,
        };
        let serial = slot.begin();
        assert_eq!(serial, 0);
        assert!(slot.store(serial, 1));
        assert_eq!(slot.take(), Some(1));
        assert!(!slot.store(serial, 2));
    }
}
