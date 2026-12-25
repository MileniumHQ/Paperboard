//! What SteamCMD says, and what Steam writes down.
use anyhow::{Result, bail, ensure};
use serde_json::{Map, Value};

use super::Installed;
use crate::{
    games::share,
    words::{Newest, Setup, Step},
};

/// What `StateFlags` has when all of an app is there, and when there's something newer that nobody began to get.
const WHOLE: u32 = 4;
const OLD: u32 = 2;

enum Word {
    Text(String),
    Open,
    Close,
}

/// Those of Valve's own way to write things down: text in quotes, and braces.
fn words(text: &str) -> impl Iterator<Item = Word> {
    let mut left = text.chars();
    std::iter::from_fn(move || {
        match left.find(|own| ['"', '{', '}'].contains(own))? {
            '{' => return Some(Word::Open),
            '}' => return Some(Word::Close),
            _ => {}
        }
        let mut own = String::new();
        loop {
            match left.next()? {
                '"' => return Some(Word::Text(own)),
                '\\' => own.push(left.next()?),
                other => own.push(other),
            }
        }
    })
}

/// What's in the braces that were just opened. `None` when that's cut short.
fn block(words: &mut impl Iterator<Item = Word>) -> Option<Map<String, Value>> {
    let mut all = Map::new();
    loop {
        let name = match words.next()? {
            Word::Text(name) => name,
            Word::Close => return Some(all),
            Word::Open => return None,
        };
        let value = match words.next()? {
            Word::Text(text) => text.into(),
            Word::Open => block(words)?.into(),
            Word::Close => return None,
        };
        all.insert(name, value);
    }
}

/// What's under the first name in it.
fn first(text: &str) -> Option<Map<String, Value>> {
    let mut words = words(text);
    matches!((words.next()?, words.next()?), (Word::Text(_), Word::Open)).then(|| block(&mut words))?
}

pub fn manifest(text: &str) -> Option<Installed> {
    let own = first(text)?;
    let flags: u32 = own.get("StateFlags")?.as_str()?.parse().ok()?;
    let build = own.get("buildid")?.as_str()?;
    // It keeps the old one when a newer build has nothing new for this system, and only aims at that
    let aims_at = own.get("TargetBuildID").and_then(Value::as_str).filter(|own| flags == WHOLE && *own != "0");
    Some(Installed { build: aims_at.unwrap_or(build).into(), whole: flags & WHOLE != 0 && flags & !(WHOLE | OLD) == 0 })
}

/// The newest build of an app's branch, and how large what a computer with this system gets of it is.
pub fn newest(lines: &[String], app: u32, branch: &str, system: &str) -> Option<Newest> {
    let start = lines.iter().position(|line| *line == format!("\"{app}\""))?;
    let own = first(&lines[start..].join("\n"))?;
    let depots = own.get("depots")?.as_object()?;
    let build = depots.get("branches")?.get(branch)?.get("buildid")?.as_str()?.to_string();
    let here = |depot: &&Value| {
        let has = |part: &str| depot["config"][part].as_str().unwrap_or_default();
        let system = if system == "macos" { "macos" } else { system };
        (has("oslist").is_empty() || has("oslist").split(',').any(|own| own == system)) && has("language").is_empty() && has("lowviolence").is_empty()
    };
    let size = depots.values().filter(here).filter_map(|depot| depot["manifests"][branch]["size"].as_str()?.parse::<u64>().ok()).sum();
    Some(Newest { build, size })
}

/// How far an app is, from a line such as `Update state (0x61) downloading, progress: 12.34 (119 / 970)`.
pub fn going(line: &str) -> Option<Setup> {
    let (what, far) = line.strip_prefix("Update state (")?.split_once(") ")?.1.split_once(", progress: ")?;
    let (done, of) = far.split_once(" (")?.1.strip_suffix(')')?.split_once(" / ")?;
    let (done, of) = (done.parse().ok()?, Some(of.parse().ok()?).filter(|of: &u64| *of > 0));
    let step = match what {
        "downloading" | "staging" | "committing" => Step::Software,
        "verifying update" => Step::Checking,
        // What's there already is seen to, or room is made
        _ => return Some(Setup::Going { step: Step::Looking, share: None, of: None }),
    };
    Some(Setup::Going { step, share: share(done, of), of })
}

/// Whether it got an app, or why not. What it ends with says nothing of that.
pub fn went(line: &str, app: u32) -> Option<Result<(), String>> {
    if let Some(rest) = line.strip_prefix(&format!("Success! App '{app}' ")) {
        return (rest.starts_with("fully installed") || rest.starts_with("already up to date")).then_some(Ok(()));
    }
    let failed = line.strip_prefix(&format!("ERROR! Failed to install app '{app}' ("));
    let why = failed.and_then(|rest| rest.split_once(')')).map(|(why, _)| why.to_string());
    why.or_else(|| line.strip_prefix(&format!("Error! App '{app}' ")).map(String::from)).map(Err)
}

/// Which item of a Workshop it has, or why it doesn't.
#[cfg_attr(not(test), expect(dead_code, reason = "only `Steam::download` asks"))]
pub fn item(line: &str) -> Option<(String, Result<(), String>)> {
    if let Some((item, _)) = line.strip_prefix("Success. Downloaded item ").and_then(|rest| rest.split_once(' ')) {
        return Some((item.into(), Ok(())));
    }
    let (item, why) = line.strip_prefix("ERROR! Download item ")?.split_once(" failed (")?;
    Some((item.into(), Err(why.split(')').next().unwrap_or_default().into())))
}

