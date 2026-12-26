//! What goes along when someone tells us of a problem, if they like: this computer's system, its panels and the
//! end of its logs. Whatever could say who someone is, or let anybody in, is taken out before they see it, and
//! what they see is what's sent.
use std::{
    cmp::Reverse,
    env,
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    net::{IpAddr, Ipv6Addr},
    path::Path,
    sync::LazyLock,
};

use paper::Installed;
use regex::{Captures, Regex};
use serde_json::json;
use sysinfo::System;

/// The most characters that the service takes, as it counts them (UTF-16).
pub const MOST: u32 = 10_000;
const MOST_DETAILS: usize = 60_000;
/// How much of each log is read, from its end, and how much of a line is kept.
const TAIL: u64 = 256 * 1024;
const LINE: usize = 2000;
const LINES: usize = 200;

/// The names that may be in a log.
struct Who {
    home: Vec<Regex>,
    /// The longest first, each with what's said instead.
    names: Vec<(Regex, &'static str)>,
}

impl Who {
    fn new(home: &str, user: &str, computers: &[String]) -> Self {
        let named = |name: &str| pattern(&format!("(?i){}", regex::escape(name)));
        let home = [home.into(), home.replace('\\', "/"), home.replace('/', "\\")].into_iter().filter(|home| home.len() > 1);
        let mut names = Vec::new();
        let known = computers.iter().map(|name| (name.trim(), "<computer>")).chain([(user.trim(), "<user>")]);
        // An address is gone already, and its first number isn't a name
        for (name, instead) in known.filter(|(name, _)| name.parse::<IpAddr>().is_err()) {
            let all = [name, name.split('.').next().unwrap_or_default()];
            names.extend(all.into_iter().filter(|name| name.chars().count() >= 3).map(|name| (name, instead)));
        }
        names.sort_by_key(|(name, _)| Reverse(name.len()));
        names.dedup();
        Self { home: home.map(|home| named(&home)).collect(), names: names.into_iter().map(|(name, instead)| (named(name), instead)).collect() }
    }
}

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("a pattern")
}

