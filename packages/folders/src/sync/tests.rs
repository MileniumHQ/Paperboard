//! Three computers that change the same folder in any order, lose each other, stop midway and forget what they knew.
//! At the end all have the same, and nothing is gone that nobody deleted or wrote over.
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, UNIX_EPOCH},
};

use super::{Entries, Synced};
use crate::{MARK, TRASH, is_hidden, join};

const COMPUTERS: usize = 3;
const PLACES: [&str; 9] = ["a.txt", "b.txt", "c", "d", "d/a.txt", "d/e", "d/e/b.txt", "f", "f/a.txt"];

/// The same numbers for the same seed.
struct Dice(u64);

impl Dice {
    fn below(&mut self, most: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 20) as usize % most
    }

    fn is_one_in(&mut self, many: usize) -> bool {
        self.below(many) == 0
    }
}

/// By path: what it holds, `None` for a folder, and whether it runs.
type Tree = BTreeMap<String, (Option<String>, bool)>;

fn tree(root: &Path) -> Tree {
    fn walk(full: &Path, path: &str, all: &mut Tree) {
        for entry in fs::read_dir(full).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name().into_string().unwrap();
            if is_hidden(&name) {
                continue;
            }
            let path = join(path, &name);
            if entry.path().is_dir() {
                walk(&entry.path(), &path, all);
                all.insert(path, (None, false));
            } else {
                all.insert(path, (Some(fs::read_to_string(entry.path()).unwrap()), runs(&entry.path())));
            }
        }
    }
    let mut all = Tree::new();
    walk(root, "", &mut all);
    all
}

#[cfg(unix)]
fn runs(path: &Path) -> bool {
    std::os::unix::fs::PermissionsExt::mode(&fs::metadata(path).unwrap().permissions()) & 0o100 != 0
}

#[cfg(windows)]
fn runs(_: &Path) -> bool {
    false
}

/// What's in a file, or in those of a folder.
fn held(path: &Path) -> Vec<String> {
    if path.is_dir() { tree(path).into_values().filter_map(|(text, _)| text).collect() } else { fs::read_to_string(path).into_iter().collect() }
}

/// What people do.
struct World {
    dice: Dice,
    clock: u64,
    written: usize,
    /// What someone deleted or wrote over.
    given_up: BTreeSet<String>,
    /// What someone moved. To an older list, a file that was moved there and back looks like it was never touched.
    moved: BTreeSet<String>,
    log: Vec<String>,
}

impl World {
    fn give_up(&mut self, path: &Path) {
        self.given_up.extend(held(path));
    }

    fn act(&mut self, computer: usize, root: &Path) {
        let all: Vec<String> = tree(root).into_keys().collect();
        let any = PLACES[self.dice.below(PLACES.len())].to_string();
        let one = if all.is_empty() || self.dice.is_one_in(3) { any.clone() } else { all[self.dice.below(all.len())].clone() };
        let (from, to) = (root.join(&one), root.join(&any));
        let what = self.dice.below(10);
        match what {
            0..=4 if !from.is_dir() && from.parent().unwrap().is_dir() => {
                self.give_up(&from);
                self.written += 1;
                // Some programs write into the file, and others put a new one in its place
                if self.dice.is_one_in(2) || from.metadata().is_ok_and(|about| about.permissions().readonly()) {
                    drop(fs::remove_file(&from));
                }
                fs::write(&from, format!("what was written {}", self.written)).unwrap();
                self.clock += 1;
                let back = if self.dice.is_one_in(4) { 1000 } else { 0 };
                let time = UNIX_EPOCH + Duration::new(1_700_000_000 + self.clock - back, self.clock as u32 * 1_000_000);
                File::options().write(true).open(&from).unwrap().set_modified(time).unwrap();
                self.log.push(format!("{computer} writes {} to {one}", self.written));
            }
            5 | 6 if from.exists() && !to.starts_with(&from) && !from.starts_with(&to) && to.parent().unwrap().is_dir() && !to.is_dir() => {
                if from.is_dir() && to.exists() {
                    return;
                }
                self.give_up(&to);
                self.moved.extend(held(&from));
                fs::rename(&from, &to).unwrap();
                self.log.push(format!("{computer} moves {one} to {any}"));
            }
            7 if from.exists() => {
                self.give_up(&from);
                if from.is_dir() { fs::remove_dir_all(&from) } else { fs::remove_file(&from) }.unwrap();
                self.log.push(format!("{computer} deletes {one}"));
            }
            8 if !to.exists() && to.parent().unwrap().is_dir() => {
                fs::create_dir(&to).unwrap();
                self.log.push(format!("{computer} makes {any}"));
            }
            #[cfg(unix)]
            9 if from.is_file() => {
                let mode = [0o644, 0o755, 0o444][self.dice.below(3)];
                fs::set_permissions(&from, std::os::unix::fs::PermissionsExt::from_mode(mode)).unwrap();
                self.log.push(format!("{computer} sets {one} to {mode:o}"));
            }
            _ => {}
        }
    }
}

struct Computer {
    root: PathBuf,
    list: PathBuf,
    home: PathBuf,
    name: String,
    /// The list as it was some time ago.
    older: Option<Vec<u8>>,
    synced: Arc<Synced>,
}

