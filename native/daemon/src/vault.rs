//! Secrets, by whom they're for: `local/secrets.json`, as v0.5 has it. They stay on this computer.
use std::{
    collections::BTreeMap,
    io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

use jiff::Timestamp;
use paper::store;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Secret {
    value: String,
    #[serde(default)]
    set_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    updated_at: Option<String>,
}

/// By owner and name, with a slash between them.
type Secrets = BTreeMap<String, Secret>;

/// It's read each time: a file that someone put back counts at once.
pub struct Vault(Mutex<PathBuf>);

impl Vault {
    /// `home` is Paperboard's folder.
    pub fn new(home: &Path) -> Self {
        Self(Mutex::new(home.join("local/secrets.json")))
    }

    fn file(&self) -> MutexGuard<'_, PathBuf> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn get(&self, owner: &str, name: &str) -> io::Result<Option<String>> {
        let mut secrets = read(&self.file())?;
        Ok(secrets.remove(&format!("{owner}/{name}")).map(|secret| secret.value))
    }

    /// All of this owner's, by name.
    pub fn all(&self, owner: &str) -> io::Result<BTreeMap<String, String>> {
        let own = |(key, secret): (String, Secret)| Some((key.strip_prefix(owner)?.strip_prefix('/')?.to_string(), secret.value));
        Ok(read(&self.file())?.into_iter().filter_map(own).collect())
    }

    /// Changes several at once. `None` forgets one.
    pub fn set<'a>(&self, owner: &str, new: impl IntoIterator<Item = (String, Option<&'a str>)>) -> io::Result<()> {
        let file = self.file();
        // One that can't be read holds others' secrets too, and is never replaced
        let mut secrets = read(&file)?;
        let now = Timestamp::now().strftime("%Y-%m-%dT%H:%M:%S.%3fZ").to_string();
        for (name, value) in new {
            let key = format!("{owner}/{name}");
            match value {
                Some(value) => {
                    let was = secrets.remove(&key);
                    let updated_at = was.is_some().then(|| now.clone());
                    secrets.insert(key, Secret { value: value.into(), set_at: was.map_or(now.clone(), |was| was.set_at), updated_at });
                }
                None => drop(secrets.remove(&key)),
            }
        }
        store::save(&file, &secrets)
    }
}

fn read(file: &Path) -> io::Result<Secrets> {
    let secrets: io::Result<Option<Secrets>> = store::load(file);
    secrets.map(Option::unwrap_or_default).map_err(|error| io::Error::other(format!("the secrets of this computer can't be read: {error}")))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn secrets_are_kept_as_v05_has_them() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join("local/secrets.json");
        let vault = Vault::new(home.path());
        assert_eq!(vault.get("a.panel", "token").unwrap(), None);
        vault.set("a.panel", [("token".into(), Some("one")), ("other".into(), Some("two"))]).unwrap();
        vault.set("a.panel", [("token".into(), Some("three")), ("other".into(), None)]).unwrap();
        assert_eq!((vault.get("a.panel", "token").unwrap().as_deref(), vault.get("a.panel", "other").unwrap()), (Some("three"), None));
        assert_eq!(vault.all("a.panel").unwrap(), BTreeMap::from([("token".into(), "three".into())]));
        assert_eq!(vault.all("a").unwrap(), BTreeMap::new());
        let kept: serde_json::Value = store::load(&file).unwrap().unwrap();
        assert_eq!(kept.as_object().unwrap().len(), 1);
        assert_eq!(kept["a.panel/token"]["setAt"].as_str().unwrap().len(), "2026-12-01T10:00:00.000Z".len());
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&fs::metadata(&file).unwrap().permissions()) & 0o777, 0o600);

        fs::write(&file, "{").unwrap();
        assert!(vault.set("a.panel", [("token".into(), Some("four"))]).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "{");
    }
}