/// Keys that look like ones, whatever is said before them: a JWT, a Discord bot's, and those of OpenAI, Anthropic,
/// GitHub, Slack, AWS and Google.
static KEYS: LazyLock<[Regex; 3]> = LazyLock::new(|| {
    [
        r"\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}",
        r"\b[MNO][\w-]{23,27}\.[\w-]{6}\.[\w-]{27,40}\b",
        r"\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,})",
    ]
    .map(pattern)
});
/// `token=…`, `"password": "…"`, `Authorization: Bearer …`.
static NAMED: LazyLock<Regex> = LazyLock::new(|| {
    pattern(concat!(
        r"(?i)\b((?:(?:access|refresh|api|bot|auth|session|client)[_-]?)?(?:token|secret|password|passwd|passphrase|api[_-]?key|authorization|cookie|signature))",
        r#"(["']?\s*[:=]\s*)(?:(")[^"\n]*"|(')[^'\n]*'|(?:Bearer\s+|Basic\s+)?[^\s"',;&)}\]]+)"#
    ))
});
static SIGNED_IN: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)\b([a-z][\w+.-]*://)[^/\s:@]+(?::[^/\s@]*)?@"));
static EMAIL: LazyLock<Regex> = LazyLock::new(|| pattern(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b"));
static LOCAL_NAME: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)\b[\w-]+\.local\b"));
static IPV4: LazyLock<Regex> = LazyLock::new(|| pattern(r"\b(?:\d{1,3}\.){3}\d{1,3}\b"));
static IPV6: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)([0-9a-f:.]*:[0-9a-f:.]*)(?:%[\w.-]+)?"));
static LOOKS: LazyLock<Regex> = LazyLock::new(|| pattern(r"\x1b\[[0-9;?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f]"));

/// A line with everything replaced that could say who someone is, or let anybody in.
fn scrub(line: &str, who: &Who) -> String {
    let mut out = LOOKS.replace_all(line, "").into_owned();
    for key in KEYS.iter() {
        out = key.replace_all(&out, "<secret>").into_owned();
    }
    let named = |own: &Captures| {
        let quote = own.get(3).or(own.get(4)).map_or("", |quote| quote.as_str());
        format!("{}{}{quote}<secret>{quote}", &own[1], &own[2])
    };
    out = NAMED.replace_all(&out, named).into_owned();
    out = SIGNED_IN.replace_all(&out, "$1<secret>@").into_owned();
    out = EMAIL.replace_all(&out, "<email>").into_owned();
    out = LOCAL_NAME.replace_all(&out, "<computer>").into_owned();
    // Only the folder itself: /home/bobby isn't /home/bob's
    let ends = |after: &str| {
        let mut after = after.chars();
        match after.next() {
            Some('.') => after.next().is_none_or(char::is_whitespace),
            next => next.is_none_or(|own| !is_in_name(own)),
        }
    };
    for home in &who.home {
        out = swap(&out, home, "~", |_| true, ends);
    }
    out = scrub_ipv6(&out);
    out = IPV4.replace_all(&out, |own: &Captures| if matches!(&own[0], "127.0.0.1" | "0.0.0.0") { own[0].into() } else { String::from("<ip>") }).into_owned();
    let apart = |own: Option<char>| own.is_none_or(|own| own == '.' || !is_in_name(own));
    for (name, instead) in &who.names {
        out = swap(&out, name, instead, |before| apart(before.chars().next_back()), |after| apart(after.chars().next()));
    }
    out
}

fn is_in_name(own: char) -> bool {
    own.is_alphanumeric() || matches!(own, '_' | '-' | '.')
}

/// Replaces some words where what's before and after them is right.
fn swap(text: &str, words: &Regex, with: &str, before: impl Fn(&str) -> bool, after: impl Fn(&str) -> bool) -> String {
    let instead = |own: &Captures| {
        let at = own.get(0).expect("all of it").range();
        if before(&text[..at.start]) && after(&text[at.end..]) { with.into() } else { own[0].to_string() }
    };
    words.replace_all(text, instead).into_owned()
}

fn scrub_ipv6(text: &str) -> String {
    let instead = |own: &Captures| {
        let (all, body) = (&own[0], &own[1]);
        // After a word there's only one when it was named: `ip:fe80::1`
        let is_named = text[..own.get(0).expect("all of it").start()].chars().next_back().is_some_and(|last| last.is_alphanumeric() || last == '_');
        let colon = if is_named { ":" } else { "" };
        let Some(body) = body.strip_prefix(colon) else { return all.to_string() };
        // What ends a sentence isn't a part of it
        let whole = [body, body.trim_end_matches([':', '.'])].into_iter().find_map(|own| Some((own, own.parse::<Ipv6Addr>().ok()?)));
        match whole {
            Some((address, ip)) if !ip.is_loopback() && !ip.is_unspecified() => format!("{colon}<ip>{}", &body[address.len()..]),
            _ => all.to_string(),
        }
    };
    IPV6.replace_all(text, instead).into_owned()
}

fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The last lines of a log, or none when there's no such log.
fn tail(log: &Path) -> io::Result<Vec<String>> {
    let mut file = match File::open(log) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        file => file?,
    };
    let start = file.metadata()?.len().saturating_sub(TAIL);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(TAIL).read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes);
    // The first one may have been cut, and then half a secret doesn't look like one
    let lines: Vec<_> = text.lines().skip(usize::from(start > 0)).filter(|line| !line.trim().is_empty()).collect();
    Ok(lines[lines.len().saturating_sub(LINES)..].iter().map(|line| (*line).to_string()).collect())
}

