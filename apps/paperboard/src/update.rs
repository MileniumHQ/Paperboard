//! Newer versions of the app itself. `papercrane update-app` finds and gets one, and this puts it in the place of what's
//! installed: when someone asks for that, or as Paperboard quits.
use std::{
    env, fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context as _, Result, ensure};
use futures_channel::oneshot;
use gpui::*;
use paper::{
    Action, AppUpdate, ModalSize, Node, PaperButton, PaperButtonVariant, PaperError, PaperFlex, PaperModal, PaperSpacing, PaperText, ViewMessage,
    lang::in_words, nodes, problem::Problem,
};
use paperui::{self as ui, Out, PaperView, Theme, tint};
use serde::{Deserialize, Serialize};

use crate::{
    daemon,
    shell::{Shell, WORDS},
};

/// Starting Paperboard comes first, and one that was just connected.
const FIRST: Duration = Duration::from_secs(10);
/// How often it's looked for one, as v0.5 does.
const EVERY: Duration = Duration::from_hours(6);
/// How long a new one may take to say its version. One on Linux unpacks itself for that at times.
const PROBE: Duration = Duration::from_secs(20);

/// Where someone gets it by hand.
const DOWNLOADS: &str = "https://paperboard.dev/downloads/";

#[derive(Clone, Copy, PartialEq)]
enum By {
    Paperboard,
    /// The person, with the same kind of file.
    Hand,
    Administrator,
    /// What someone else made this package for.
    Manager,
}

/// What this one was installed from.
#[derive(Clone)]
struct Install {
    /// As a release says it when it makes the package: `resources/package-type`.
    kind: String,
    by: By,
    /// What starts it. It's asked for while it's there, as Linux names it otherwise once it was replaced.
    program: PathBuf,
}

impl Install {
    /// None for one that nobody installed, such as from `cargo run`.
    fn own() -> Option<Self> {
        let program = env::current_exe().ok()?;
        let folder = program.parent()?;
        let resources = if cfg!(target_os = "macos") { folder.parent()?.join("Resources") } else { folder.join("resources") };
        let kind = fs::read_to_string(resources.join("package-type")).ok()?.trim().to_string();
        let image = env::var_os("APPIMAGE").map(PathBuf::from);
        let by = match kind.as_str() {
            "AppImage" if image.is_some() => By::Paperboard,
            // One that someone unpacked
            "AppImage" => By::Hand,
            "deb" | "rpm" if installer(&kind, &program, is_there).is_none() => By::Hand,
            "deb" | "rpm" | "exe" | "zip" => By::Paperboard,
            "msi" => By::Administrator,
            _ => By::Manager,
        };
        let program = image.filter(|_| kind == "AppImage").unwrap_or(program);
        Some(Self { kind, by, program })
    }

    /// Puts it in this one's place. `file` can have changed since it was checked. With `asked`, someone waits for it.
    fn put(&self, new: &New, asked: bool) -> Result<()> {
        match self.kind.as_str() {
            "AppImage" => put_image(&self.program, new),
            "zip" => put_bundle(self.bundle()?, new),
            "exe" => {
                new.check(&new.file)?;
                // It waits until all of this one has ended
                let mut setup = Command::new(&new.file);
                let how: &[&str] = if asked { &["--updated", "--force-run"] } else { &["--updated", "/S"] };
                setup.args(how).spawn().with_context(|| format!("can't run {}", new.file.display()))?;
                Ok(())
            }
            kind => {
                new.check(&new.file)?;
                let command = installer(kind, &new.file, is_there).ok_or_else(|| Problem::new(&WORDS, "update.noTool"))?;
                let tool = command[0];
                let went = Command::new("pkexec").args(&command).stdin(Stdio::null()).output();
                let went = went.map_err(|error| Problem::new(&WORDS, "update.runFailed").with("tool", "pkexec").with("reason", error))?;
                match went.status.code() {
                    Some(0) => return Ok(()),
                    Some(126) => return Err(Problem::new(&WORDS, "update.noPermission").into()),
                    Some(127) => return Err(Problem::new(&WORDS, "update.noAgent").into()),
                    _ => {}
                }
                let code = went.status.code().map_or_else(|| "?".into(), |code| code.to_string());
                let said = String::from_utf8_lossy(&went.stderr);
                let last: Vec<_> = said.trim().lines().rev().take(5).collect();
                let stopped = Problem::new(&WORDS, "update.toolStopped").with("tool", tool).with("code", code);
                Err(anyhow::Error::from(stopped).context(last.into_iter().rev().collect::<Vec<_>>().join("\n")))
            }
        }
    }

