//! A server that restarts once a day, at an hour on its computer's clock.
use std::time::Duration;

use anyhow::Context;
use jiff::{SignedDuration, ToSpan, Zoned};
use paper::ConsoleLineType;

use super::Server;
use crate::words::Status;

/// How many minutes before it players are warned.
const WARNINGS: [i64; 2] = [5, 1];
/// A computer that slept through it doesn't restart it this long after.
const LATE: SignedDuration = SignedDuration::from_mins(10);
/// How long to wait at most, as the clock can be set.
const LONGEST: Duration = Duration::from_secs(1800);

#[derive(Default)]
pub struct Daily {
    /// The hour, the next time it's that, and up to how many minutes before it players were warned already.
    next: Option<(u8, Zoned, i64)>,
    /// It's time, but its files are being copied.
    waits: bool,
}

#[derive(Debug, PartialEq)]
enum Due {
    Warning(i64),
    Restart,
}

fn next(hour: u8, now: &Zoned) -> anyhow::Result<Zoned> {
    let at = |day: &Zoned| day.date().at(hour as i8, 0, 0, 0).to_zoned(now.time_zone().clone());
    let today = at(now)?;
    // On the day that the clock changes, there may be no such hour, and then it's the one after
    Ok(if today > *now { today } else { at(&now.checked_add(1.day())?)? })
}

impl Daily {
    /// What's due now, and how long there's nothing to do then.
    fn step(&mut self, hour: u8, now: &Zoned) -> anyhow::Result<(Option<Due>, Duration)> {
        // One further off than a day was set by a clock that was wrong
        let known = self.next.take().filter(|(own, at, _)| *own == hour && now.duration_until(at) <= SignedDuration::from_hours(25));
        let (_, mut at, mut warned) = known.map_or_else(|| next(hour, now).map(|at| (hour, at, i64::MAX)), Ok)?;
        let mut due = None;
        if *now >= at {
            due = (now.duration_since(&at) < LATE).then_some(Due::Restart);
            (at, warned) = (next(hour, now)?, i64::MAX);
        }
        let left = now.duration_until(&at);
        for minutes in WARNINGS {
            if minutes >= warned || left > SignedDuration::from_mins(minutes) {
                continue;
            }
            warned = minutes;
            // Someone may have set this just now
            if left > SignedDuration::from_mins(minutes) - SignedDuration::from_secs(30) {
                due = Some(Due::Warning(minutes));
            }
        }
        let then = WARNINGS.into_iter().find(|minutes| *minutes < warned).unwrap_or_default();
        let wait = (left - SignedDuration::from_mins(then)).unsigned_abs().min(LONGEST);
        self.next = Some((hour, at, warned));
        Ok((due, wait))
    }
}

impl Server {
    /// Says in the game's chat what happens in so many minutes.
    pub fn tell_players(&mut self, words: &str, minutes: u64) {
        if let Some(Ok(line)) = self.runs().map(|runs| runs.tell(&self.word(words, &[("count", &minutes)]))) {
            self.write(&line);
        }
    }

    /// Returns when to look again.
    pub fn restart_daily(&mut self) -> Option<Duration> {
        let Some(hour) = self.saved.automation().daily_restart else {
            self.daily = Daily::default();
            return None;
        };
        let (due, wait) = match self.daily.step(hour, &Zoned::now()).context("this computer's clock can't be used") {
            Ok(step) => step,
            Err(error) => {
                eprintln!("{} doesn't restart daily: {error:#}", self.saved.id);
                return None;
            }
        };
        let is_online = self.live.status == Status::Online;
        match due {
            Some(Due::Warning(minutes)) if is_online && !self.live.players.is_empty() => {
                self.tell_players("automation.warning", minutes.unsigned_abs());
            }
            Some(Due::Restart) => self.daily.waits = true,
            _ => {}
        }
        self.daily.waits &= is_online;
        if self.daily.waits && self.under.is_none() {
            self.daily.waits = false;
            self.say(ConsoleLineType::Info, "console.dailyRestart", &[]);
            self.stop(true);
        }
        Some(wait)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> Zoned {
        format!("{text}[America/New_York]").parse().unwrap()
    }

    #[test]
    fn it_warns_twice_restarts_once_and_goes_on_the_next_day() {
        let mut daily = Daily::default();
        let mut step = |now: &str| daily.step(4, &at(now)).unwrap();
        let minutes = |count: u64| Duration::from_secs(count * 60);
        assert_eq!(step("2026-12-24T03:30"), (None, minutes(25)));
        assert_eq!(step("2026-12-24T03:55"), (Some(Due::Warning(5)), minutes(4)));
        assert_eq!(step("2026-12-24T03:55:10"), (None, Duration::from_secs(230)));
        assert_eq!(step("2026-12-24T03:59"), (Some(Due::Warning(1)), minutes(1)));
        assert_eq!(step("2026-12-24T04:00"), (Some(Due::Restart), LONGEST));
        assert_eq!(step("2026-12-24T04:00:01"), (None, LONGEST));
        // Asleep through the next one, and then up just before the one after
        assert_eq!(step("2026-12-25T07:00"), (None, LONGEST));
        assert_eq!(step("2026-12-26T03:57"), (None, minutes(2)));
        // Set back by days
        assert_eq!(step("2026-12-20T03:59:50"), (None, Duration::from_secs(10)));
        assert_eq!(step("2026-12-20T04:00"), (Some(Due::Restart), LONGEST));
    }

    #[test]
    fn the_day_that_the_clock_changes_has_one_too() {
        assert_eq!(next(2, &at("2026-03-08T00:30")).unwrap(), at("2026-03-08T03:00"));
        assert_eq!(next(1, &at("2026-11-01T00:30")).unwrap(), at("2026-11-01T01:00-04:00"));
        assert_eq!(next(4, &at("2026-03-07T12:00")).unwrap(), at("2026-03-08T04:00"));
    }
}
