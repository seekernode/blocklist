//! What the screens or an agent can ask Block List to do, and the one path
//! that turns untyped JSON into a change: parse → validate → apply.

pub mod action_log;
pub mod command;
pub mod executor;
pub mod label_match;
pub mod list_commands;
pub mod outside;
pub mod parser;
pub mod validator;

pub use action_log::*;
pub use command::*;
pub use executor::*;
pub use outside::outside_refusal;
pub use parser::parse_command;
pub use validator::{needs_installed_apps, validate_command, Validation, ValidationContext};

#[cfg(test)]
mod tests;
