//! Agent Swarm core (ADR-104, docs/AGENT_SWARM_PLAN_RU.md).
//!
//! A deterministic queue over native agent sessions: which row of the recipe
//! takes the next task, how many run at once, what is repeated, reviewed and
//! merged. Every decision is an event in an append-only journal, and a run is
//! the fold of its events, so a restart continues from the last one written.
//!
//! The crate starts no process, reads no credential and talks to no model. A
//! host supplies all of that through [`host::SwarmHost`].

pub mod engine;
pub mod feed;
pub mod host;
pub mod journal;
pub mod model;
pub mod prompt;
pub mod shares;
pub mod sources;
pub mod state;

pub use engine::{ActivityNotifier, ChangeNotifier, SwarmService};
pub use journal::Journal;
pub use model::{SwarmError, SwarmErrorCode};