    /// `Paperboard.app`, which the program is in.
    fn bundle(&self) -> Result<&Path> {
        self.program.ancestors().find(|own| own.extension().is_some_and(|own| own == "app")).context("it isn't in an app")
    }

    /// Starts what's in its place now, once this one has ended.
    fn again(&self) -> Result<()> {
        // Its installer sees to that
        if self.kind == "exe" {
            return Ok(());
        }
        let mut command = Command::new("/bin/sh");
        // What it reads has its end when this program does, however that comes
        command.args(["-c", "read -r _; exec \"$@\"", "sh"]).stdin(Stdio::piped());
        match self.kind.as_str() {
            "zip" => command.args(["/usr/bin/open", "-n"]).arg(self.bundle()?),
            _ => command.arg(&self.program),
        };
        paper::keep::on_its_own(&mut command);
        let mut waits = command.spawn().context("can't start it again")?;
        std::mem::forget(waits.stdin.take());
        Ok(())
    }
}

/// What installs a package, and is on this computer. `pkexec` asks for the person's password for it.
fn installer<'a>(kind: &str, file: &'a Path, is_there: impl Fn(&str) -> bool) -> Option<Vec<&'a str>> {
    let file = file.to_str()?;
    let all: &[&[&str]] = match kind {
        "deb" => &[&["apt-get", "install", "-y"], &["dpkg", "-i"]],
        _ => &[&["dnf", "install", "-y"], &["zypper", "--non-interactive", "install", "--allow-unsigned-rpm"], &["rpm", "-U"]],
    };
    let own = all.iter().find(|own| is_there(own[0])).filter(|_| is_there("pkexec"))?;
    Some(own.iter().copied().chain([file]).collect())
}

fn is_there(program: &str) -> bool {
    env::var_os("PATH").is_some_and(|all| env::split_paths(&all).any(|own| own.join(program).is_file()))
}

