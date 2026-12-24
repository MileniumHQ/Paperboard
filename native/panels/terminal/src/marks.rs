//! What a shell says about itself among its output: the bell, and in the escape sequences terminals agree on:
//! OSC 133 for where a command starts and ends, OSC 7 for the folder it's in. The scripts in
//! `shell/` make shells say it.

/// One still unfinished after this much isn't one a shell sends.
const LONGEST: usize = 8192;

#[derive(Debug, PartialEq)]
pub enum Mark {
    /// The shell waits for a command.
    Prompt,
    /// A command started; its line is empty when the shell didn't say.
    Started(String),
    /// With its exit code.
    Ended(i32),
    Folder(String),
    Bell,
}

/// Finds marks in output that arrives in pieces.
#[derive(Default)]
pub struct Marks {
    /// The mark being read, once its start has been seen.
    open: Option<Vec<u8>>,
    /// The last byte was an escape.
    escaped: bool,
}

impl Marks {
    pub fn read(&mut self, bytes: &[u8]) -> Vec<Mark> {
        let mut found = Vec::new();
        for &byte in bytes {
            let escaped = std::mem::replace(&mut self.escaped, byte == 0x1b);
            match &mut self.open {
                None if escaped && byte == b']' => self.open = Some(Vec::new()),
                None if byte == 0x07 => found.push(Mark::Bell),
                None => {}
                Some(body) if byte == 0x07 || escaped && byte == b'\\' => {
                    found.extend(parse(body));
                    self.open = None;
                }
                Some(body) if body.len() < LONGEST => {
                    if byte != 0x1b {
                        body.push(byte);
                    }
                }
                Some(_) => self.open = None,
            }
        }
        found
    }
}

fn parse(body: &[u8]) -> Option<Mark> {
    let body = str::from_utf8(body).ok()?;
    if let Some(url) = body.strip_prefix("7;file://") {
        let path = decode(&url[url.find('/')?..])?;
        return Some(Mark::Folder(if cfg!(windows) { path.trim_start_matches('/').replace('/', "\\") } else { path }));
    }
    let mut parts = body.strip_prefix("133;")?.split(';');
    match parts.next()? {
        "A" => Some(Mark::Prompt),
        "C" => Some(Mark::Started(parts.find_map(|part| part.strip_prefix("cmdline_url=")).and_then(decode).unwrap_or_default().trim().into())),
        "D" => Some(Mark::Ended(parts.next().and_then(|code| code.parse().ok()).unwrap_or(0))),
        _ => None,
    }
}

/// Undoes percent-encoding.
fn decode(text: &str) -> Option<String> {
    let mut out = Vec::with_capacity(text.len());
    let mut rest = text.bytes();
    while let Some(byte) = rest.next() {
        out.push(match byte {
            b'%' => (char::from(rest.next()?).to_digit(16)? * 16 + char::from(rest.next()?).to_digit(16)?) as u8,
            other => other,
        });
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_are_found_however_output_is_cut() {
        let output = b"\x1b]7;file://host/home/a%20b\x07\x1b]133;A\x07$ ls\r\n\x1b]133;C;cmdline_url=ls%20-l\x1b\\file\x07\r\n\x1b]133;D;2\x07\x1b]0;title\x07";
        let folder = if cfg!(windows) { r"home\a b" } else { "/home/a b" };
        let expected = [Mark::Folder(folder.into()), Mark::Prompt, Mark::Started("ls -l".into()), Mark::Bell, Mark::Ended(2)];
        assert_eq!(Marks::default().read(output), expected);
        let mut marks = Marks::default();
        assert_eq!(output.iter().flat_map(|byte| marks.read(&[*byte])).collect::<Vec<_>>(), expected);
    }
}
