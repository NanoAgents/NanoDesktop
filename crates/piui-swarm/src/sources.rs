//! How many agents one sign-in carries at once.
//!
//! A source starts with one agent. Every first answer from its model opens one
//! more slot, so the count doubles while nothing is refused. A confirmed limit
//! stops new launches until it ends, then the climb starts over and turns
//! slow at half of the count that was refused.

use std::collections::HashMap;
use std::time::Duration;
use tokio::time::Instant;

const FIRST_PAUSE: Duration = Duration::from_secs(30);
const LONGEST_PAUSE: Duration = Duration::from_secs(30 * 60);
const CEILING: u32 = 100;

#[derive(Clone, Debug)]
struct Source {
    running: u32,
    slots: u32,
    /// Below it every first answer opens a slot; above it a finished agent does.
    knee: u32,
    limited_until: Option<Instant>,
    /// Limits in a row without a finished agent between them.
    strikes: u32,
}

impl Default for Source {
    fn default() -> Self {
        Self {
            running: 0,
            slots: 1,
            knee: CEILING,
            limited_until: None,
            strikes: 0,
        }
    }
}

/// Shared by every run of the app: two swarms on one subscription share it.
#[derive(Debug, Default)]
pub struct Sources {
    map: HashMap<String, Source>,
}

impl Sources {
    #[must_use]
    pub fn limited_until(&self, id: &str, now: Instant) -> Option<Instant> {
        self.map
            .get(id)
            .and_then(|source| source.limited_until)
            .filter(|until| *until > now)
    }

    #[must_use]
    pub fn free(&self, id: &str, now: Instant) -> bool {
        self.limited_until(id, now).is_none()
            && self
                .map
                .get(id)
                .is_none_or(|source| source.running < source.slots)
    }

    pub fn started(&mut self, id: &str) {
        self.map.entry(id.to_owned()).or_default().running += 1;
    }

    /// The model produced its first output for one agent.
    pub fn answered(&mut self, id: &str) {
        let source = self.map.entry(id.to_owned()).or_default();
        if source.slots < source.knee {
            source.slots = (source.slots + 1).min(CEILING);
        }
    }

    pub fn finished(&mut self, id: &str) {
        let source = self.map.entry(id.to_owned()).or_default();
        source.running = source.running.saturating_sub(1);
        source.strikes = 0;
        if source.slots >= source.knee {
            source.slots = (source.slots + 1).min(CEILING);
        }
    }

    /// The agent ended without telling anything about the source.
    pub fn released(&mut self, id: &str) {
        let source = self.map.entry(id.to_owned()).or_default();
        source.running = source.running.saturating_sub(1);
    }

    /// A confirmed provider limit; `wait` is the provider's own reset time.
    pub fn limited(&mut self, id: &str, wait: Option<Duration>, now: Instant) {
        let source = self.map.entry(id.to_owned()).or_default();
        source.running = source.running.saturating_sub(1);
        // Agents already running meet the same limit; it counts once.
        if source.limited_until.is_some_and(|until| until > now) {
            if let Some(wait) = wait {
                source.limited_until = source.limited_until.max(Some(now + wait));
            }
            return;
        }
        source.strikes = source.strikes.saturating_add(1);
        source.knee = (source.slots / 2).max(1);
        source.slots = 1;
        let pause = FIRST_PAUSE
            .saturating_mul(1 << (source.strikes - 1).min(10))
            .min(LONGEST_PAUSE);
        source.limited_until = Some(now + wait.unwrap_or(pause).max(Duration::from_secs(1)));
    }

    /// The person asked to go on: try the source again now.
    pub fn forget_limit(&mut self, id: &str) {
        if let Some(source) = self.map.get_mut(id) {
            source.limited_until = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn slots_double_until_a_limit_then_grow_one_by_one() {
        let mut sources = Sources::default();
        let now = Instant::now();
        let mut rounds = 0;
        while sources.map.get("s").map_or(1, |source| source.slots) < CEILING {
            let slots = sources.map.get("s").map_or(1, |source| source.slots);
            for _ in 0..slots {
                sources.started("s");
                sources.answered("s");
                sources.finished("s");
            }
            rounds += 1;
        }
        assert!(rounds <= 8, "{rounds}");
        for _ in 0..CEILING {
            sources.started("s");
        }
        for _ in 0..CEILING {
            sources.limited("s", None, now);
        }
        assert!(!sources.free("s", now));
        let later = now + FIRST_PAUSE + Duration::from_secs(1);
        assert!(sources.free("s", later));
        assert_eq!(sources.map["s"].slots, 1);
        assert_eq!(sources.map["s"].knee, 50);
        assert_eq!(sources.map["s"].strikes, 1);
    }

    #[tokio::test(start_paused = true)]
    async fn the_providers_own_reset_time_wins() {
        let mut sources = Sources::default();
        let now = Instant::now();
        sources.started("s");
        sources.limited("s", Some(Duration::from_secs(3600)), now);
        assert!(
            sources
                .limited_until("s", now + Duration::from_secs(3599))
                .is_some()
        );
        sources.forget_limit("s");
        assert!(sources.free("s", now));
    }
}