/// The new one goes beside the old one and is tried there, so the old one goes on if it doesn't start.
fn put_image(own: &Path, new: &New) -> Result<()> {
    let beside = beside(own)?;
    let at = || own.display().to_string();
    let went = fs::copy(&new.file, &beside).with_context(at).and_then(|_| {
        new.check(&beside)?;
        #[cfg(unix)]
        fs::set_permissions(&beside, std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
        new.starts(&beside)?;
        fs::rename(&beside, own).with_context(at)
    });
    if went.is_err() {
        // quiet: why it went wrong is what's said
        let _ = fs::remove_file(&beside);
    }
    went
}

fn put_bundle(own: &Path, new: &New) -> Result<()> {
    new.check(&new.file)?;
    let beside = beside(own)?;
    let old = beside.with_extension("old");
    for left in [&beside, &old] {
        if left.exists() {
            fs::remove_dir_all(left)?;
        }
    }
    // It keeps the links and the signature that are in it
    let went = Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(&new.file).arg(&beside).output()?;
    ensure!(went.status.success(), "{}", String::from_utf8_lossy(&went.stderr).trim());
    let app = beside.join("Paperboard.app");
    new.starts(&app.join("Contents/MacOS/Paperboard"))?;
    fs::rename(own, &old)?;
    if let Err(error) = fs::rename(&app, own) {
        fs::rename(&old, own)?;
        return Err(error.into());
    }
    // This program still runs from there, which a Mac is fine with
    [&beside, &old].into_iter().try_for_each(fs::remove_dir_all)?;
    Ok(())
}

/// On the same disk, where only a file manager that shows everything shows it.
fn beside(own: &Path) -> Result<PathBuf> {
    let name = own.file_name().context("it has no name")?.to_string_lossy();
    Ok(own.with_file_name(format!(".{name}.new")))
}

#[derive(Clone, Debug, PartialEq)]
struct New {
    version: String,
    file: PathBuf,
    sha512: String,
}

impl New {
    fn check(&self, file: &Path) -> Result<()> {
        let actual = fetch::sha512(file)?;
        let name = self.file.file_name().unwrap_or_default().display().to_string();
        let changed = || Problem::new(&WORDS, "update.changed").with("file", name).with("expected", &self.sha512).with("actual", &actual);
        ensure!(actual == self.sha512, changed());
        Ok(())
    }

    fn starts(&self, program: &Path) -> Result<()> {
        let mut asked = Command::new(program).arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).spawn()?;
        let since = Instant::now();
        let ended = loop {
            match asked.try_wait()? {
                Some(ended) => break ended.success(),
                None if since.elapsed() > PROBE => {
                    asked.kill()?;
                    break false;
                }
                None => thread::sleep(Duration::from_millis(20)),
            }
        };
        let said = asked.wait_with_output()?.stdout;
        let is_it = ended && String::from_utf8_lossy(&said).trim() == self.version;
        ensure!(is_it, Problem::new(&WORDS, "update.didNotStart").with("version", &self.version));
        Ok(())
    }
}

#[derive(Default)]
enum State {
    #[default]
    Nothing,
    /// It's for someone else to install.
    Found(String),
    Ready(New),
    Failed {
        version: Option<String>,
        why: String,
    },
}

#[derive(Serialize, Deserialize)]
enum Act {
    Later,
    Page,
    Look,
    Restart,
}

pub struct Updates {
    install: Option<Install>,
    state: State,
    is_busy: bool,
    /// None until there's something to say in it.
    dialog: Option<Entity<PaperView>>,
    is_open: bool,
}

impl Updates {
    pub fn new(cx: &mut Context<Shell>) -> Self {
        let install = Install::own();
        if install.is_some() {
            cx.spawn(async |shell, cx| {
                let mut wait = FIRST;
                loop {
                    cx.background_executor().timer(wait).await;
                    let looks = shell.update(cx, |shell, cx| {
                        let is_connected = shell.views.is_some();
                        if is_connected {
                            shell.look_for_update(false, cx);
                        }
                        is_connected
                    });
                    match looks {
                        Ok(looks) => wait = if looks { EVERY } else { FIRST },
                        // quiet: it's quitting
                        Err(_) => return,
                    }
                }
            })
            .detach();
            // However it quits, as from a Mac's Dock
            cx.on_app_quit(|shell, _| {
                shell.end();
                async {}
            })
            .detach();
        }
        Self { install, state: State::Nothing, is_busy: false, dialog: None, is_open: false }
    }
}

/// What `papercrane update-app` came to, and which version it was about.
fn look(kind: Option<&str>, lang: &str) -> State {
    let mut version = None;
    let went = (|| -> Result<State> {
        let program = daemon::program().context("papercrane isn't beside this program")?;
        let mut command = Command::new(&program);
        command.arg("update-app").args(kind).stdin(Stdio::null()).stdout(Stdio::piped());
        paper::keep::on_its_own(&mut command);
        let mut child = command.spawn().with_context(|| format!("can't run {}", program.display()))?;
        let mut last = None;
        for line in BufReader::new(child.stdout.take().context("it says nothing")?).lines() {
            let said: AppUpdate = serde_json::from_str(&line?)?;
            if let AppUpdate::Found { version: own } = &said {
                version = Some(own.clone());
            }
            last = Some(said);
        }
        child.wait()?;
        Ok(match last.context("it said nothing")? {
            AppUpdate::Newest => State::Nothing,
            AppUpdate::Found { version } => State::Found(version),
            AppUpdate::Ready { version, file, sha512 } => State::Ready(New { version, file, sha512 }),
            AppUpdate::Failed { why } => State::Failed { version: version.clone(), why: in_words(&why, lang) },
        })
    })();
    went.unwrap_or_else(|error| State::Failed { version, why: format!("{error:#}") })
}

