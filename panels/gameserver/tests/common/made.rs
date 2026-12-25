//! Files that a test needs, which are too odd to write by hand.

/// A mod's file, for the tests.
pub fn made(id: &str, built: &str, name: &str, needs: &[&str]) -> Vec<u8> {
    let text = |own: &str| [&[own.len() as u8], own.as_bytes()].concat();
    let mut info = text("modReferences");
    needs.iter().for_each(|own| info.extend(text(own)));
    info.extend([text(""), text("displayName"), text(name), text("side"), vec![0], text("version"), text("1.2"), text("")].concat());
    let long = |own: usize| (own as i32).to_le_bytes().to_vec();
    let entries = [text("Info"), long(info.len()), long(info.len()), text("a.dll"), long(3), long(3)].concat();
    let data = [text(id), text("1.2"), long(2), entries, info, b"abc".to_vec()].concat();
    [b"TMOD".to_vec(), text(built), vec![0; 276], long(data.len()), data].concat()
}