/// Puts it together: what's short is kept, and of the logs their ends.
fn compose(head: &str, logs: Vec<(String, Vec<String>)>, who: &Who) -> String {
    let short = |line: String| match line.char_indices().nth(LINE) {
        Some((at, _)) => format!("{} …(cut)", &line[..at]),
        None => line,
    };
    let mut logs: Vec<_> = logs.into_iter().map(|(name, lines)| (name, lines.iter().map(|line| short(scrub(line, who))).collect::<Vec<_>>(), false)).collect();
    let head: String = head.lines().map(|line| scrub(line, who) + "\n").collect();
    let size = |lines: &[String]| lines.iter().map(|line| length(line) + 1).sum::<usize>();
    let mut room = MOST_DETAILS.saturating_sub(length(&head) + logs.iter().map(|(name, ..)| length(name) + 40).sum::<usize>());
    // The shortest first, so that what they leave is for the others
    let mut order: Vec<usize> = (0..logs.len()).collect();
    order.sort_by_key(|at| size(&logs[*at].1));
    for (done, at) in order.iter().enumerate() {
        let share = room / (order.len() - done);
        let (_, lines, cut) = &mut logs[*at];
        let mut now = size(lines);
        let gone = lines
            .iter()
            .take_while(|line| {
                now > share && {
                    now -= length(line) + 1;
                    true
                }
            })
            .count();
        lines.drain(..gone);
        *cut = gone > 0;
        room -= size(lines);
    }
    let said = logs.into_iter().map(|(name, lines, cut)| {
        let note = if cut { ", older ones cut" } else { "" };
        format!("\n{name} ({} lines{note}):\n{}\n", lines.len(), if lines.is_empty() { "(nothing)".into() } else { lines.join("\n") })
    });
    head + &said.collect::<String>()
}

fn system() -> (&'static str, String) {
    let name = match env::consts::OS {
        "macos" => "macOS",
        "windows" => "Windows",
        _ => "Linux",
    };
    let version = match name {
        "macOS" => System::os_version(),
        "Windows" => System::kernel_version().map(|build| format!("10.0.{build}")),
        _ => System::kernel_version(),
    };
    (name, version.unwrap_or_else(|| "unknown".into()))
}

/// `names` are those of all computers.
pub fn details(home: &Path, parts: &[Installed], names: Vec<String>) -> io::Result<String> {
    let user = env::var("USER").or_else(|_| env::var("USERNAME")).unwrap_or_default();
    let folder = env::home_dir().map(|home| home.display().to_string()).unwrap_or_default();
    let paired = names.len().saturating_sub(1);
    let who = Who::new(&folder, &user, &names.into_iter().chain(System::host_name()).collect::<Vec<_>>());
    let (name, version) = system();
    let mut head = format!("This computer: {name} {version}\nPaired computers: {paired}\nOn it:\n");
    for own in parts {
        head += &format!("- {} {}\n", own.info.id, own.info.version);
    }
    let logs = ["papercrane"].into_iter().chain(parts.iter().skip(1).map(|own| own.info.id.as_str()));
    let logs = logs.map(|name| Ok((name.to_string(), tail(&home.join("logs").join(format!("{name}.log")))?))).collect::<io::Result<_>>()?;
    Ok(compose(&head, logs, &who))
}

