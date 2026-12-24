//! What a window shows, and what's done in it.
use serde::{Deserialize, Serialize};

/// What a window does once something it asked for is done.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Then {
    Nothing,
}

#[derive(Default)]
pub struct Window {
    pub lang: String,
}
