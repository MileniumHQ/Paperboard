//! Java's properties files. Only the line of what's set is written anew: comments and order stay.
use std::{
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};

pub struct Properties {
    path: PathBuf,
    lines: Vec<String>,
}

impl Properties {
    /// One that isn't there is empty.
    pub fn load(path: &Path) -> Result<Self> {
        let text = super::read(path)?.map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
        let mut lines: Vec<String> = Vec::new();
        for line in text.lines() {
            // A line that ends in a backslash goes on in the next
            match lines.last_mut().filter(|last| goes_on(last)) {
                Some(last) => {
                    last.push('\n');
                    last.push_str(line);
                }
                None => lines.push(line.into()),
            }
        }
        Ok(Self { path: path.into(), lines })
    }

    pub fn get(&self, key: &str) -> Option<String> {
        self.lines.iter().rev().filter_map(|line| entry(line)).find(|(own, _)| own == key).map(|(_, value)| value)
    }

    pub fn set(&mut self, key: &str, value: &str) {
        let line = format!("{key}={}", escaped(value));
        let mut found = false;
        for own in self.lines.iter_mut().filter(|own| entry(own).is_some_and(|(own, _)| own == key)) {
            own.clone_from(&line);
            found = true;
        }
        if !found {
            self.lines.push(line);
        }
    }

    /// It's saved in this folder from now on.
    pub fn move_to(&mut self, folder: &Path) {
        self.path = folder.join(self.path.file_name().unwrap_or_default());
    }

    pub fn save(&self) -> Result<()> {
        let new = self.path.with_extension("new");
        fs::write(&new, self.lines.join("\n") + "\n").and_then(|()| fs::rename(&new, &self.path)).with_context(|| self.path.display().to_string())
    }
}

fn goes_on(line: &str) -> bool {
    !line.trim_start().starts_with(['#', '!']) && line.bytes().rev().take_while(|byte| *byte == b'\\').count() % 2 == 1
}

fn entry(line: &str) -> Option<(String, String)> {
    let line = line.trim_start();
    if line.is_empty() || line.starts_with(['#', '!']) {
        return None;
    }
    let mut escaped = false;
    let end = line.find(|c: char| {
        let ends = !escaped && (c == '=' || c == ':' || c.is_whitespace());
        escaped = !escaped && c == '\\';
        ends
    });
    let (key, rest) = line.split_at(end.unwrap_or(line.len()));
    let rest = rest.trim_start();
    Some((plain(key), plain(rest.strip_prefix(['=', ':']).unwrap_or(rest).trim_start())))
}

/// So that every version of Java reads it, also those that take these files for Latin-1.
fn escaped(value: &str) -> String {
    let mut out = String::new();
    for (at, unit) in value.encode_utf16().enumerate() {
        match char::from_u32(unit.into()) {
            Some('\\') => out.push_str("\\\\"),
            Some('\n') => out.push_str("\\n"),
            Some(' ') if at == 0 => out.push_str("\\ "),
            Some(own @ ' '..='~') => out.push(own),
            _ => out.push_str(&format!("\\u{unit:04X}")),
        }
    }
    out
}

/// Without its escapes.
fn plain(text: &str) -> String {
    let mut out = Vec::new();
    let mut rest = text.chars().peekable();
    while let Some(next) = rest.next() {
        if next != '\\' {
            out.extend(next.encode_utf16(&mut [0; 2]).iter());
            continue;
        }
        match rest.next() {
            Some('n') => out.push(b'\n'.into()),
            Some('t') => out.push(b'\t'.into()),
            Some('r') => out.push(b'\r'.into()),
            Some('\n') => while rest.next_if(|c| c.is_whitespace()).is_some() {},
            Some('u') => {
                let code: String = rest.by_ref().take(4).collect();
                out.extend(u16::from_str_radix(&code, 16));
            }
            Some(other) => out.extend(other.encode_utf16(&mut [0; 2]).iter()),
            None => {}
        }
    }
    String::from_utf16_lossy(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_is_read_like_java_does_and_set_without_touching_the_rest() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("server.properties");
        let text = "#Minecraft server properties\nmotd=\\u00A7aBlock Builders\\n\\u00a77since\\: May\nserver-port = 25565\n  level-name:My\\ World\nlong=a\\\n    b\n!last\n";
        fs::write(&path, text).unwrap();
        let mut own = Properties::load(&path).unwrap();
        assert_eq!(own.get("motd").as_deref(), Some("§aBlock Builders\n§7since: May"));
        assert_eq!((own.get("server-port").as_deref(), own.get("level-name").as_deref()), (Some("25565"), Some("My World")));
        assert_eq!((own.get("long").as_deref(), own.get("#Minecraft"), own.get("none")), (Some("ab"), None, None));
        own.set("server-port", "25570");
        own.set("new", " §a\\Zoë\n🎮");
        assert_eq!(own.get("new").as_deref(), Some(" §a\\Zoë\n🎮"));
        own.save().unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            text.replace("server-port = 25565", "server-port=25570") + "new=\\ \\u00A7a\\\\Zo\\u00EB\\n\\uD83C\\uDFAE\n"
        );
    }
}
