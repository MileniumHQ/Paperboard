//! The ports that panels' programs have on this computer, in v0.5's `ports.json`. Who's to choose another one picks it
//! itself: this is for telling panels of each other's, and people of all of them.
use std::path::Path;

use anyhow::{Context, Result};
use paper::{HeldPort, Ports, store};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const FILE: &str = "ports.json";
/// The longest names, as v0.5 has them.
const NAME: usize = 32;
const LABEL: usize = 80;
/// More than this is a mistake of the panel's.
const MOST: usize = 1000;

#[derive(Serialize, Deserialize)]
struct Kept {
    version: u32,
    #[serde(default)]
    policy: Policy,
    #[serde(default)]
    claims: Vec<Value>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Policy {
    #[default]
    NextFree,
    Refuse,
}

fn fits(own: &HeldPort) -> bool {
    let is_plain = |name: &str| name.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    let named = (1..=NAME).contains(&own.name.len()) && is_plain(&own.name) && own.label.chars().count() <= LABEL;
    named && own.port > 0 && own.count > 0 && own.port.checked_add(own.count - 1).is_some()
}

pub fn load(home: &Path) -> Result<Ports> {
    let Some(kept) = store::load::<Kept>(&home.join(FILE)).with_context(|| format!("{FILE} is damaged"))? else { return Ok(Ports::default()) };
    // quiet: v0.5 leaves out what makes no sense too
    let held = kept.claims.into_iter().filter_map(|own| serde_json::from_value(own).ok()).filter(fits).collect();
    Ok(Ports { refuse: matches!(kept.policy, Policy::Refuse), held })
}

fn save(home: &Path, ports: Ports) -> Result<()> {
    let claims = ports.held.into_iter().map(serde_json::to_value).collect::<Result<_, _>>()?;
    let policy = if ports.refuse { Policy::Refuse } else { Policy::NextFree };
    Ok(store::save(&home.join(FILE), &Kept { version: 1, policy, claims })?)
}

/// These are all that a panel's programs have now. True when that's news.
pub fn hold(home: &Path, panel: &str, own: Vec<HeldPort>) -> Result<bool> {
    anyhow::ensure!(own.len() <= MOST && own.iter().all(fits), "those aren't ports");
    let mut ports = load(home)?;
    let had: Vec<HeldPort> = ports.held.extract_if(.., |held| held.panel_id == panel).collect();
    let own: Vec<HeldPort> = own.into_iter().map(|own| HeldPort { panel_id: panel.into(), ..own }).collect();
    if had == own {
        return Ok(false);
    }
    ports.held.extend(own);
    save(home, ports).map(|()| true)
}

pub fn refuse(home: &Path, on: bool) -> Result<()> {
    save(home, Ports { refuse: on, ..load(home)? })
}

#[cfg(test)]
mod tests {
    use std::fs;

    use paper::PortProtocol;

    use super::*;

    #[test]
    fn what_v05_kept_goes_on() {
        let home = tempfile::tempdir().unwrap();
        assert_eq!(load(home.path()).unwrap(), Ports::default());
        let kept = r#"{"version":1,"policy":"refuse","claims":[
            {"panelId":"other","name":"web","label":"Weather","protocol":"tcp","port":8080},
            {"panelId":"games","name":"world-1","label":"Survival","protocol":"tcp+udp","port":25565,"count":2},
            {"panelId":"games","name":"no such name!","label":"","protocol":"tcp","port":1},
            {"panelId":"games","name":"none","label":"","protocol":"tcp","port":65535,"count":2}]}"#;
        fs::write(home.path().join(FILE), kept).unwrap();
        let ports = load(home.path()).unwrap();
        assert_eq!((ports.refuse, ports.held.len(), ports.held[0].count, ports.held[1].last()), (true, 2, 1, 25566));

        let own = HeldPort { panel_id: String::new(), name: "a".into(), label: "A".into(), protocol: PortProtocol::Udp, port: 5, count: 1 };
        assert!(hold(home.path(), "games", vec![own.clone()]).unwrap());
        assert!(!hold(home.path(), "games", vec![own.clone()]).unwrap());
        refuse(home.path(), false).unwrap();
        let ports = load(home.path()).unwrap();
        assert_eq!((ports.refuse, ports.held[0].panel_id.as_str(), &ports.held[1]), (false, "other", &HeldPort { panel_id: "games".into(), ..own.clone() }));
        hold(home.path(), "games", vec![HeldPort { name: "A".into(), ..own }]).unwrap_err();
        // Nothing is written over one that can't be read
        fs::write(home.path().join(FILE), "{").unwrap();
        refuse(home.path(), true).unwrap_err();
    }
}
