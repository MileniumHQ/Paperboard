//! Setting up another computer over SSH: signing in, looking for its Paperboard, installing it, and
//! adding the computer with a code that it says over SSH. What answers then has to show the
//! certificate that was named there too.
use paper::{Adding, Password, SettingUp, SetupAsks, SetupStep, StepState, Words, place, problem::Problem};
use serde_json::Value;
use tokio::sync::mpsc::UnboundedReceiver;

use super::{
    door::random,
    look::{Version, version_at},
    peers::{Peers, place_in},
    release::{Release, read},
    remote::{Remote, System},
    ssh::{self, HostKey, Session, WORDS, line_of, own_program, plain, problem},
    v05::trouble,
};
use crate::{endpoints, packages};

/// What someone says while a computer is being added.
pub enum Answer {
    Confirm,
    Trust(String),
    SignIn(String, Password),
}

pub type Answers = UnboundedReceiver<Answer>;

/// Another computer than the one named over SSH.
#[derive(Debug)]
pub struct Impostor;

impl std::error::Error for Impostor {}

impl std::fmt::Display for Impostor {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("another computer answered than the one named over SSH")
    }
}

/// Why it ended without a computer.
enum Stopped {
    /// It can still be added with its code.
    UseCode(Problem),
    Failed(Words),
    /// Nobody is there to answer anymore.
    Left,
}

impl From<Problem> for Stopped {
    fn from(problem: Problem) -> Self {
        Self::Failed((&problem).into())
    }
}

impl From<ssh::Trouble> for Stopped {
    fn from(trouble: ssh::Trouble) -> Self {
        match trouble {
            ssh::Trouble::Other(problem) => problem,
            // It has signed in before, so the other computer changed its mind
            ssh::Trouble::SignIn(why) => why.unwrap_or_else(|| problem("ssh.signedOut")),
            ssh::Trouble::NewKey(_) => problem("ssh.signedOut"),
        }
        .into()
    }
}

fn step(key: &str, names: &[(&str, &str)]) -> Words {
    let names: Vec<_> = names.iter().map(|(name, value)| (*name, value as &dyn std::fmt::Display)).collect();
    WORDS.langs().map(|lang| (lang.into(), WORDS.get(lang, &format!("setup.{key}"), &names))).collect()
}

/// What `papercrane pair --json` says first.
struct Pairing {
    code: String,
    host: String,
    port: u16,
    fingerprint: String,
}

impl Pairing {
    fn read(line: &str) -> Option<Self> {
        let said: Value = serde_json::from_str(line).ok()?;
        let text = |value: &Value| value.as_str().map(plain);
        Some(Self {
            code: text(&said["code"])?,
            host: text(&said["listen"]["host"])?,
            port: said["listen"]["port"].as_u64()?.try_into().ok().filter(|port| *port != 0)?,
            fingerprint: text(&said["fingerprint"])?,
        })
    }
}

/// What's put on the other computer.
enum New {
    /// This program, which runs there too.
    Own,
    Release(Release),
}

struct Setup<'a> {
    peers: &'a Peers,
    now: SettingUp,
    answers: Answers,
}

/// Runs until the computer is added, or can't be. Dropping it stops everything it started.
pub async fn set_up(peers: &Peers, address: &str, answers: Answers) -> Option<Adding> {
    let mut own = Setup { peers, now: at_first(address), answers };
    Some(match own.run(address).await {
        Ok(added) => added,
        Err(Stopped::Left) => return None,
        Err(Stopped::UseCode(why)) => Adding::UseCode { why: (&why).into() },
        Err(Stopped::Failed(why)) => {
            eprintln!("papercrane: {} wasn't set up: {}", own.now.host, why["en"]);
            for step in own.now.steps.iter_mut().filter(|step| step.state == StepState::Going) {
                step.state = StepState::Failed;
            }
            Adding::SettingUp(Box::new(SettingUp { asks: None, failed: Some(why), ..own.now }))
        }
    })
}

pub fn at_first(address: &str) -> SettingUp {
    let host = place_in(address).map_or_else(|| address.into(), |(host, _)| host);
    SettingUp { host, steps: Vec::new(), asks: None, failed: None }
}

