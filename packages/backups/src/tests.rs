use std::{fs::FileTimes, sync::Arc};

use serde_json::json;
use tempfile::TempDir;

use super::*;
use crate::format::Listed;

struct Trial {
    dir: TempDir,
    backups: Backups,
}

fn trial() -> Trial {
    let dir = tempfile::tempdir().unwrap();
    let backups = Backups::new(Box::new(Folder(dir.path().join("shelf"))), dir.path().join("work"));
    fs::create_dir(dir.path().join("own")).unwrap();
    Trial { dir, backups }
}

impl Trial {
    fn own(&self, path: &str) -> PathBuf {
        self.dir.path().join("own").join(path)
    }

    /// Changed long enough ago that its times can be believed, but for when its times were changed.
    fn write(&self, path: &str, content: impl AsRef<[u8]>) {
        let path = self.own(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, content).unwrap();
        let long_ago = now() - Duration::from_secs(1000);
        fs::File::options().write(true).open(path).unwrap().set_times(FileTimes::new().set_modified(long_ago)).unwrap();
    }

    fn wanted(&self) -> Wanted {
        Wanted {
            panel: "test.panel".into(),
            version: Some("1.0.0".into()),
            target: Some("w1".into()),
            name: Some("World".into()),
            label: None,
            root: self.own(""),
            elsewhere: false,
            paths: vec![String::new()],
            exclude: vec!["cache/big".into()],
            skip: vec!["session.lock".into()],
            whole: false,
            data: json!({ "port": 1 }),
            computer: Maker { id: "c-1".into(), name: "One".into() },
        }
    }

    fn make(&self) -> Record {
        let (record, left_out) = self.backups.make(&self.wanted(), &mut |_, _, _| Ok(())).unwrap();
        assert!(left_out.is_empty());
        record
    }

    fn files(&self) -> Vec<(String, u64)> {
        Folder(self.dir.path().join("shelf")).list("").unwrap()
    }
}

/// What comes back of a backup, as `path=content`, with a slash at the end of a folder.
fn back(backups: &Backups, record: &Record, only: Option<&[&str]>) -> Vec<String> {
    let into = tempfile::tempdir().unwrap();
    let only: Option<Vec<String>> = only.map(|only| only.iter().map(ToString::to_string).collect());
    backups.bring(record, only.as_deref(), into.path(), &mut |_, _, _| Ok(())).unwrap();
    let found = look(into.path(), &[String::new()], &[], &[]).unwrap();
    let content = |path: &str| String::from_utf8_lossy(&fs::read(into.path().join(path)).unwrap()).chars().take(10).collect::<String>();
    let files = found.files.iter().map(|file| format!("{}={}", file.path, content(&file.path)));
    files.chain(found.folders.iter().map(|folder| format!("{folder}/"))).collect()
}

