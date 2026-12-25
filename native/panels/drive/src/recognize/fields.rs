//! Reads the fields of a protobuf message without its schema: the model that reads words and its pieces come in
//! files of that kind, and Drive needs a few fields of each.
use std::ops::Range;

pub struct Field {
    pub number: u64,
    /// Where it begins, with its number.
    pub at: usize,
    /// Where what it holds is: a message, a text, or the bytes of a number.
    pub inside: Range<usize>,
    /// What a whole number says. 0 for anything else.
    pub value: u64,
}

fn number(bytes: &[u8], at: &mut usize) -> Option<u64> {
    let mut value = 0;
    for shift in (0..64).step_by(7) {
        let byte = *bytes.get(*at)?;
        *at += 1;
        value |= u64::from(byte & 127) << shift;
        if byte < 128 {
            return Some(value);
        }
    }
    None
}

/// The fields of the message that's there, in order, of a file of which `bytes` are the beginning. It ends early
/// where they aren't fields.
pub fn fields(bytes: &[u8], inside: Range<usize>) -> impl Iterator<Item = Field> {
    let (mut next, end) = (inside.start, inside.end);
    std::iter::from_fn(move || {
        let at = next;
        let key = number(bytes, &mut next).filter(|_| at < end)?;
        let (mut start, mut value) = (next, 0);
        next = match key % 8 {
            0 => {
                value = number(bytes, &mut next)?;
                next
            }
            1 => next + 8,
            2 => {
                let length = number(bytes, &mut next)?;
                start = next;
                next.checked_add(length.try_into().ok()?)?
            }
            5 => next + 4,
            _ => return None,
        };
        (next <= end).then_some(Field { number: key / 8, at, inside: start..next, value })
    })
}

fn put(mut value: u64, out: &mut Vec<u8>) {
    while value > 127 {
        out.push((value % 128) as u8 | 128);
        value /= 128;
    }
    out.push(value as u8);
}

/// A field that holds bytes: a message, a text or a list.
pub fn holding(number: u64, inside: &[&[u8]]) -> Vec<u8> {
    let mut out = Vec::new();
    put(number * 8 + 2, &mut out);
    put(inside.iter().map(|own| own.len() as u64).sum(), &mut out);
    inside.iter().for_each(|own| out.extend(*own));
    out
}

/// A field that holds a whole number.
pub fn saying(number: u64, value: u64) -> Vec<u8> {
    let mut out = Vec::new();
    put(number * 8, &mut out);
    put(value, &mut out);
    out
}