/// Why, for people: with what a program said, when it wasn't Paperboard's own words.
fn why(error: &anyhow::Error, lang: &str) -> String {
    let Some(own) = error.downcast_ref::<Problem>() else { return format!("{error:#}") };
    let said = Some(error.to_string()).filter(|said| *said != own.to_string());
    [own.say(lang)].into_iter().chain(said).collect::<Vec<_>>().join("\n").trim().into()
}

/// Does this away from the window, which goes on being drawn.
fn aside<T: Send + 'static>(does: impl FnOnce() -> T + Send + 'static) -> oneshot::Receiver<T> {
    let (tell, told) = oneshot::channel();
    thread::spawn(move || {
        // quiet: it's quitting
        let _ = tell.send(does());
    });
    told
}

impl Shell {
    /// `asked` when someone waits to hear of it.
    pub fn look_for_update(&mut self, asked: bool, cx: &mut Context<Self>) {
        let Some(install) = self.updates.install.as_ref().filter(|_| !self.updates.is_busy) else { return };
        let (kind, lang) = ((install.by == By::Paperboard).then(|| install.kind.clone()), self.lang.clone());
        self.updates.is_busy = true;
        let looked = aside(move || look(kind.as_deref(), &lang));
        cx.spawn(async move |shell, cx| {
            let Ok(state) = looked.await else { return };
            // quiet: it's quitting
            let _ = shell.update(cx, |shell, cx| shell.on_update(state, asked, cx));
        })
        .detach();
    }

    fn on_update(&mut self, state: State, asked: bool, cx: &mut Context<Self>) {
        let was_found = matches!(self.updates.state, State::Found(_));
        let shows = match &state {
            State::Found(_) => !was_found || asked,
            // Being offline for a while is no reason to stop someone
            State::Failed { .. } => asked,
            State::Nothing | State::Ready(_) => false,
        };
        (self.updates.state, self.updates.is_busy) = (state, false);
        self.updates.is_open = shows;
        self.show_update(cx);
    }

    /// Puts the update in place as Paperboard quits, unless it needs someone for that. What went wrong is said to nobody
    /// anymore, and the next start finds the update again.
    fn end(&self) {
        let (Some(install), State::Ready(new)) = (&self.updates.install, &self.updates.state) else { return };
        if self.updates.is_busy || matches!(install.kind.as_str(), "deb" | "rpm") {
            return;
        }
        if let Err(error) = install.put(new, false) {
            eprintln!("paperboard: the update wasn't installed: {}", why(&error, "en"));
        }
    }

    fn act_on_update(&mut self, act: &Act, cx: &mut Context<Self>) {
        self.close_update(cx);
        match act {
            Act::Later => {}
            Act::Look => self.look_for_update(true, cx),
            Act::Page => cx.open_url(DOWNLOADS),
            Act::Restart => {
                let own = cx.entity();
                cx.defer(move |cx| Self::before_quit(&own, |shell, cx| shell.update(cx, Self::restart), cx));
            }
        }
    }

    fn restart(&mut self, cx: &mut Context<Self>) {
        let (Some(install), State::Ready(new)) = (&self.updates.install, &self.updates.state) else { return };
        if self.updates.is_busy {
            return;
        }
        let (install, new, lang) = (install.clone(), new.clone(), self.lang.clone());
        self.updates.is_busy = true;
        let version = new.version.clone();
        let put = aside(move || install.put(&new, true).and_then(|()| install.again()).map_err(|error| why(&error, &lang)));
        cx.spawn(async move |shell, cx| {
            let Ok(went) = put.await else { return };
            // quiet: it's quitting
            let _ = shell.update(cx, |shell, cx| match went {
                // It isn't put in place once more
                Ok(()) => cx.quit(),
                Err(why) => shell.on_update(State::Failed { version: Some(version), why }, true, cx),
            });
        })
        .detach();
    }