/// What the service is sent.
pub fn issue(text: &str, details: &str, browser: bool) -> serde_json::Value {
    let (os, os_version) = system();
    // As Node calls them
    let arch = match env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "ia32",
        other => other,
    };
    let shell = if browser { "browser" } else { "window" };
    json!({ "text": text.trim(), "details": details, "context": { "appVersion": env!("CARGO_PKG_VERSION"), "os": os, "osVersion": os_version, "arch": arch, "shell": shell } })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn who(home: &str, user: &str, computers: &[&str]) -> Who {
        Who::new(home, user, &computers.iter().map(|own| (*own).into()).collect::<Vec<_>>())
    }

    fn alex() -> Who {
        who("/home/alex", "alex", &["alex-desktop.lan", "Workshop", "10.0.0.5", "Atelier d'Éloïse"])
    }

    #[test]
    fn nothing_says_who_someone_is_or_lets_anybody_in() {
        // Put together here, so that nobody takes it for a real one
        let bot = ["MTA5ODc2NTQzMjEwOTg3NjU0", "GaBcDe", "abcdefghijklmnopqrstuvwxyz0123456"].join(".");
        for (said, kept) in [
            (r"Loaded /home/alex/.paperboard/panels/x", "Loaded ~/.paperboard/panels/x"),
            ("alex-desktop (192.168.88.19:45911) and Workshop at fe80:0:0:0:1c2b:3a4d:5e6f:7081", "<computer> (<ip>:45911) and <computer> at <ip>"),
            ("paired with atelier d'éloïse.", "paired with <computer>."),
            ("signed in as alex@example.com", "signed in as <email>"),
            ("kitchen-pc.local:45464 is gone", "<computer>:45464 is gone"),
            ("GET https://user:hunter2@example.com/x?token=abc123&page=2", "GET https://<secret>@example.com/x?token=<secret>&page=2"),
            (r#"{"apiKey": "sk-ant-abcdefghijklmnop1234", "password":"p4ss word"}"#, r#"{"apiKey": "<secret>", "password":"<secret>"}"#),
            ("Authorization: Bearer abc.def.ghi", "Authorization: <secret>"),
            (&format!("bot {bot} ready"), "bot <secret> ready"),
            ("jwt eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJlLXZhbHVl", "jwt <secret>"),
            ("color \x1b[31mred\x1b[0m bell\x07", "color red bell"),
            ("listening on 127.0.0.1:38419", "listening on 127.0.0.1:38419"),
            ("drwx alex users", "drwx <user> users"),
        ] {
            assert_eq!(scrub(said, &alex()), kept);
        }
        let windows = who(r"C:\Users\alex", "alex", &[]);
        assert_eq!(scrub(r"C:\Users\alex\AppData and c:/users/Alex/x", &windows), r"~\AppData and ~/x");
        let bob = who("/home/bob", "bob", &[]);
        assert_eq!(scrub("/home/bob/notes.txt /home/bobby/notes.txt /home/bob. at /home/bob", &bob), "~/notes.txt /home/bobby/notes.txt ~. at ~");
        let numbers = who("/", "x", &["192.168.1.20", "127.0.0.1", "fe80::1", "Workshop"]);
        assert_eq!(scrub("pid 127 port 192 uptime 168 on 192.168.1.20, Workshop up", &numbers), "pid 127 port 192 uptime 168 on <ip>, <computer> up");
    }

    #[test]
    fn addresses_go_in_every_form() {
        for (said, kept) in [
            ("peer 2001:db8:85a3::8a2e:370:7334 up", "peer <ip> up"),
            ("listening on [2a02:1810:4d02:5c00::1]:45464", "listening on [<ip>]:45464"),
            ("link fe80::1c2b:3cff:fe4d:5e6f%en0 down", "link <ip> down"),
            ("dialing fe80::1: refused", "dialing <ip>: refused"),
            ("mapped ::ffff:192.168.1.9 seen", "mapped <ip> seen"),
            ("loopback ::1 and [::1]:3000", "loopback ::1 and [::1]:3000"),
            ("ip:2001:db8:85a3::8a2e:370:7334 and host:fe80::1c2b:3cff:fe4d:5e6f%en0", "ip:<ip> and host:<ip>"),
            ("at time:10:00:01 ratio:3:2", "at time:10:00:01 ratio:3:2"),
            ("2026-11-23T10:00:01.000Z at 10:00:01 ratio 3:2 Foo::bar", "2026-11-23T10:00:01.000Z at 10:00:01 ratio 3:2 Foo::bar"),
        ] {
            assert_eq!(scrub(said, &alex()), kept);
        }
    }

    #[test]
    fn what_is_too_long_loses_its_oldest_lines() {
        let long: Vec<_> = (0..200).map(|line| format!("{line} {} sk-ant-abcdefghijklmnop1234 end", "é".repeat(1980))).collect();
        let short = vec!["one".to_string(), "two".to_string()];
        let details =
            compose("This computer: Linux 7\n", vec![("papercrane".into(), short), ("a.panel".into(), long), ("b.panel".into(), Vec::new())], &alex());
        assert!(length(&details) <= MOST_DETAILS && length(&details) > MOST_DETAILS - 2 * LINE);
        assert!(details.starts_with("This computer: Linux 7\n\npapercrane (2 lines):\none\ntwo\n\na.panel ("));
        // It's scrubbed before it's cut, or half a key would be left
        assert!(details.contains(", older ones cut):\n") && details.contains("\n199 é") && !details.contains("sk-ant"));
        assert!(details.ends_with("\n\nb.panel (0 lines):\n(nothing)\n"));
    }
}
