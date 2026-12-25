//! That every word the programs say is there in every language. One that's missing ends the program that wants to say it.
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

use serde_json::Value;

type Gaps = BTreeSet<String>;

/// The `{gaps}` of each string by its key, in which one that ends in digits, such as an hour of 24, is another way to write the same. Plural forms are one string.
fn strings(tree: &Value, key: String, all: &mut BTreeMap<String, Gaps>) {
    match tree {
        Value::Object(own) if !own.contains_key("other") => own.iter().for_each(|(name, own)| {
            strings(own, if key.is_empty() { name.clone() } else { format!("{key}.{name}") }, all);
        }),
        own => {
            let text = own.get("other").unwrap_or(own).as_str().unwrap_or_else(|| panic!("{key} is no text"));
            all.insert(
                key,
                text.split('{').skip(1).filter_map(|own| Some(own.split_once('}')?.0.trim_end_matches(|own: char| own.is_ascii_digit()).into())).collect(),
            );
        }
    }
}

fn read(file: &Path) -> BTreeMap<String, Gaps> {
    let text = fs::read_to_string(file).unwrap();
    let plain: String = text.lines().filter(|line| !line.trim_start().starts_with("//")).collect();
    let mut all = BTreeMap::new();
    strings(&serde_json::from_str(&plain).unwrap_or_else(|error| panic!("{}: {error}", file.display())), String::new(), &mut all);
    all
}

/// Every file of Rust in here.
fn sources(folder: &Path, all: &mut Vec<PathBuf>) {
    for own in fs::read_dir(folder).unwrap() {
        let path = own.unwrap().path();
        if path.is_dir() {
            sources(&path, all);
        } else if path.extension().is_some_and(|own| own == "rs") {
            all.push(path);
        }
    }
}

/// The text that's written right after this, wherever it's in the code.
fn after<'a>(code: &'a str, what: &'a str) -> impl Iterator<Item = &'a str> {
    code.split(what).skip(1).filter_map(|own| own.trim_start().strip_prefix('"')?.split('"').next())
}

#[test]
fn every_word_is_there_in_every_language() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).unwrap();
    let crates = ["apps", "packages", "panels"].into_iter().flat_map(|own| fs::read_dir(root.join(own)).unwrap()).map(|own| own.unwrap().path());
    // The ones in TypeScript have a check of their own
    let crates = crates.filter(|own| own.join("Cargo.toml").exists());
    let (mut seen, mut wrong) = (0, Vec::new());
    for own in crates.filter(|own| own.join("lang/en.jsonc").exists()) {
        seen += 1;
        let name = own.file_name().unwrap().to_string_lossy().into_owned();
        let english = read(&own.join("lang/en.jsonc"));
        for lang in ["es-419", "fr-CA"] {
            let there = read(&own.join(format!("lang/{lang}.jsonc")));
            let keys: BTreeSet<_> = english.keys().chain(there.keys()).collect();
            wrong.extend(keys.into_iter().filter(|key| english.get(*key) != there.get(*key)).map(|key| format!("{name} {lang}: {key}")));
        }
        let mut code = Vec::new();
        sources(&own.join("src"), &mut code);
        for file in code {
            let code = fs::read_to_string(&file).unwrap();
            let problems = after(&code, "Problem::new(&WORDS,").map(|key| format!("errors.{key}"));
            let missing = problems.filter(|key| !english.contains_key(key));
            wrong.extend(missing.map(|key| format!("{}: {key}", file.display())));
        }
    }
    assert!(seen > 10, "the crates are elsewhere now");
    assert!(wrong.is_empty(), "{wrong:#?}");
}