    fn show_update(&mut self, cx: &mut Context<Self>) {
        cx.notify();
        let Some(modal) = self.update_dialog() else {
            self.close_update(cx);
            return;
        };
        if !self.updates.is_open {
            return self.close_update(cx);
        }
        let own = cx.weak_entity();
        let dialog = self.updates.dialog.get_or_insert_with(|| {
            let lang = self.lang.clone();
            let act = move |out, cx: &mut App| {
                if let Out::Say(ViewMessage::Act { on, .. }) = out
                    && let Ok(act) = on.read()
                {
                    // quiet: it's quitting
                    let _ = own.update(cx, |own: &mut Self, cx| own.act_on_update(&act, cx));
                }
            };
            cx.new(|cx| PaperView::new(lang, act, cx))
        });
        dialog.update(cx, |dialog, cx| {
            dialog.speak(self.lang.clone(), cx);
            dialog.show(modal, cx);
        });
    }

    fn close_update(&mut self, cx: &mut Context<Self>) {
        self.updates.is_open = false;
        if let Some(dialog) = &self.updates.dialog {
            dialog.update(cx, PaperView::close);
        }
        cx.notify();
    }

    /// The same words and buttons as v0.5's `AppUpdateModal`.
    fn update_dialog(&self) -> Option<Node> {
        let say = |key: &str| self.say(&format!("update.{key}"));
        let with = |key: &str, name: &str, value: &str| self.say_of(&format!("update.{key}"), &[(name, &value)]);
        let button =
            |key: &str, variant, act| PaperButton { key: key.into(), variant, on_click: Action::new(act), children: nodes![say(key)], ..Default::default() };
        let (primary, text) = (PaperButtonVariant::Primary, PaperButtonVariant::Text);
        let by = self.updates.install.as_ref()?.by;
        let by_someone = |lead: String| {
            let how = say(match by {
                By::Administrator => "howAdministrator",
                By::Manager => "howPackageManager",
                By::Paperboard | By::Hand => "howDownload",
            });
            self.say_of("update.packageMessage", &[("lead", &lead), ("how", &how)])
        };
        let mut footer = nodes![button("later", text, Act::Later)];
        let mut error = None;
        let (title, words) = match &self.updates.state {
            State::Nothing => return None,
            State::Found(version) => {
                if by == By::Hand {
                    footer.push(button("download", primary, Act::Page).into());
                }
                ("titleAvailable", by_someone(with("versionAvailable", "version", version)))
            }
            State::Ready(new) => {
                footer.push(button("restartToUpdate", primary, Act::Restart).into());
                ("titleReady", with("downloaded", "version", &new.version))
            }
            State::Failed { version, why } => {
                if matches!(by, By::Paperboard | By::Hand) {
                    footer.push(button("downloadManually", text, Act::Page).into());
                }
                footer.push(button(if by == By::Paperboard { "retryUpdate" } else { "retryCheck" }, primary, Act::Look).into());
                error = Some(PaperError { title: say("couldntUpdate"), error: why.clone(), ..Default::default() });
                let lead = version.as_ref().map_or_else(|| say("failedUnknown"), |version| with("failedVersion", "version", version));
                ("titleFailed", if by == By::Paperboard { with("failedMessage", "lead", &lead) } else { by_someone(say("couldntCheck")) })
            }
        };
        let mut children = nodes![PaperText { children: words, ..Default::default() }];
        children.extend(error.map(Node::from));
        let modal = PaperModal {
            key: "update".into(),
            title: say(title),
            size: ModalSize::Medium,
            on_close: Action::new(Act::Later),
            children: nodes![PaperFlex { gap: PaperSpacing::Full, children, ..Default::default() }],
            footer,
            ..Default::default()
        };
        Some(modal.into())
    }

