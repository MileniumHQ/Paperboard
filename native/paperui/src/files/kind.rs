//! What's said of a file: its symbol and color, what kind of file it is, and when it changed.
use jiff::{Timestamp, Zoned, tz::TimeZone};
use paper::{
    FileKind, FileRow, FileSort, FileSortKey, PaperColor,
    lang::{grouped, size},
};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use crate::WORDS;

pub struct Look {
    pub symbol: &'static str,
    pub color: PaperColor,
    pub kind: &'static str,
}

/// What comes after the last dot of its name, or nothing.
pub fn extension(name: &str) -> &str {
    name.rsplit_once('.').filter(|(own, _)| !own.is_empty()).map_or("", |(_, extension)| extension)
}

pub fn look(row: &FileRow) -> Look {
    let own = |symbol, color, kind| Look { symbol, color, kind };
    if row.kind == FileKind::Folder {
        return own("folder", PaperColor::Primary, "folder");
    }
    // Some are known by their whole name, such as Dockerfile
    let extension = Some(extension(row.name())).filter(|own| !own.is_empty()).unwrap_or(row.name()).to_lowercase();
    match extension.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "bmp" | "ico" | "svg" | "apng" | "jfif" | "heic" | "heif" | "tif" | "tiff" | "psd" | "raw"
        | "cr2" | "nef" | "arw" | "dng" => own("image", PaperColor::Extra2, "image"),
        "mp4" | "m4v" | "webm" | "mov" | "ogv" | "mkv" | "avi" => own("movie", PaperColor::Extra1, "video"),
        "mp3" | "m4a" | "aac" | "wav" | "ogg" | "oga" | "opus" | "flac" | "weba" => own("music_note", PaperColor::Extra3, "audio"),
        "pdf" => own("picture_as_pdf", PaperColor::Danger, "pdf"),
        "glb" | "gltf" | "obj" | "stl" | "ply" | "fbx" | "3mf" | "dae" | "usdz" => own("view_in_ar", PaperColor::Warning, "model"),
        "zip" | "7z" | "tar" | "tgz" | "tbz" | "tbz2" | "txz" | "gz" | "rar" | "xz" | "bz2" | "zst" => own("folder_zip", PaperColor::Warning, "archive"),
        "ttf" | "otf" | "woff" | "woff2" => own("match_case", PaperColor::Primary, "font"),
        "md" | "markdown" | "mdown" | "mkd" => own("article", PaperColor::TextMuted, "markdown"),
        "csv" | "tsv" | "xls" | "xlsx" | "ods" | "numbers" => own("table_view", PaperColor::Success, "spreadsheet"),
        "doc" | "docx" | "odt" | "pages" | "rtf" => own("description", PaperColor::Primary, "document"),
        "ppt" | "pptx" | "odp" | "key" => own("slideshow", PaperColor::Warning, "presentation"),
        "ts" | "mts" | "cts" | "tsx" | "js" | "mjs" | "cjs" | "jsx" | "json" | "jsonc" | "json5" | "css" | "sh" | "bash" | "zsh" | "yml" | "yaml" | "toml"
        | "ini" | "cfg" | "conf" | "properties" | "py" | "rb" | "go" | "rs" | "java" | "kt" | "swift" | "c" | "h" | "cpp" | "hpp" | "cc" | "cs" | "php"
        | "lua" | "sql" | "html" | "htm" | "xml" | "svelte" | "vue" | "scss" | "less" | "dockerfile" | "makefile" | "gradle" | "env" | "lock" | "diff"
        | "patch" => own("code", PaperColor::Primary, "code"),
        "txt" | "text" | "log" => own("description", PaperColor::TextMuted, "text"),
        _ => own("draft", PaperColor::TextMuted, "file"),
    }
}

pub fn kind(row: &FileRow, lang: &str) -> String {
    match (look(row).kind, extension(row.name())) {
        ("file", extension) if !extension.is_empty() => WORDS.get(lang, "files.kinds.extension", &[("extension", &extension.to_uppercase())]),
        (kind, _) => WORDS.get(lang, &format!("files.kinds.{kind}"), &[]),
    }
}

/// What's in a folder, or how large a file is.
pub fn amount(row: &FileRow, lang: &str) -> String {
    match (row.count, row.size) {
        (Some(count), _) if row.kind == FileKind::Folder => WORDS.get(lang, "files.items", &[("count", &grouped(lang, count as u64))]),
        (_, Some(bytes)) if row.kind == FileKind::File || bytes > 0 => size(lang, bytes),
        _ => "—".into(),
    }
}

