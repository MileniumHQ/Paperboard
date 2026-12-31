//! The computers that act as one with this one.
mod admission;
mod door;
mod files;
#[allow(clippy::module_inception)]
mod group;
mod here;
mod list;
mod look;
mod nearby;
mod pairing;
mod peers;
pub mod release;
mod remote;
mod setup;
mod shared;
pub mod ssh;
mod tls;
mod v05;

pub use admission::{is_panel_id, print_of};
pub use door::{hex, random, same};
pub use files::{Asked, Far, OnShelf, Way};
pub use group::{Runs, Upload};
pub use list::{Line, Lines};
pub use look::{Version, look_at};
pub use peers::{Chosen, Peers};
pub use setup::Answer;
pub use v05::trouble;

#[cfg(test)]
mod tests;