/// Where the picture of an account is, from the page about it. `None` when there's nobody.
pub fn picture(page: &str, account: u64) -> Result<Option<String>> {
    let own = |name: &str| {
        let own = page.split_once(&format!("<{name}>"))?.1.split_once(&format!("</{name}>"))?.0.trim();
        Some(own.strip_prefix("<![CDATA[").and_then(|own| own.strip_suffix("]]>")).unwrap_or(own).trim())
    };
    // For a number that nobody has, it's a page for people instead
    let said = own("error").or_else(|| page.split_once("class=\"error_ctn\"")?.1.split_once("<h3>")?.1.split_once("</h3>").map(|own| own.0.trim()));
    if let Some(said) = said {
        let low = said.to_lowercase();
        if low.contains("profile could not be found") || low.contains("failed loading profile data") {
            return Ok(None);
        }
        bail!("Steam: {}", said.chars().take(200).collect::<String>());
    }
    ensure!(own("steamID64") == Some(&account.to_string()), "Steam said nothing of {account}");
    match own("avatarFull") {
        Some(own) => Ok(Some(own.into())),
        None => bail!("Steam names no picture of {account}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_steam_writes_down_says_which_build_there_is_and_whether_that_is_all() {
        let own =
            |flags: &str| manifest(&format!("\"AppState\"\n{{\n\t\"appid\"\t\t\"896660\"\n\t\"StateFlags\"\t\t\"{flags}\"\n\t\"buildid\"\t\t\"27\"\n}}\n"));
        assert_eq!(["4", "6", "1030", "1026"].map(|flags| own(flags).unwrap().whole), [true, true, false, false]);
        assert_eq!(own("4").unwrap().build, "27");
        let aims = |flags: &str| manifest(&format!("\"AppState\" {{ \"StateFlags\" \"{flags}\" \"buildid\" \"27\" \"TargetBuildID\" \"28\" }}")).unwrap().build;
        assert_eq!([aims("4"), aims("6")], ["28", "27"]);
        assert_eq!(manifest("\"AppState\"\n{\n\t\"StateFlags\"\t\t\"4\"\n"), None);
    }

    #[test]
    fn the_newest_build_and_its_size_are_those_of_this_system() {
        let text = r#"AppID : 5, change number : 1/0, last change : Thu
"5"
{
	"common"
	{
		"name"		"A \"game\" {server}"
	}
	"depots"
	{
		"6"
		{
			"config" { "oslist" "windows" }
			"manifests" { "public" { "gid" "1" "size" "100" "download" "50" } }
		}
		"7"
		{
			"config" { "oslist" "linux" }
			"manifests" { "public" { "gid" "2" "size" "30" } "test" { "size" "9" } }
		}
		"8" { "manifests" { "public" { "size" "4" } } }
		"9" { "config" { "language" "french" } "manifests" { "public" { "size" "1000" } } }
		"branches" { "public" { "buildid" "27" } "test" { "buildid" "28" } }
	}
}"#;
        let lines: Vec<String> = text.lines().map(|line| line.trim_end().into()).collect();
        assert_eq!(newest(&lines, 5, "public", "linux"), Some(Newest { build: "27".into(), size: 34 }));
        assert_eq!(newest(&lines, 5, "test", "linux").unwrap().build, "28");
        assert_eq!(newest(&lines[..20], 5, "public", "linux"), None);
        assert_eq!(newest(&lines, 5, "gone", "linux"), None);
    }

    #[test]
    fn what_steamcmd_says_is_understood() {
        let far = |step, share, of| Some(Setup::Going { step, share, of });
        assert_eq!(going("Update state (0x61) downloading, progress: 12.27 (119 / 970)"), far(Step::Software, Some(12), Some(970)));
        assert_eq!(going("Update state (0x81) verifying update, progress: 50.00 (5 / 10)"), far(Step::Checking, Some(50), Some(10)));
        assert_eq!(going("Update state (0x0) unknown, progress: 0.00 (0 / 0)"), far(Step::Looking, None, None));
        assert_eq!(going("Success! App '5' fully installed."), None);
        assert_eq!(went("Success! App '5' fully installed.", 5), Some(Ok(())));
        assert_eq!(went("Success! App '55' fully installed.", 5), None);
        assert_eq!(went("ERROR! Failed to install app '5' (No subscription)", 5), Some(Err("No subscription".into())));
        assert_eq!(went("Error! App '5' state is 0x602 after update job.", 5), Some(Err("state is 0x602 after update job.".into())));
        assert_eq!(item("Success. Downloaded item 12 to \"/w/12\" (5 bytes)"), Some(("12".into(), Ok(()))));
        assert_eq!(item("ERROR! Download item 12 failed (File Not Found)."), Some(("12".into(), Err("File Not Found".into()))));
    }

    #[test]
    fn a_page_about_someone_says_where_their_picture_is_or_that_there_is_nobody() {
        let page = "<profile><steamID64>7</steamID64><avatarFull><![CDATA[https://a/b.jpg]]></avatarFull></profile>";
        assert_eq!(picture(page, 7).unwrap().as_deref(), Some("https://a/b.jpg"));
        assert!(picture(page, 8).is_err());
        assert_eq!(picture("<response><error><![CDATA[The specified profile could not be found.]]></error></response>", 7).unwrap(), None);
        assert!(picture("<response><error>Too much</error></response>", 7).is_err());
    }
}
