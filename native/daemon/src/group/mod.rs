//! The computers that act as one with this one.
mod admission;
mod door;
mod files;
#[allow(clippy::module_inception)]
mod group;
mod here;
mod list;
mod nearby;
mod pairing;
mod peers;
mod shared;
mod tls;
mod v05;

pub use door::{hex, random, same};
pub use files::{Far, Way};
pub use peers::{Chosen, Peers};
pub use v05::trouble;

#[cfg(test)]
mod tests;