impl Computer {
    fn new(dir: &Path, number: usize) -> Self {
        let (root, home, name) = (dir.join(format!("{number}")), dir.join(format!("home{number}")), format!("Computer {number}"));
        fs::create_dir(&root).unwrap();
        fs::create_dir(&home).unwrap();
        let list = home.join("list");
        let synced = Arc::new(Synced::open("one", &root, &home, &list, &name, true).unwrap());
        Self { root, list, home, name, older: None, synced }
    }

    fn begin_anew(&mut self) {
        self.synced = Arc::new(Synced::open("one", &self.root, &self.home, &self.list, &self.name, false).unwrap());
    }

    fn entries(&self) -> Entries {
        self.synced.index().all().iter().map(|(path, own)| (path.clone(), own.entry.clone())).collect()
    }
}

/// Returns how much was done. `is_calm` when nobody does anything meanwhile.
async fn pull(world: &Arc<Mutex<World>>, all: &[Computer], own: usize, other: usize, is_calm: bool) -> usize {
    let (root, from) = (&all[own].root, &all[other].root);
    let get = |path: String, to: PathBuf| {
        let mut world = world.lock().unwrap();
        if !is_calm && world.dice.is_one_in(4) {
            world.act(own, root);
        }
        let (fails, from) = (!is_calm && world.dice.is_one_in(6), from.join(path));
        async move {
            if fails {
                fs::write(&to, "what was wr").unwrap();
                return Err("it was cut off".to_string());
            }
            // It can be gone, or a folder now
            fs::read(from).and_then(|all| fs::write(to, all)).map_err(|error| error.to_string())
        }
    };
    let went = all[own].synced.pull(&all[other].entries(), get, Instant::now() + Duration::from_secs(60)).await.unwrap();
    world.lock().unwrap().log.push(format!("{own} gets from {other}: {went:?}"));
    went.done + usize::from(went.again) + went.troubles.len()
}

async fn live(seed: u64) {
    let is_rolled_back = seed % 2 == 1;
    let dir = tempfile::tempdir().unwrap();
    let mut all: Vec<_> = (0..COMPUTERS).map(|number| Computer::new(dir.path(), number)).collect();
    let world = World {
        dice: Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1),
        clock: 0,
        written: 0,
        given_up: BTreeSet::new(),
        moved: BTreeSet::new(),
        log: Vec::new(),
    };
    let world = Arc::new(Mutex::new(world));
    for _ in 0..120 {
        let (what, own, other) = {
            let mut world = world.lock().unwrap();
            let own = world.dice.below(COMPUTERS);
            (world.dice.below(24), own, (own + 1 + world.dice.below(COMPUTERS - 1)) % COMPUTERS)
        };
        let root = all[own].root.clone();
        match what {
            0..=10 => world.lock().unwrap().act(own, &root),
            11..=15 => {
                let went = all[own].synced.scan(Duration::ZERO).unwrap();
                world.lock().unwrap().log.push(format!("{own} looks: {went:?}"));
            }
            16..=20 => drop(pull(&world, &all, own, other, false).await),
            21 => all[own].older = Some(fs::read(&all[own].list).unwrap()),
            22 => {
                // In half of the lives it's lost, and in the others it's an older one that a backup or a power cut left
                let older = all[own].older.clone().filter(|_| is_rolled_back).unwrap_or_default();
                let cut = world.lock().unwrap().dice.below(40).min(older.len());
                fs::write(&all[own].list, &older[..older.len() - cut]).unwrap();
                all[own].begin_anew();
                world.lock().unwrap().log.push(format!("{own} knows what it did before"));
            }
            _ => all[own].begin_anew(),
        }
    }
    let mut rounds = 0;
    loop {
        let mut done = 0;
        for own in 0..COMPUTERS {
            for other in (0..COMPUTERS).filter(|other| *other != own) {
                let went = all[own].synced.scan(Duration::ZERO).unwrap();
                done += went.done + usize::from(went.again) + went.troubles.len();
                done += pull(&world, &all, own, other, true).await;
            }
        }
        if done == 0 {
            break;
        }
        rounds += 1;
        assert!(rounds < 30, "seed {seed} never ends:\n{}", world.lock().unwrap().log.join("\n"));
    }
    let (world, first) = (world.lock().unwrap(), tree(&all[0].root));
    let log = || world.log.join("\n");
    for own in &all[1..] {
        assert_eq!(first, tree(&own.root), "seed {seed}:\n{}", log());
        let hidden = fs::read_dir(&own.root).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).filter(|name| is_hidden(name));
        assert!(hidden.into_iter().all(|name| name == MARK || name == TRASH), "seed {seed} left something behind");
        assert_eq!(own.synced.apart(&all[0].entries()), (0, 0), "seed {seed}:\n{}", log());
    }
    let there: BTreeSet<_> = first.values().filter_map(|(text, _)| text.clone()).collect();
    for number in 1..=world.written {
        let text = format!("what was written {number}");
        let is_wanted = !world.given_up.contains(&text) && !(is_rolled_back && world.moved.contains(&text));
        assert!(there.contains(&text) || !is_wanted, "seed {seed} lost {number}:\n{}", log());
    }
}

/// `SYNC_SEEDS=1000+5000` has it try 5000 others, from the 1000th on.
#[test]
fn computers_come_to_the_same_and_lose_nothing() {
    let (first, many) =
        std::env::var("SYNC_SEEDS").ok().and_then(|own| own.split_once('+').map(|(a, b)| (a.parse().unwrap(), b.parse().unwrap()))).unwrap_or((0, 60));
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    for seed in first..first + many {
        runtime.block_on(live(seed));
    }
}
