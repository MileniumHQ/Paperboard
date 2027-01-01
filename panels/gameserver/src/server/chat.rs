//! What was said in a server's game, and who came and went.
use std::io::{Read, Seek, SeekFrom};

use super::*;
use crate::words::{Seen, Spoken, Talk};

/// How many are kept for whoever looks later.
const KEPT: usize = 300;
/// How much of the last run's log is read again, in bytes.
const LAST: u64 = 256 << 10;

#[derive(Default)]
pub struct Chat {
    all: Vec<Talk>,
    /// How many there were.
    count: u64,
}

impl Chat {
    /// Returns whether there's more to show.
    pub fn hear(&mut self, said: &Said) -> bool {
        let (who, what) = match said {
            Said::Joined(who) => (who, Spoken::Joined),
            Said::Left(who) => (who, Spoken::Left),
            Said::Chat { who, words } => (who, Spoken::Words(words.clone())),
            Said::Server(words) => (&String::new(), Spoken::Words(words.clone())),
            _ => return false,
        };
        self.count += 1;
        self.all.push(Talk { id: self.count, who: who.clone(), what });
        self.all.drain(..self.all.len().saturating_sub(KEPT));
        true
    }

    pub fn seen(&self) -> Seen {
        Seen::Chat(self.all.clone())
    }
}

impl Server {
    /// It doesn't run, so what it printed last is only in its log.
    pub(super) fn remember(&mut self) {
        let Some(runs) = self.runs() else { return };
        let Some((folder, last)) = runs.logs(self.saved.text("version")) else { return };
        let folder = self.folder.join(folder);
        // Most games have another one for each run
        let last = if last.is_empty() { logs::newest(&folder) } else { Ok(Some(folder.join(last))) };
        if let Err(error) = last.and_then(|last| last.map_or(Ok(()), |last| self.read_again(runs, &last))) {
            self.say(ConsoleLineType::Error, "console.logNotRead", &[("error", &format!("{error:#}"))]);
        }
    }

    fn read_again(&mut self, runs: &'static dyn Runs, log: &Path) -> Result<()> {
        let mut file = match fs::File::open(log) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            file => file?,
        };
        let from = file.metadata()?.len().saturating_sub(LAST);
        file.seek(SeekFrom::Start(from))?;
        let mut bytes = Vec::new();
        file.take(LAST).read_to_end(&mut bytes)?;
        // The first line is cut off
        let start = if from > 0 { bytes.iter().position(|byte| *byte == b'\n').map_or(bytes.len(), |end| end + 1) } else { 0 };
        for line in String::from_utf8_lossy(&bytes[start..]).lines().filter(|line| !line.trim().is_empty()) {
            let own = runs.plain(line);
            let said = runs.read(&own.text);
            self.chat.hear(&said);
            // Mostly it was this panel that asked
            if matches!(said, Said::Vital { .. } | Said::Place { .. } | Said::Players { .. } | Said::Player(_)) {
                continue;
            }
            match runs.shown(&own.text) {
                Some(shown) if shown.is_empty() => {}
                Some(shown) => self.console.add(runs.kind(&own.text), &shown),
                None => self.console.add(runs.kind(&own.text), &own.to_string()),
            }
        }
        Ok(())
    }
}
