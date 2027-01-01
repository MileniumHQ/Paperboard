//! Folders that are the same on several computers.
mod disk;
mod index;
mod run;

pub use disk::{Synced, Troubles, Went};
pub use index::{Entries, Entry, Index, What};
pub use run::{Group, Running, Status};

#[cfg(test)]
mod tests;
