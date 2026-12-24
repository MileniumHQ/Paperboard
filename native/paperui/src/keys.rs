//! What a terminal's keys send, as xterm does.
use gpui::Keystroke;

/// None for a key that types text, which comes on its own, and for one a terminal doesn't have.
/// `app_cursor` is the mode in which the arrows send something else.
pub fn bytes(key: &Keystroke, app_cursor: bool) -> Option<Vec<u8>> {
    let on = key.modifiers;
    if on.platform {
        return None;
    }
    let code = 1 + u8::from(on.shift) + 2 * u8::from(on.alt) + 4 * u8::from(on.control);
    let letter = |letter: char| match (code, app_cursor) {
        (1, true) => format!("\x1bO{letter}"),
        (1, false) => format!("\x1b[{letter}"),
        _ => format!("\x1b[1;{code}{letter}"),
    };
    let number = |number: u8| if code == 1 { format!("\x1b[{number}~") } else { format!("\x1b[{number};{code}~") };
    let function = |letter: char| if code == 1 { format!("\x1bO{letter}") } else { format!("\x1b[1;{code}{letter}") };
    let escaped = |text: &str| if on.alt { format!("\x1b{text}") } else { text.into() };
    let sent = match key.key.as_str() {
        "enter" => escaped("\r"),
        "tab" if on.shift => "\x1b[Z".into(),
        "tab" => escaped("\t"),
        "escape" => escaped("\x1b"),
        "backspace" => escaped(if on.control { "\x08" } else { "\x7f" }),
        "up" => letter('A'),
        "down" => letter('B'),
        "right" => letter('C'),
        "left" => letter('D'),
        "home" => letter('H'),
        "end" => letter('F'),
        "insert" => number(2),
        "delete" => number(3),
        "pageup" => number(5),
        "pagedown" => number(6),
        "f1" => function('P'),
        "f2" => function('Q'),
        "f3" => function('R'),
        "f4" => function('S'),
        "f5" => number(15),
        "f6" => number(17),
        "f7" => number(18),
        "f8" => number(19),
        "f9" => number(20),
        "f10" => number(21),
        "f11" => number(23),
        "f12" => number(24),
        // AltGr is both of them on Windows, and types what the key has there
        _ if on.control && on.alt && cfg!(windows) && key.key_char.is_some() => return None,
        typed if on.control => {
            let mut chars = if typed == "space" { " " } else { typed }.chars();
            let (Some(char), None) = (chars.next(), chars.next()) else { return None };
            let byte = match char.to_ascii_lowercase() {
                'a'..='z' | '[' | '\\' | ']' | '^' | '_' => char.to_ascii_uppercase() as u8 & 0x1f,
                ' ' | '@' | '2' => 0,
                '3'..='7' => char as u8 - b'3' + 0x1b,
                '8' | '?' => 0x7f,
                '/' | '-' => 0x1f,
                _ => return None,
            };
            escaped(str::from_utf8(&[byte]).ok()?)
        }
        // Option types a character of its own on a Mac
        typed if on.alt && !cfg!(target_os = "macos") => match (typed, &key.key_char) {
            ("space", _) => "\x1b ".into(),
            (_, Some(char)) => format!("\x1b{char}"),
            (typed, None) if typed.chars().count() == 1 => format!("\x1b{}", if on.shift { typed.to_uppercase() } else { typed.into() }),
            _ => return None,
        },
        _ => return None,
    };
    Some(sent.into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_send_what_xterm_does() {
        let sends = |key: &'static str, app_cursor| bytes(&Keystroke::parse(key).unwrap(), app_cursor).map(|bytes| String::from_utf8(bytes).unwrap());
        for (key, expected) in [
            ("up", "\x1b[A"),
            ("ctrl-right", "\x1b[1;5C"),
            ("shift-tab", "\x1b[Z"),
            ("ctrl-c", "\x03"),
            ("ctrl-space", "\0"),
            ("ctrl-/", "\x1f"),
            ("alt-backspace", "\x1b\x7f"),
            ("f5", "\x1b[15~"),
            ("shift-f1", "\x1b[1;2P"),
            ("ctrl-alt-x", "\x1b\x18"),
            ("delete", "\x1b[3~"),
        ] {
            assert_eq!(sends(key, false).as_deref(), Some(expected), "{key}");
        }
        assert_eq!(sends("up", true).as_deref(), Some("\x1bOA"));
        assert_eq!(sends("a", false), None);
        assert_eq!(sends("cmd-c", false), None);
    }
}
