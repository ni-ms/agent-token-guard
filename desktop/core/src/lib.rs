//! Shared logic for the Token Guard desktop app (Rust port of src/*.mjs).

pub mod audit;
pub mod flags;
pub mod integrations;
pub mod savings;
pub mod server;
pub mod verify;

pub use server::{serve, ServerConfig};
