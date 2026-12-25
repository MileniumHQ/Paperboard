//! What a server says in the game's list, with the codes that color it: a § and a character. A color
//! takes away every look before it.
use paper::styled::{Ink, Look, Styled};

use crate::games::colors::{COLORS, nearest};

/// The gray that the game writes words without a color in.
pub const DEFAULT: &str = COLORS[7].2;

fn formats(look: &mut Look) -> [(char, &mut bool); 5] {
    [('l', &mut look.bold), ('o', &mut look.italic), ('n', &mut look.underline), ('m', &mut look.strikethrough), ('k', &mut look.hidden)]
}

pub fn read(message: &str) -> Styled {
    let (mut out, mut look) = (Styled::default(), Look::default());
    let mut rest = message.chars();
    while let Some(next) = rest.next() {
        if next != '§' {
            out.push(next.encode_utf8(&mut [0; 4]), look);
            continue;
        }
        // One that the game doesn't know is left out there too
        let Some(code) = rest.next().map(|code| code.to_ascii_lowercase()) else { break };
        if let Some((_, _, color, _)) = COLORS.iter().find(|own| own.0 == code) {
            look = Look { ink: Ink::from_hex(color), ..Default::default() };
        } else if code == 'r' {
            look = Look::default();
        } else if let Some((_, format)) = formats(&mut look).into_iter().find(|own| own.0 == code) {
            *format = true;
        }
    }
    out
}

/// The game's color that's most like this one.
fn code_of(ink: Ink) -> char {
    nearest(ink).map_or('7', |own| own.0)
}

/// With as few codes as it takes.
pub fn write(message: &Styled) -> String {
    let (mut out, mut last) = (String::new(), Look::default());
    for (range, mut look) in message.runs() {
        let text = &message.text[range];
        // How the end of a line looks can't be seen
        if text != "\n" && look != last {
            let stays = formats(&mut last).iter().zip(formats(&mut look)).all(|(before, now)| !*before.1 || *now.1);
            if look.ink != last.ink || !stays {
                out.extend(['§', look.ink.map_or('r', code_of)]);
                last = Look::default();
            }
            for ((code, now), before) in formats(&mut look).into_iter().zip(formats(&mut last)) {
                if *now && !*before.1 {
                    out.extend(['§', code]);
                }
            }
            last = look;
        }
        out.push_str(text);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_is_read_as_the_game_does_and_written_with_few_codes() {
        let own = read("§6§lBirch §oHollow§r\n§zA §7calm§K x§");
        assert_eq!(own.text, "Birch Hollow\nA calm x");
        assert_eq!(write(&own), "§6§lBirch §oHollow§r\nA §7calm§k x");
        assert_eq!(read(&write(&own)), own);
        // As a window sends it back
        assert_eq!(write(&Styled::read(&own.to_string())), "§6§lBirch §oHollow§r\nA §7calm§k x");
        let mut other = Styled::default();
        other.push("near gold", Look { ink: Some(Ink::Rgb(250, 160, 10)), ..Default::default() });
        assert_eq!((write(&other), write(&read("plain"))), ("§6near gold".into(), "plain".into()));
    }
}
