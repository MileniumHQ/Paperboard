//! Other software for a server that may run, and may want a backup first: it stops, is backed up, gets that, and is on
//! again if it was.
use super::*;

pub struct Moving {
    choice: Choice,
    at: At,
    /// Where a backup goes first, unless there's to be none.
    back_up: Option<words::Place>,
    /// It ran before.
    starts: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum At {
    Stopping,
    BackingUp,
    BackedUp,
    /// It gets its software, or couldn't.
    Getting,
}

impl Server {
    pub fn move_to(&mut self, choice: Choice, back_up: Option<words::Place>) -> Result<()> {
        self.may_have(&choice)?;
        if self.is_busy() || self.under.is_some() {
            bail!(self.word("backups.busy", &[]));
        }
        let starts = !self.is_offline();
        if let Some(Ok(line)) = self.runs().filter(|_| self.live.status == Status::Online).map(|runs| runs.tell(&self.word("versions.willBeBack", &[]))) {
            self.say_to_it(&line);
        }
        if starts {
            self.stop(false);
        }
        self.setup = Some(Setup::Going { step: Step::Stopping, share: None, of: None });
        self.wanted = Some(choice.clone());
        self.moving = Some(Moving { choice, at: At::Stopping, back_up, starts });
        Ok(())
    }

    /// Goes on with that, as far as the server is ready for it.
    pub fn move_on(&mut self, panel: &Panel) {
        let is_under = self.under.is_some();
        let Some(moving) = self.moving.as_mut().filter(|_| self.live.status == Status::Offline) else { return };
        let went = match (moving.at, moving.back_up.take()) {
            (At::Stopping, Some(place)) => {
                moving.at = At::BackingUp;
                self.setup = Some(Setup::Going { step: Step::BackingUp, share: None, of: None });
                self.back_up(None, place, None, None)
            }
            (At::Stopping | At::BackedUp, _) => {
                moving.at = At::Getting;
                let choice = moving.choice.clone();
                self.setup = None;
                self.install(panel, choice, None)
            }
            (At::BackingUp, _) if !is_under => {
                // Someone called the backup off
                self.stay();
                Ok(())
            }
            _ => Ok(()),
        };
        if let Err(error) = went {
            self.fail(true, format!("{error:#}"));
        }
    }

    /// Whether its files are being copied for this.
    pub(super) fn backs_up_to_move(&self) -> bool {
        self.moving.as_ref().is_some_and(|own| own.at == At::BackingUp)
    }

    /// The backup for this is over.
    pub(super) fn moves_after(&mut self, went: Result<(), String>) {
        let Some(moving) = self.moving.as_mut().filter(|own| own.at == At::BackingUp) else { return };
        moving.at = if went.is_ok() { At::BackedUp } else { At::Getting };
        if let Err(why) = went {
            self.fail(true, why);
        }
    }

    /// It has that now.
    pub fn moved(&mut self) {
        if self.moving.take().is_some_and(|own| own.starts) {
            self.starts = Some(false);
        }
    }

    /// One that failed isn't what comes next, so it doesn't decide whether it's on after that.
    pub(super) fn forget_failed(&mut self) {
        if !self.is_busy() {
            self.moving = None;
        }
    }

    /// Whether that's going on. Nothing else gets to its files meanwhile.
    pub fn is_moving(&self) -> bool {
        self.moving.is_some() && self.is_busy()
    }

    /// Whether it's only off for now. Paperboard sees to that even when it starts anew itself.
    pub fn comes_back(&self) -> bool {
        self.starts.is_some() || self.moving.as_ref().is_some_and(|own| own.starts) || self.under.as_ref().is_some_and(Under::starts)
    }

    /// It was off for now when this panel last ran.
    pub fn come_back(&mut self) {
        match self.live.status {
            Status::Offline => self.starts = Some(false),
            Status::Stopping => self.live.status = Status::Restarting,
            _ => {}
        }
    }

    /// It keeps what it has, and is on again if it was.
    pub fn stay(&mut self) {
        let Some(moving) = self.moving.take() else {
            // Someone else may have been quicker, and it's on by now
            if self.is_offline() {
                self.stop(false);
            }
            return;
        };
        if moving.at == At::BackingUp {
            self.end_under(Ok(CALLED_OFF));
        }
        self.stop(false);
        if moving.starts {
            self.come_back();
        }
    }
}
