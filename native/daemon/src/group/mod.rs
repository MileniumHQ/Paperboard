//! The computers that act as one with this one.
mod admission;
mod door;
#[allow(clippy::module_inception)]
mod group;
mod list;
mod pairing;

pub use door::{random, same};

#[cfg(test)]
mod tests;
