//! How a server is set, in the file of whichever software it has, by the names that `server.properties` has for it.
use std::path::Path;

use anyhow::Result;

use super::{properties::Properties, pumpkin};

pub enum Settings {
    Java(Properties),
    Pumpkin(pumpkin::Settings),
}

impl Settings {
    /// One that isn't there is empty.
    pub fn load(folder: &Path) -> Result<Self> {
        if pumpkin::is_here(folder) { Self::pumpkin(folder) } else { Self::java(folder) }
    }

    pub fn java(folder: &Path) -> Result<Self> {
        Properties::load(&folder.join("server.properties")).map(Self::Java)
    }

    pub fn pumpkin(folder: &Path) -> Result<Self> {
        pumpkin::Settings::load(folder).map(Self::Pumpkin)
    }

    pub fn get(&self, key: &str) -> Option<String> {
        match self {
            Self::Java(own) => own.get(key),
            Self::Pumpkin(own) => own.get(key),
        }
    }

    pub fn set(&mut self, key: &str, value: &str) {
        match self {
            Self::Java(own) => own.set(key, value),
            Self::Pumpkin(own) => own.set(key, value),
        }
    }

    pub fn save(&self) -> Result<()> {
        match self {
            Self::Java(own) => own.save(),
            Self::Pumpkin(own) => own.save(),
        }
    }
}
