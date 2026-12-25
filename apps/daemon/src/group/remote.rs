//! What's run on another computer to look at it, and to put Paperboard there.
use base64::{Engine, prelude::BASE64_STANDARD as BASE64};
use paper::problem::Problem;

use super::{
    look::Version,
    release::{UNIX, WINDOWS, service},
    ssh::{Said, Session, Trouble, plain, problem},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum System {
    Linux,
    Mac,
    Windows,
}

/// Another computer, seen from its shell.
pub struct Remote {
    pub system: System,
    /// As releases name it.
    pub target: String,
    pub user: String,
    /// Or an administrator, on Windows.
    pub is_root: bool,
    /// Where its Paperboard is, if it has one.
    pub program: Option<String>,
    /// `None` for one that doesn't say.
    pub version: Option<Version>,
    /// Whether that runs.
    pub runs: bool,
}

/// As one word of the shell that `line` is for.
pub fn quoted(system: System, word: &str) -> String {
    match system {
        System::Windows => format!("'{}'", word.replace('\'', "''")),
        _ => format!("'{}'", word.replace('\'', r"'\''")),
    }
}

/// A script as one line for whatever shell someone has there.
pub fn line(system: System, script: &str) -> String {
    if system != System::Windows {
        return format!("sh -c {}", quoted(system, script));
    }
    // In letters that need no quotes. What fails stops it, and is said as it is: over SSH, Windows
    // sends errors and progress as XML otherwise
    let all = format!(
        "$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\ntry {{\n{script}\n}} catch {{ [Console]::Error.WriteLine($_.Exception.Message); exit 1 }}\nexit $LASTEXITCODE"
    );
    let bytes: Vec<u8> = all.encode_utf16().flat_map(u16::to_le_bytes).collect();
    format!("powershell -NoProfile -NonInteractive -EncodedCommand {}", BASE64.encode(bytes))
}

/// `--version` of one that's kept elsewhere counts only when there's none where Paperboard installs it.
fn look(system: System) -> String {
    if system != System::Windows {
        return format!(
            r#"echo "@system $(uname -sm)"; echo "@id $(id -u)"; echo "@user $(id -un)"; f="{UNIX}"; [ -x "$f" ] || f="$(command -v papercrane)"; if [ -n "$f" ]; then echo "@program $f"; echo "@version $("$f" --version 2>/dev/null)"; "$f" status >/dev/null 2>&1; echo "@status $?"; fi; exit 0"#
        );
    }
    format!(
        r#""@system Windows $env:PROCESSOR_ARCHITECTURE"
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
"@id $(if ($admin) {{ 0 }} else {{ 1 }})"
"@user $env:USERNAME"
$f = "{WINDOWS}"
if (-not (Test-Path $f)) {{ $c = Get-Command papercrane -ErrorAction SilentlyContinue; $f = if ($c) {{ $c.Source }} else {{ '' }} }}
if ($f) {{
"@program $f"
$ErrorActionPreference = 'Continue'
"@version $(& $f --version 2>$null)"
& $f status *> $null
"@status $LASTEXITCODE"
}}
$global:LASTEXITCODE = 0"#
    )
}

/// `papercrane status` when none runs.
const NONE_RUNS: &str = "3";

impl Remote {
    /// The first thing that's run there, so this signs in too.
    pub async fn look(ssh: &Session) -> Result<Self, Trouble> {
        let mut said = ssh.run(&line(System::Linux, &look(System::Linux)), &[]).await?;
        // Git for Windows brings a `sh` of its own
        let is_unix = said.value("@system").is_some_and(|name| !["MINGW", "MSYS", "CYGWIN"].iter().any(|own| name.starts_with(own)));
        if !is_unix {
            let windows = ssh.run(&line(System::Windows, &look(System::Windows)), &[]).await?;
            if windows.value("@system").is_none() {
                return Err(problem("setup.systemUnknown").with("host", &ssh.target.name).because("reason", said.why()).into());
            }
            said = windows;
        }
        Ok(Self::read(&said)?)
    }

    fn read(said: &Said) -> Result<Self, Problem> {
        let value = |name| said.value(name).map(plain).filter(|value| !value.is_empty());
        let own = value("@system").unwrap_or_default();
        let (kernel, machine) = own.split_once(' ').unwrap_or((&own, ""));
        let arch = match machine.to_ascii_lowercase().as_str() {
            "x86_64" | "amd64" => Some("x64"),
            "aarch64" | "arm64" => Some("arm64"),
            _ => None,
        };
        let (system, name) = match (kernel, arch) {
            ("Linux", Some(_)) => (System::Linux, "linux"),
            ("Darwin", Some(_)) => (System::Mac, "macos"),
            ("Windows", Some(_)) => (System::Windows, "windows"),
            ("Windows", None) => return Err(problem("setup.unsupportedWindows").with("arch", machine)),
            _ => return Err(problem("setup.unsupportedSystem").with("system", &own)),
        };
        let program = value("@program");
        Ok(Self {
            system,
            target: format!("{name}-{}", arch.unwrap_or_default()),
            user: value("@user").unwrap_or_default(),
            is_root: value("@id").as_deref() == Some("0"),
            version: value("@version").as_deref().and_then(Version::read),
            runs: program.is_some() && value("@status").as_deref() != Some(NONE_RUNS),
            program,
        })
    }

    async fn run(&self, ssh: &Session, script: &str, input: &[u8]) -> Result<Said, Trouble> {
        ssh.run(&line(self.system, script), input).await
    }

    /// Puts the program there, once all of it has arrived as it was sent. `from` is the file it's in.
    pub async fn install(&mut self, ssh: &Session, from: &std::path::Path, bytes: &[u8], sum: &str, mark: &str) -> Result<(), Trouble> {
        let of = |key| problem(key).with("host", &ssh.target.name);
        let said = if self.system == System::Windows {
            // Its PowerShell stops reading what's long
            let part = format!("papercrane-{mark}.part");
            let copied = ssh.copy(from, &part).await?;
            if copied.code != Some(0) {
                return Err(of("setup.copyFailed").because("reason", copied.why()).into());
            }
            // One that runs can't be replaced, only renamed. What earlier ones left goes once it doesn't
            let script = format!(
                r#"$p = Join-Path $env:USERPROFILE '{part}'; $f = "{WINDOWS}"
if ((Get-FileHash -Algorithm SHA256 $p).Hash -ne '{sum}') {{ Remove-Item -Force $p; exit {CHANGED} }}
New-Item -ItemType Directory -Force (Split-Path $f) | Out-Null
Remove-Item -Force "$f.*.old" -ErrorAction SilentlyContinue
if (Test-Path $f) {{ Move-Item -Force $f "$f.{mark}.old" }}
Move-Item -Force $p $f
"@program $f"
$global:LASTEXITCODE = 0"#
            );
            self.run(ssh, &script, &[]).await?
        } else {
            let script = format!(
                r#"f="{UNIX}"; p="$f.{mark}.part"; mkdir -p "${{f%/*}}" && cat > "$p" || {{ rm -f "$p"; exit 1; }}; s="$({{ sha256sum 2>/dev/null || shasum -a 256; }} < "$p" | cut -d" " -f1)"; [ "$s" = {sum} ] || {{ rm -f "$p"; exit {CHANGED}; }}; chmod 755 "$p" && mv -f "$p" "$f" && echo "@program $f""#
            );
            self.run(ssh, &script, bytes).await?
        };
        if said.code == Some(CHANGED) {
            return Err(of("setup.checksumDiffers").into());
        }
        let program = said.value("@program").map(plain).filter(|_| said.code == Some(0));
        self.program = Some(program.ok_or_else(|| of("setup.copyFailed").because("reason", said.why()))?);
        Ok(())
    }

    /// Has it start with the computer, and now. Returns whether it's likely to stop once whoever is
    /// signed in leaves.
    pub async fn start(&self, ssh: &Session) -> Result<bool, Trouble> {
        let password = ssh.password();
        let program = self.program.as_deref().unwrap_or_default();
        let script = service(self.system, program, self.is_root, password.is_some());
        let said = self.run(ssh, &script, password.as_deref().unwrap_or_default()).await?;
        if said.code != Some(0) {
            return Err(problem("setup.startFailed").with("host", &ssh.target.name).because("reason", said.why()).into());
        }
        if self.system != System::Linux || self.is_root {
            return Ok(false);
        }
        let sudo = if password.is_some() { "sudo -S -p ''" } else { "sudo -n" };
        let script = format!(
            r#"u="$(id -un)"; [ "$(loginctl show-user "$u" -p Linger --value 2>/dev/null)" = yes ] || loginctl --no-ask-password enable-linger "$u" 2>/dev/null || {sudo} loginctl enable-linger "$u""#
        );
        Ok(self.run(ssh, &script, password.as_deref().unwrap_or_default()).await?.code != Some(0))
    }

    /// What shows a code there for as long as it runs.
    pub fn pair(&self) -> String {
        let program = quoted(self.system, self.program.as_deref().unwrap_or_default());
        line(
            self.system,
            &if self.system == System::Windows {
                format!("$ErrorActionPreference = 'Continue'; & {program} pair --json")
            } else {
                format!("exec {program} pair --json")
            },
        )
    }
}

/// What a script ends with when the program isn't what was sent.
const CHANGED: i32 = 9;
