//! How often a bot's commands were used, since this panel started.
use std::collections::{BTreeMap, HashMap};

use crate::commands::Command;

const HOUR: u64 = 60 * 60 * 1000;
/// As many hours are told apart.
pub const HOURS: usize = 24;

pub struct Uses {
    /// When counting began, in milliseconds since 1970.
    pub since: u64,
    /// How many in each hour since 1970.
    hours: BTreeMap<u64, u64>,
    /// Those of each command and when the last one was, by its scope and name. One that's made again
    /// goes on counting.
    commands: HashMap<(String, String), (u64, u64)>,
}

impl Default for Uses {
    fn default() -> Self {
        Self { since: crate::life::now(), hours: BTreeMap::new(), commands: HashMap::new() }
    }
}

impl Uses {
    pub fn note(&mut self, command: &Command, now: u64) {
        let hour = now / HOUR;
        self.hours.retain(|own, _| own + HOURS as u64 > hour);
        *self.hours.entry(hour).or_default() += 1;
        let own = self.commands.entry((command.scope.clone(), command.name.clone())).or_default();
        *own = (own.0 + 1, now);
    }

    /// How many in each of the last hours. The last one is this hour.
    pub fn each_hour(&self, now: u64) -> [u64; HOURS] {
        let hour = now / HOUR;
        std::array::from_fn(|at| (hour + at as u64 + 1).checked_sub(HOURS as u64).and_then(|own| self.hours.get(&own)).copied().unwrap_or_default())
    }

    /// The same without those hours that were over before counting began.
    pub fn counted_hours(&self, now: u64) -> Vec<u64> {
        let hours = (now / HOUR).saturating_sub(self.since / HOUR) as usize + 1;
        self.each_hour(now)[HOURS.saturating_sub(hours)..].to_vec()
    }

    pub fn last_day(&self, now: u64) -> u64 {
        self.each_hour(now).iter().sum()
    }

    /// How often, and when the last time was.
    pub fn of(&self, command: &Command) -> Option<(u64, u64)> {
        self.commands.get(&(command.scope.clone(), command.name.clone())).copied()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_are_counted_by_the_hour_for_a_day() {
        let now = 500_000 * HOUR + 1;
        let mut uses = Uses { since: now - 2 * HOUR, ..Default::default() };
        let ping = Command { name: "ping".into(), scope: "global".into(), ..Default::default() };
        uses.note(&ping, now - 24 * HOUR);
        uses.note(&ping, now - 23 * HOUR);
        uses.note(&ping, now);
        uses.note(&ping, now + 1);
        let hours = uses.each_hour(now);
        assert_eq!((hours[0], hours[23], uses.last_day(now)), (1, 2, 3));
        assert_eq!(uses.counted_hours(now), [0, 0, 2]);
        assert_eq!(uses.counted_hours(now + 48 * HOUR).len(), HOURS);
        assert_eq!(uses.of(&ping), Some((4, now + 1)));
        assert_eq!(uses.last_day(now + 48 * HOUR), 0);
    }
}