#[test]
fn backups_from_older_versions_come_back() {
    let dir = tempfile::tempdir().unwrap();
    let backups = Backups::new(Box::new(Folder(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/v05"))), dir.path().into());
    let all = backups.all("").unwrap();
    assert!(all.damaged.is_empty());
    let [second, first, old] = &all.records[..] else { panic!("there are {}", all.records.len()) };
    assert_eq!((old.format, old.target.as_deref(), first.target.as_deref()), (2, None, Some("w1")));
    assert_eq!(second.needs, [first.id.as_str()]);
    assert_eq!(back(&backups, first, None), ["deep/x=x stays", "one=one", "deep/", "hollow/"]);
    assert_eq!(back(&backups, second, None), ["deep/x=x stays", "two=two", "deep/", "hollow/"]);
    assert_eq!(back(&backups, old, None), ["level/a=old", "level/"]);
    assert_eq!(back(&backups, old, Some(&["level/a"])), ["level/a=old", "level/"]);
    let list = backups.list(old, &mut |_, _, _| Ok(())).unwrap();
    assert_eq!((list.data, list.files[0].seen.path.as_str()), (json!({ "port": 25565 }), "level/a"));
}

#[test]
fn only_what_changed_is_packed_and_stays_for_as_long_as_it_is_needed() {
    let trial = trial();
    // More than one section, so that a file can come back alone
    let large = "L".repeat(5 << 20);
    for (path, content) in
        [("a/large", large.as_str()), ("a/small", "small"), ("edit", "before"), ("gone", "gone"), ("cache/big", "no"), ("session.lock", "no")]
    {
        trial.write(path, content);
    }
    let first = trial.make();
    assert_eq!((first.added, first.needs.len()), (first.size, 0));
    trial.write("edit", "after!");
    trial.write("a/new", "new");
    fs::remove_file(trial.own("gone")).unwrap();
    let second = trial.make();
    assert_eq!((second.added, &second.needs), (9, &vec![first.id.clone()]));

    let large = "a/large=LLLLLLLLLL";
    assert_eq!(back(&trial.backups, &first, None), [large, "a/small=small", "edit=before", "gone=gone", "a/", "cache/"]);
    assert_eq!(back(&trial.backups, &second, None), [large, "a/new=new", "a/small=small", "edit=after!", "a/", "cache/"]);
    assert_eq!(back(&trial.backups, &second, Some(&["a/small", "a/new"])), ["a/new=new", "a/small=small", "a/"]);

    // What's still needed of the first one stays
    trial.backups.remove(&Which::of(&first)).unwrap();
    assert_eq!(trial.backups.all("test.panel/").unwrap().records, std::slice::from_ref(&second));
    assert_eq!(back(&trial.backups, &second, Some(&["a"])), [large, "a/new=new", "a/small=small", "a/"]);
    trial.backups.remove(&Which::of(&second)).unwrap();
    assert_eq!(trial.files(), []);
}

#[test]
fn an_archive_that_is_hardly_used_is_not_leaned_on() {
    let trial = trial();
    trial.write("large", "L".repeat(1000));
    trial.write("small", "small");
    trial.make();
    fs::remove_file(trial.own("large")).unwrap();
    let second = trial.make();
    assert_eq!((second.added, second.needs.len()), (5, 0));
}

#[test]
fn one_that_fails_leaves_nothing_there() {
    let trial = trial();
    trial.write("a", "a");
    let first = trial.make();
    let before = trial.files();
    trial.write("b", "b");
    for step in [Step::Looking, Step::Packing, Step::Copied, Step::Saving] {
        let went = trial.backups.make(&trial.wanted(), &mut |own, _, _| if own == step { Err(problem("stopped")) } else { Ok(()) });
        assert_eq!(went.unwrap_err().key, "stopped");
        assert_eq!(trial.files(), before);
        assert_eq!(fs::read_dir(trial.dir.path().join("work")).unwrap().count(), 0);
    }
    // Another computer removes what this one leans on just before it's done
    let other = Backups::new(Box::new(Folder(trial.dir.path().join("shelf"))), trial.dir.path().join("other"));
    let mut removed = false;
    let went = trial.backups.make(&trial.wanted(), &mut |step, _, _| {
        if step == Step::Copied && !std::mem::replace(&mut removed, true) {
            other.remove(&Which::of(&first))?;
        }
        Ok(())
    });
    assert_eq!(went.unwrap_err().key, "meanwhile");
    assert_eq!(trial.files(), []);
}

#[test]
fn what_a_backup_that_is_being_made_leans_on_is_not_removed() {
    struct Slow(Folder, Arc<dyn Fn(&str) + Send + Sync>);
    impl Shelf for Slow {
        fn list(&self, start: &str) -> Result<Vec<(String, u64)>> {
            self.0.list(start)
        }
        fn put(&self, name: &str, from: &Slice, went: &mut News<'_>) -> Result<()> {
            self.0.put(name, from, went)?;
            self.1(name);
            Ok(())
        }
        fn get(&self, name: &str, into: &Path, most: u64, went: &mut News<'_>) -> Result<()> {
            self.0.get(name, into, most, went)
        }
        fn remove(&self, name: &str) -> Result<()> {
            self.0.remove(name)
        }
        fn free(&self) -> Result<Option<u64>> {
            self.0.free()
        }
    }
    let trial = trial();
    trial.write("a", "a");
    let first = trial.make();
    // The first one is removed while the list of the next is there and its record isn't
    let shelf = trial.dir.path().join("shelf");
    let (other, which) = (Backups::new(Box::new(Folder(shelf.clone())), trial.dir.path().join("other")), Which::of(&first));
    let slow = Slow(
        Folder(shelf),
        Arc::new(move |name: &str| {
            if name.ends_with(".pblist") {
                other.remove(&which).unwrap();
            }
        }),
    );
    let slow = Backups::new(Box::new(slow), trial.dir.path().join("work"));
    // That left what the next one needs. The next one can't know so, and ends
    assert_eq!(slow.make(&trial.wanted(), &mut |_, _, _| Ok(())).unwrap_err().key, "meanwhile");
    let archives = trial.files();
    assert_eq!(archives.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), [format!("test.panel/w1/{}.pbbackup", first.id)]);
}

#[test]
fn a_damaged_one_neither_hides_nor_harms_the_others() {
    let trial = trial();
    trial.write("a", "a");
    let first = trial.make();
    trial.write("b", "b");
    let second = trial.make();
    let at = |record: &Record, ending: &str| trial.dir.path().join("shelf").join(Which::of(record).file(ending));
    let fresh = || Backups::new(Box::new(Folder(trial.dir.path().join("shelf"))), trial.dir.path().join("work"));

    fs::write(at(&second, ".json"), "{").unwrap();
    let backups = fresh();
    let all = backups.all("").unwrap();
    assert_eq!((all.records, &all.damaged), (vec![first.clone()], &vec![Which::of(&second)]));
    // Nobody knows what the damaged one needs
    backups.remove(&Which::of(&first)).unwrap();
    assert!(at(&first, ".pbbackup").exists());
    let third = trial.make();
    assert_eq!(third.added, 2);
    backups.remove(&Which::of(&second)).unwrap();
    assert_eq!(back(&backups, &third, None), ["a=a", "b=b"]);

    let mut archive = fs::read(at(&third, ".pbbackup")).unwrap();
    archive[40] ^= 1;
    fs::write(at(&third, ".pbbackup"), archive).unwrap();
    let into = tempfile::tempdir().unwrap();
    assert_eq!(fresh().bring(&third, None, into.path(), &mut |_, _, _| Ok(())).unwrap_err().key, "damaged");
}

#[test]
fn a_file_that_is_written_to_meanwhile_is_whole_in_it() {
    let trial = trial();
    trial.write("a", "a".repeat(8 << 20));
    trial.write("b", "b");
    let own = trial.own("a");
    let mut cut = false;
    let made = trial.backups.make(&trial.wanted(), &mut |step, done, _| {
        if step == Step::Packing && done > 0 && !std::mem::replace(&mut cut, true) {
            fs::write(&own, "short")?;
        }
        Ok(())
    });
    let (record, left_out) = made.unwrap();
    assert!(cut && left_out.is_empty());
    assert_eq!(back(&trial.backups, &record, None), ["a=short", "b=b"]);
}

#[test]
fn nothing_that_leads_outside_is_read_from_a_list() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("list");
    let archive = Archive { id: "20261224-000000-abcdef".into(), bytes: 1, parts: vec![format::Part { size: 9, sha256: "0".repeat(64) }], sections: vec![0] };
    let listed = |path: &str| Listed {
        seen: Seen { path: path.into(), size: 1, modified: 1., changed: 1., mode: 0o644 },
        sha256: "0".repeat(64),
        archive: 0,
        section: 0,
    };
    for (path, folder, fits) in [("a/b", "a", true), ("../a", "a", false), ("a", "/etc", false), ("a//b", "a", false), ("a/..", "a", false)] {
        List::new(1., Value::Null, vec![archive.clone()], vec![folder.into()], vec![listed(path)]).write(&file).unwrap();
        assert_eq!(List::read(&file, None).is_ok(), fits, "{path} {folder}");
    }
    for name in ["p/t/20261224-000000-abcdef.json", "p/_panel/20261224-000000-abcdef.12.pbbackup"] {
        assert!(is_name(name));
    }
    for name in ["p/../20261224-000000-abcdef.json", "p/t/20261224-000000-abcdef.txt", "/t/20261224-000000-abcdef.json", "20261224-000000-abcdef.json"] {
        assert!(!is_name(name));
    }
}
