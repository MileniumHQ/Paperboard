//! A list that's kept in a file of Drive's data.
use std::{
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use paper::store;
use serde::{Serialize, de::DeserializeOwned};

use crate::problem::{Result, problem};

pub struct Saved<T> {
    file: PathBuf,
    /// `None` until it could be read. It's never saved over before that.
    all: Mutex<Option<Vec<T>>>,
}

impl<T: Clone + PartialEq + Serialize + DeserializeOwned> Saved<T> {
    pub fn new(file: PathBuf) -> Self {
        Self { file, all: Mutex::new(None) }
    }

    pub fn file(&self) -> &Path {
        &self.file
    }

    /// Forgets what's in the file.
    pub fn begin_anew(&self) {
        *self.all.lock().unwrap_or_else(PoisonError::into_inner) = Some(Vec::new());
    }

    pub fn with<R>(&self, use_it: impl FnOnce(&mut Vec<T>) -> Result<R>) -> Result<R> {
        let mut all = self.all.lock().unwrap_or_else(PoisonError::into_inner);
        let all = match &mut *all {
            Some(all) => all,
            none => {
                let read = store::load(&self.file).map_err(|error| problem("keptUnreadable").with("file", self.file.display()).with("error", error))?;
                none.insert(read.unwrap_or_default())
            }
        };
        use_it(all)
    }

    pub fn all(&self) -> Result<Vec<T>> {
        self.with(|all| Ok(all.clone()))
    }

    /// It's as it was when it can't be saved.
    pub fn change(&self, how: impl FnOnce(&mut Vec<T>)) -> Result<()> {
        self.with(|all| {
            let mut new = all.clone();
            how(&mut new);
            if new != *all {
                store::save(&self.file, &new)?;
                *all = new;
            }
            Ok(())
        })
    }
}
