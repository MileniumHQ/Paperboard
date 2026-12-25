//! What the maps of a game are called and look like, off the page of a wiki that lists them. The server has neither.
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};

use anyhow::Result;
use fetch::Url;
use paper::problem::Problem;
use tokio::sync::Mutex;

use super::Wiki;
use crate::{
    WORDS,
    games::{Endpoints, release::service},
};

/// How long the page is good for, and how long until it's asked for again after it didn't come.
const FRESH: Duration = Duration::from_secs(24 * 3600);
const TROUBLE: Duration = Duration::from_secs(60);

/// By their files' names in lower case.
#[derive(Debug, Default)]
pub struct Listed {
    pub titles: BTreeMap<String, String>,
    pub pictures: BTreeMap<String, String>,
}

type Kept = HashMap<String, (Instant, Result<Arc<Listed>, Problem>)>;

/// One that's kept, or got now. So many ask at once that all wait for the first.
pub async fn listed(wiki: &'static Wiki, endpoints: &Endpoints) -> Result<Arc<Listed>> {
    static KEPT: LazyLock<Mutex<Kept>> = LazyLock::new(Mutex::default);
    let page = format!("{}{}", service(endpoints, wiki.service)?, wiki.page);
    let mut kept = KEPT.lock().await;
    let good = |(at, went): &&(Instant, Result<_, _>)| at.elapsed() < if went.is_ok() { FRESH } else { TROUBLE };
    if let Some((_, went)) = kept.get(&page).filter(good) {
        return Ok(went.clone()?);
    }
    let went = match fetch::text(&page).await {
        Ok(text) => Some(read(&text, &page)).filter(|own| !own.pictures.is_empty()).map(Arc::new),
        Err(error) => {
            kept.insert(page, (Instant::now(), Err(Problem::from(&error))));
            return Err(error.into());
        }
    };
    // What a page looks like that they changed
    let went = went.ok_or_else(|| Problem::new(&WORDS, "wikiChanged").with("page", &page));
    kept.insert(page, (Instant::now(), went.clone()));
    Ok(went?)
}

fn upto<'a>(text: &'a str, end: &str) -> &'a str {
    text.split_once(end).map_or(text, |(own, _)| own)
}

/// What an element is set to.
fn value(tag: &str, name: &str) -> Option<String> {
    let (_, own) = tag.split_once(&format!(" {name}=\""))?;
    Some(plain(upto(own, "\"")))
}

/// Without elements, and with the characters that stand for others.
fn plain(text: &str) -> String {
    let mut parts = text.split('<');
    let mut own: String = parts.next().unwrap_or_default().into();
    parts.for_each(|part| own += part.split_once('>').map_or("", |(_, rest)| rest));
    let mut all = String::new();
    let mut rest = own.as_str();
    while let Some((before, after)) = rest.split_once('&') {
        all += before;
        let known = after.split_once(';').and_then(|(name, rest)| Some((character(name)?, rest)));
        rest = known.map_or(after, |(_, rest)| rest);
        all.push(known.map_or('&', |(own, _)| own));
    }
    (all + rest).split_whitespace().collect::<Vec<_>>().join(" ")
}

fn character(name: &str) -> Option<char> {
    Some(match name {
        "amp" => '&',
        "quot" => '"',
        "apos" => '\'',
        "lt" => '<',
        "gt" => '>',
        "nbsp" => ' ',
        _ => {
            let number = name.strip_prefix('#')?;
            let hex = number.strip_prefix(['x', 'X']).map(|own| u32::from_str_radix(own, 16));
            char::from_u32(hex.unwrap_or_else(|| number.parse()).ok()?)?
        }
    })
}

/// A row of its table has a map's picture, then what it's called, and somewhere its file.
fn read(text: &str, page: &str) -> Listed {
    let mut all = Listed::default();
    let Ok(page) = Url::parse(page) else { return all };
    for row in text.split("<tr").skip(1).map(|own| upto(own, "</tr>")) {
        let files: Vec<&str> = row.split("<code>").skip(1).map(|own| upto(own, "</code>").trim()).collect();
        let &[file] = files.as_slice() else { continue };
        let Some((_, image)) = row.split_once("<img ") else { continue };
        let image = format!(" {}", upto(image, ">"));
        // The largest that the page itself has, as others may not be there
        let small = value(&image, "src").map(|own| (1.0, own));
        let larger = value(&image, "srcset").unwrap_or_default();
        let larger = larger.split(',').filter_map(|own| {
            let (address, size) = own.trim().split_once(' ')?;
            Some((size.trim_end_matches(['x', 'w']).parse::<f32>().ok()?, address.to_string()))
        });
        let best = small.into_iter().chain(larger).max_by(|one, other| one.0.total_cmp(&other.0));
        let Some(address) = best.and_then(|(_, own)| page.join(&own).ok()) else { continue };
        let is_name = !file.is_empty() && file.bytes().all(|own| own.is_ascii_alphanumeric() || own == b'_');
        if !is_name || address.origin() != page.origin() {
            continue;
        }
        let file = file.to_lowercase();
        let cells: Vec<&str> = row.split("<td").skip(1).map(|own| upto(own, "</td>")).collect();
        let beside = cells.iter().position(|own| own.contains("<img ")).and_then(|at| cells.get(at + 1)).filter(|own| !own.contains("<code>"));
        let title = beside.and_then(|own| own.split_once('>')).map(|(_, own)| plain(own)).unwrap_or_default();
        // One that's called what its file is has no other name
        if !title.is_empty() && title.to_lowercase() != file {
            all.titles.entry(file.clone()).or_insert(title);
        }
        all.pictures.entry(file).or_insert_with(|| address.into());
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_has_a_name_and_a_picture_of_each_map() {
        let row = |image: &str, name: &str, file: &str| {
            format!("<tr class=\"x\">\n<td><a href=\"/x\">{image}</a>\n</td>\n<td>{name}</td><td><code> {file}</code></td></tr>")
        };
        let image = r#"<img alt="a" src="/w/150.png" width="150" srcset="/w/225.png 1.5x, /w/300.png?a=1&amp;b=2 2x" />"#;
        let text = [
            "<tr><th>Picture</th></tr>".into(),
            row(image, "<i><a href=\"/x\">Well &amp;  <b>Co.</b></a></i>&#39;s", "CP_well"),
            row(r#"<img src="/w/a.png">"#, "cp_plain", "cp_plain"),
            row(r#"<img src="https://elsewhere.example/a.png">"#, "Elsewhere", "cp_elsewhere"),
            row("", "No picture", "cp_none"),
            row(image, "Two", "cp_two</code><code>cp_three"),
        ]
        .join("\n");
        let own = read(&text, "https://wiki.example/wiki/List");
        assert_eq!(own.titles, BTreeMap::from([("cp_well".into(), "Well & Co.'s".into())]));
        let pictures = [("cp_plain", "https://wiki.example/w/a.png"), ("cp_well", "https://wiki.example/w/300.png?a=1&b=2")];
        assert_eq!(own.pictures, pictures.map(|(file, own)| (file.into(), own.into())).into());
    }
}