/// "Today at 4:52 PM", "Nov 3" or "Mar 2, 2024".
pub fn date(modified: Option<u64>, lang: &str) -> String {
    let time = modified.and_then(|time| Timestamp::from_millisecond(time as i64).ok());
    time.map_or_else(|| "—".into(), |time| date_from(&time.to_zoned(TimeZone::system()), &Zoned::now(), lang))
}

fn date_from(time: &Zoned, now: &Zoned, lang: &str) -> String {
    let (hour, minute) = (time.hour(), format!("{:02}", time.minute()));
    let clock = if hour < 12 { "files.morning" } else { "files.afternoon" };
    let clock = WORDS.get(lang, clock, &[("hour", &((hour + 11) % 12 + 1)), ("hour24", &hour), ("minute", &minute)]);
    let yesterday = now.yesterday().ok().map(|day| day.date());
    if time.date() == now.date() {
        return WORDS.get(lang, "files.today", &[("time", &clock)]);
    }
    if Some(time.date()) == yesterday {
        return WORDS.get(lang, "files.yesterday", &[("time", &clock)]);
    }
    let month = WORDS.get(lang, &format!("files.months.{}", time.month()), &[]);
    let words = if time.year() == now.year() { "files.date" } else { "files.dateOfYear" };
    WORDS.get(lang, words, &[("month", &month), ("day", &time.day()), ("year", &time.year())])
}

/// Where one goes among the others: folders first, and "2" before "10".
#[derive(PartialEq, Eq, PartialOrd, Ord)]
pub enum Order {
    Up(bool, (u64, String), String),
    Down(bool, std::cmp::Reverse<((u64, String), String)>),
}

impl Order {
    pub fn of(row: &FileRow, sort: FileSort, lang: &str) -> Self {
        let file = row.kind == FileKind::File;
        let by = match sort.by {
            FileSortKey::Name => Default::default(),
            FileSortKey::Modified => (row.modified.unwrap_or_default(), String::new()),
            FileSortKey::Size => (row.count.filter(|_| !file).map(u64::from).or(row.size).unwrap_or_default(), String::new()),
            FileSortKey::Kind => (0, kind(row, lang)),
        };
        let name = natural(row.name());
        if sort.down { Self::Down(file, std::cmp::Reverse((by, name))) } else { Self::Up(file, by, name) }
    }
}

/// A name for comparing: without case and accents, and with each number after its length.
fn natural(name: &str) -> String {
    let plain: Vec<char> = name.nfd().filter(|char| !is_combining_mark(*char)).flat_map(char::to_lowercase).collect();
    let mut out = String::with_capacity(plain.len() + 4);
    for run in plain.chunk_by(|a, b| a.is_ascii_digit() && b.is_ascii_digit()) {
        if run[0].is_ascii_digit() {
            let zeros = run.iter().take_while(|digit| **digit == '0').count().min(run.len() - 1);
            out.push('0');
            out.extend(char::from_u32((run.len() - zeros) as u32));
            out.extend(&run[zeros..]);
        } else {
            out.extend(run);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use jiff::civil::date;

    use super::*;

    #[test]
    fn folders_come_first_and_numbers_count() {
        let row = |name: &str, kind| FileRow { path: name.into(), kind, ..Default::default() };
        let mut rows: Vec<FileRow> = ["b.txt", "IMG_10.png", "img_9.png", "Été.png", "eta.png", "a.txt"].map(|name| row(name, FileKind::File)).into();
        rows.push(row("Zoo", FileKind::Folder));
        let mut sorted = |down| {
            rows.sort_by_cached_key(|row| Order::of(row, FileSort { by: FileSortKey::Name, down }, "en"));
            rows.iter().map(|row| row.path.clone()).collect::<Vec<_>>()
        };
        assert_eq!(sorted(false), ["Zoo", "a.txt", "b.txt", "eta.png", "Été.png", "img_9.png", "IMG_10.png"]);
        assert_eq!(sorted(true)[..3], ["Zoo", "IMG_10.png", "img_9.png"]);
    }

    #[test]
    fn dates_read_the_way_each_language_has_them() {
        let at = |month, day, hour, minute| date(2026, month, day).at(hour, minute, 0, 0).to_zoned(TimeZone::UTC).unwrap();
        let now = at(3, 1, 9, 0);
        assert_eq!(date_from(&at(3, 1, 0, 5), &now, "en"), "Today at 12:05 AM");
        assert_eq!(date_from(&at(2, 28, 16, 52), &now, "fr-CA"), "Hier à 16\u{a0}h\u{a0}52");
        assert_eq!(date_from(&at(1, 7, 1, 0), &now, "es-MX"), "7 ene");
        assert_eq!(date_from(&at(1, 7, 1, 0), &date(2027, 1, 7).at(1, 0, 0, 0).to_zoned(TimeZone::UTC).unwrap(), "en"), "Jan 7, 2026");
    }
}
