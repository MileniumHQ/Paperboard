//! What the small Linux starts with.
use std::io::{Read, Write};

use anyhow::{Context, Result, ensure};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};

const INIT: &str = include_str!("init.sh");

/// The kernel itself. Alpine's for ARM unpacks itself on a computer's own firmware, which there's none of.
pub fn kernel(own: &[u8]) -> Result<Vec<u8>> {
    if own.get(4..8) != Some(b"zimg") {
        return Ok(own.into());
    }
    let number = |at: usize| own.get(at..at + 4).and_then(|own| own.try_into().ok()).map(u32::from_le_bytes).context("the kernel is cut off");
    let (from, length) = (number(8)? as usize, number(12)? as usize);
    ensure!(own.get(24..28) == Some(b"gzip"), "the kernel is packed in a way that isn't known");
    let packed = from.checked_add(length).and_then(|to| own.get(from..to)).context("the kernel is cut off")?;
    let mut kernel = Vec::new();
    GzDecoder::new(packed).read_to_end(&mut kernel)?;
    Ok(kernel)
}

/// Alpine's own files for the start, with the first program from here. The kernel takes one archive after another, and
/// the last file with a name is the one it has.
pub fn files(alpines: &[u8]) -> Result<Vec<u8>> {
    let mut archive = Vec::new();
    for (name, mode, text) in [("init", 0o100_755, INIT), ("TRAILER!!!", 0, "")] {
        let fields = [0, mode, 0, 0, 1, 0, u32::try_from(text.len())?, 0, 0, 0, 0, u32::try_from(name.len() + 1)?, 0];
        archive.extend(b"070701");
        fields.iter().for_each(|own| archive.extend(format!("{own:08x}").bytes()));
        for part in [format!("{name}\0"), text.into()] {
            archive.extend(part.bytes());
            archive.resize(archive.len().next_multiple_of(4), 0);
        }
    }
    let mut all = alpines.to_vec();
    let mut packed = GzEncoder::new(&mut all, Compression::fast());
    packed.write_all(&archive)?;
    packed.finish()?;
    Ok(all)
}

fn quoted(own: &str) -> String {
    format!("'{}'", own.replace('\'', r"'\''"))
}

/// What the program is started with, for a shell.
pub fn start(folder: &str, env: &[(String, String)], words: &[String]) -> String {
    let env: String = env.iter().map(|(name, value)| format!("export {name}={}\n", quoted(value))).collect();
    let words: Vec<_> = words.iter().map(|own| quoted(own)).collect();
    format!("export HOME=/tmp LANG=C.UTF-8\n{env}cd {} && exec {}\n", quoted(folder), words.join(" "))
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    use std::process::Command;

    use super::*;

    #[test]
    fn a_kernel_that_unpacks_itself_is_unpacked() {
        let mut packed = GzEncoder::new(Vec::new(), Compression::fast());
        packed.write_all(b"the kernel").unwrap();
        let packed = packed.finish().unwrap();
        let mut own = b"MZ\0\0zimg".to_vec();
        own.extend(32_u32.to_le_bytes());
        own.extend(u32::try_from(packed.len()).unwrap().to_le_bytes());
        own.extend([0; 8]);
        own.extend(b"gzip\0\0\0\0");
        own.extend(&packed);
        assert_eq!(kernel(&own).unwrap(), b"the kernel");
        assert_eq!(kernel(b"another kind").unwrap(), b"another kind");
        assert!(kernel(&own[..40]).is_err());
    }

    #[test]
    fn the_first_program_comes_after_alpines_own() {
        let all = files(b"alpine").unwrap();
        let mut own = Vec::new();
        GzDecoder::new(all.strip_prefix(b"alpine").unwrap()).read_to_end(&mut own).unwrap();
        // Its header is 110 bytes, and its name goes up to 116
        assert_eq!(&own[110..116], b"init\0\0");
        assert!(own[116..].starts_with(INIT.as_bytes()));
        assert_eq!(own.len() % 4, 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_program_gets_its_words_as_they_are() {
        let folder = tempfile::tempdir().unwrap();
        let words = ["printf", "%s|", "it's", "$(x)", "a b"].map(String::from);
        let script = start(folder.path().to_str().unwrap(), &[("OWN".into(), "'; exit 1 #".into())], &words);
        let said = Command::new("/bin/sh").args(["-c", &script]).output().unwrap();
        assert_eq!(String::from_utf8(said.stdout).unwrap(), "it's|$(x)|a b|");
    }
}