impl Setup<'_> {
    fn show(&self) {
        self.peers.set_adding(Some(Adding::SettingUp(Box::new(self.now.clone()))));
    }

    fn begin(&mut self, label: Words) {
        self.now.steps.push(SetupStep { label, state: StepState::Going, percent: None });
        self.show();
    }

    /// How far the step that goes on is.
    fn goes(&mut self, label: Words, percent: Option<u8>) {
        if let Some(step) = self.now.steps.last_mut() {
            (step.label, step.percent) = (label, percent);
        }
        self.show();
    }

    fn done(&mut self, label: Words) {
        if let Some(step) = self.now.steps.last_mut() {
            *step = SetupStep { label, state: StepState::Done, percent: None };
        }
        self.show();
    }

    /// Asks, and waits for what `take` makes of an answer.
    async fn ask<T>(&mut self, asks: SetupAsks, take: impl Fn(Answer) -> Option<T>) -> Result<T, Stopped> {
        self.now.asks = Some(asks);
        self.show();
        let answer = loop {
            if let Some(answer) = take(self.answers.recv().await.ok_or(Stopped::Left)?) {
                break answer;
            }
        };
        self.now.asks = None;
        self.show();
        Ok(answer)
    }

    async fn run(&mut self, address: &str) -> Result<Adding, Stopped> {
        self.begin(step("steps.connecting", &[]));
        let (host, port) = place_in(address).ok_or_else(|| problem("connection.invalidAddress"))?;
        let mut ssh = Session::new(&host).await?;
        let mut remote = self.sign_in(&mut ssh).await?;

        self.begin(step("steps.looking", &[]));
        let user = remote.user.clone();
        let of = |key| problem(key).with("host", &ssh.target.name).with("username", &user).with("port", port);
        let answers = version_at(&ssh.target.name, port).await.is_ok();
        if answers && remote.program.is_none() {
            // The app has it open there, and two would write to the same files
            return Err(Stopped::UseCode(of("setup.appOpen")));
        }
        let new = if remote.version.is_some_and(|own| own >= Version::own()) {
            None
        } else if remote.target == place::system() {
            Some(New::Own)
        } else {
            let registry = endpoints::registry(self.peers.home()).map_err(|error| problem("said").with("text", format!("{error:#}")))?;
            let found = Release::find(&registry, &packages::key(), &remote.target).await;
            let found = found.and_then(|own| own.ok_or_else(|| problem("setup.noRelease").with("target", &remote.target)));
            // Without a newer one, one that's older than this may still do
            let release = match (found, remote.version) {
                (Ok(release), Some(own)) => Some(release).filter(|new| Version::read(&new.version).is_some_and(|new| new > own)),
                (Ok(release), None) => Some(release),
                (Err(why), None) => return Err(why.into()),
                (Err(why), Some(_)) => {
                    eprintln!("papercrane: {}", why.say("en"));
                    None
                }
            };
            release.map(New::Release)
        };
        if answers && !remote.runs && new.is_none() {
            return Err(Stopped::UseCode(of("setup.notPicked")));
        }
        self.done(match (&remote.program, &new, remote.version, remote.runs) {
            (None, ..) => step("steps.notInstalled", &[]),
            (_, Some(_), Some(own), _) => step("steps.foundOlderVersion", &[("version", &own.to_string())]),
            (_, Some(_), None, _) => step("steps.foundOlder", &[]),
            (.., true) => step("steps.foundRunning", &[]),
            _ => step("steps.foundStopped", &[]),
        });

        let label = step("steps.installing", &[]);
        self.begin(label);
        let mut notices = Vec::new();
        if new.is_none() && remote.runs {
            self.done(step("steps.alreadyInstalled", &[]));
        } else {
            let found = remote.program.clone();
            if let Some(new) = &new {
                self.install(&ssh, &mut remote, new).await?;
            }
            if remote.system == System::Windows && !remote.is_root {
                // Only a service of the whole computer runs without someone at its screen
                return Err(Stopped::UseCode(of("setup.notAdmin")));
            }
            self.goes(step("steps.startWithComputer", &[]), Some(90));
            if remote.start(&ssh).await? {
                notices.push(of("setup.linger"));
            }
            if let Some(old) = found.as_ref().filter(|old| remote.program.as_ref() != Some(old)) {
                let key = if remote.system == System::Windows { "setup.olderLeftWindows" } else { "setup.olderLeft" };
                notices.push(of(key).with("path", old));
            }
            self.done(match (found, new) {
                (Some(_), Some(_)) => step("steps.updated", &[]),
                (None, _) => step("steps.installed", &[]),
                _ => step("steps.started", &[]),
            });
        }

        self.begin(step("steps.pairing", &[]));
        let notice = (!notices.is_empty()).then(|| {
            let said = |lang| notices.iter().map(|own| own.say(lang)).collect::<Vec<_>>().join(" ");
            WORDS.langs().map(|lang| (lang.into(), said(lang))).collect()
        });
        let (name, one_way) = self.pair(&ssh, &remote, port, answers).await?;
        Ok(Adding::Added { name, one_way, notice })
    }

    /// With the keys that are here at first. Someone is asked only when those don't do.
    async fn sign_in(&mut self, ssh: &mut Session) -> Result<Remote, Stopped> {
        let connected = step("steps.connectedTo", &[("host", &self.now.host)]);
        let signing = step("steps.signingIn", &[]);
        let mut asked = false;
        let remote = loop {
            let mut why = match Remote::look(ssh).await {
                Ok(remote) => break remote,
                Err(ssh::Trouble::Other(problem)) => return Err(problem.into()),
                Err(ssh::Trouble::NewKey(HostKey { host, kind, fingerprint })) => {
                    let key = SetupAsks::HostKey { host, kind, fingerprint: fingerprint.clone() };
                    self.ask(key, |answer| if let Answer::Trust(own) = answer { (own == fingerprint).then_some(()) } else { None }).await?;
                    ssh.trust(&fingerprint);
                    continue;
                }
                Err(ssh::Trouble::SignIn(why)) => why,
            };
            if !asked {
                self.done(connected.clone());
                self.begin(signing.clone());
                asked = true;
            }
            loop {
                let asks = SetupAsks::SignIn { user: ssh.target.user.clone(), why: why.as_ref().map(Into::into) };
                let (user, password) = self.ask(asks, |answer| if let Answer::SignIn(user, password) = answer { Some((user, password)) } else { None }).await?;
                match ssh.sign_in(user.trim(), password).await {
                    Ok(()) => break,
                    Err(ssh::Trouble::SignIn(again)) => why = again,
                    Err(trouble) => return Err(trouble.into()),
                }
            }
        };
        if !asked {
            self.done(connected);
            self.begin(signing);
        }
        self.done(step("steps.signedInAs", &[("username", &remote.user)]));
        Ok(remote)
    }

    async fn install(&mut self, ssh: &Session, remote: &mut Remote, new: &New) -> Result<(), Stopped> {
        let folder = tempfile::tempdir().map_err(Problem::from)?;
        let copying = step("steps.copying", &[("host", &self.now.host)]);
        let (from, bytes, sum) = match new {
            New::Own => {
                self.goes(copying, None);
                let own = own_program().map_err(Problem::from)?;
                let (bytes, sum) = read(own.clone()).await?;
                (own, bytes, sum)
            }
            New::Release(release) => {
                let label = step("steps.downloading", &[("version", &release.version)]);
                let (bytes, sum) = release.get(folder.path(), |percent| self.goes(label.clone(), Some(percent / 5 * 4))).await?;
                self.goes(copying, Some(85));
                (release.program_in(folder.path()), bytes, sum)
            }
        };
        let mark: String = random().map_err(|error| problem("said").with("text", error))?.chars().filter(char::is_ascii_alphanumeric).take(8).collect();
        Ok(remote.install(ssh, &from, &bytes, &sum, &mark).await?)
    }

    /// `answers` when a Paperboard is at the port that was chosen, so it has to be that one.
    async fn pair(&mut self, ssh: &Session, remote: &Remote, port: u16, answers: bool) -> Result<(String, bool), Stopped> {
        let closed = |why| problem("setup.pairingClosed").with("host", &ssh.target.name).because("reason", why);
        // It shows the code for as long as this has its input
        let mut shows = ssh.start(&remote.pair())?;
        let line = match line_of(&mut shows, |line| line.starts_with('{')).await.map_err(|error| closed(error.into()))? {
            Ok(line) => line,
            Err(said) if said.code == Some(255) => return Err(ssh.trouble(&said).into()),
            Err(said) => return Err(closed(said.why()).into()),
        };
        let own = Pairing::read(&line).ok_or_else(|| problem("setup.notAPairing").with("line", plain(&line)))?;
        if answers && own.port != port {
            let why = problem("setup.notPicked").with("host", &ssh.target.name).with("username", &remote.user).with("port", port);
            return Err(Stopped::UseCode(why));
        }
        // One that listens everywhere is where SSH found it
        let host = if ["0.0.0.0", "::"].contains(&&*own.host) { &ssh.target.name } else { &own.host };
        let at = if host.contains(':') { format!("[{host}]:{}", own.port) } else { format!("{host}:{}", own.port) };
        self.peers.try_add(&at, &own.code, Some(&own.fingerprint), &mut self.answers).await.map_err(|error| {
            if error.is::<Impostor>() {
                problem("connection.certMismatch").with("host", host).with("port", own.port).into()
            } else {
                Stopped::Failed((&trouble(&error)).into())
            }
        })
    }
}