    /// Over whatever the window shows.
    pub fn draw_update_dialog(&self, cx: &App) -> Option<Div> {
        let dialog = self.updates.dialog.as_ref().filter(|dialog| !dialog.read(cx).is_gone())?;
        Some(div().absolute().inset_0().child(dialog.clone()))
    }

    /// At the right of the window's strip, once there's something to say.
    pub fn draw_update(&self, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let theme = Theme::now(cx);
        let words = match self.updates.state {
            State::Nothing => return None,
            State::Found(_) => "buttonAvailable",
            State::Ready(_) => "restartToUpdate",
            State::Failed { .. } => "buttonFailed",
        };
        let words = self.say(&format!("update.{words}"));
        let button = div()
            .id("update")
            .role(Role::Button)
            .aria_label(words.clone())
            .flex()
            .flex_none()
            .items_center()
            .h(px(ui::CONTROL_SIZE_TINY))
            .px(px(ui::UIGAP_THREEFOURTHS))
            .rounded(px(ui::BORDER_RADIUS_HALF))
            .font_family(ui::FONT_ROUNDED)
            .font_weight(FontWeight::MEDIUM)
            .text_size(px(ui::TEXT_SIZE_2))
            .text_color(theme.text_subtle)
            .cursor_pointer()
            .occlude()
            .tab_index(0)
            .focus_visible(move |style| style.bg(tint(theme.primary, 0.14)))
            .hover(move |style| style.bg(tint(theme.contrast, 0.08)))
            .child(words)
            .on_click(cx.listener(|shell, _, _, cx| {
                shell.updates.is_open = true;
                shell.show_update(cx);
            }));
        Some(button)
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::installer;

    #[test]
    fn packages_are_installed_as_v05_does() {
        let with = |kind, all: &[&str]| installer(kind, Path::new("/a b.deb"), |own| all.contains(&own)).map(|own| own.join(" "));
        assert_eq!(with("deb", &["pkexec", "dpkg", "apt-get"]).as_deref(), Some("apt-get install -y /a b.deb"));
        assert_eq!(with("deb", &["pkexec", "dpkg"]).as_deref(), Some("dpkg -i /a b.deb"));
        assert_eq!(with("rpm", &["pkexec", "rpm", "zypper"]).as_deref(), Some("zypper --non-interactive install --allow-unsigned-rpm /a b.deb"));
        // Nobody could be asked for the password
        assert_eq!(with("rpm", &["dnf"]), None);
        assert_eq!(with("deb", &["pkexec", "dnf"]), None);
    }

    #[cfg(unix)]
    #[test]
    fn an_image_is_replaced_by_one_that_starts() {
        use std::fs;

        use super::{New, Problem, put_image};

        let dir = tempfile::tempdir().unwrap();
        let (own, file) = (dir.path().join("Paperboard.AppImage"), dir.path().join("new"));
        let new = |program: &str| {
            fs::write(&own, "the old one").unwrap();
            fs::write(&file, program).unwrap();
            New { version: "9.0.0".into(), file: file.clone(), sha512: fetch::sha512(&file).unwrap() }
        };
        let good = new("#!/bin/sh\necho 9.0.0\n");
        put_image(&own, &good).unwrap();
        assert_eq!(fs::read(&own).unwrap(), fs::read(&file).unwrap());

        let changed = New { sha512: "0".repeat(128), ..new("#!/bin/sh\necho 9.0.0\n") };
        for bad in [new("#!/bin/sh\nexit 1\n"), new("#!/bin/sh\necho 8.0.0\n"), changed] {
            fs::write(&own, "the old one").unwrap();
            assert!(put_image(&own, &bad).unwrap_err().downcast_ref::<Problem>().is_some());
            assert_eq!(fs::read_to_string(&own).unwrap(), "the old one");
            // Nothing is left of it
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        }
    }
}
