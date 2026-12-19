//! Pure Block List rules: the model, list and setting edits, the block
//! decision, schedules, passes, breaks and the command layer. No disk, no
//! network, no platform calls, no clock; the Tauri app supplies those.
//! See `API.md` for what the app calls.

pub mod breaks;
pub mod commands;
pub mod decision;
pub mod heads_up;
pub mod ids;
pub mod intervention;
pub mod json;
pub mod list;
pub mod model;
pub mod negotiation;
pub mod passes;
pub mod pattern;
pub mod planner;
pub mod rules;
pub mod schedule;
pub mod settings;
pub mod snapshot;
pub mod state;
pub mod stores;
pub mod summaries;
pub mod time;

pub use time::Now;

#[cfg(test)]
pub(crate) mod fixtures;
