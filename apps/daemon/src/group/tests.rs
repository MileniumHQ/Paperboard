//! The group's rules between computers of this version, and between this one and v0.5's own code
//! (`tests/v05.ts`, which needs `bun` and the repository's packages).
use std::{
    io::{BufRead, BufReader, Lines as Reading, Write},
    net::IpAddr,
    path::PathBuf,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
};

use serde_json::{Value, json};

use super::{
    admission::{COMPUTER, Handed},
    door::Cert,
    group::{Group, Here, Place},
    list::Line,
    pairing::{Code, Paired, Typed},
    shared::{Shared, Values},
};

const HOME_ADDRESS: &str = "192.168.1.4";

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        let folder = std::env::temp_dir().join(format!("paperboard-group-{}", super::random().unwrap()));
        std::fs::create_dir_all(&folder).unwrap();
        Self(folder)
    }

    fn open(&self, name: &str) -> Group {
        let here = Here { name: name.into(), icon: "dns".into(), hosts: vec![HOME_ADDRESS.into()] };
        let mut group = Group::load(&self.0, here.clone()).unwrap();
        group.announce(here, 45464).unwrap();
        group
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        // quiet: it's only a test's leftovers
        std::fs::remove_dir_all(&self.0).ok();
    }
}

fn new(name: &str) -> (Folder, Group) {
    let folder = Folder::new();
    let group = folder.open(name);
    (folder, group)
}

fn sent(lines: impl serde::Serialize) -> Handed {
    Handed::read(serde_json::to_value(lines).unwrap())
}

fn cert(group: &Group) -> Cert {
    group.identity().cert.clone()
}

fn everything(group: &Group) -> Vec<Line> {
    group.lines().values().cloned().collect()
}

fn names(group: &Group) -> Vec<String> {
    let mut names: Vec<String> = group.others().into_iter().map(|other| other.name).collect();
    names.sort();
    names
}

fn at() -> Place {
    Place { host: HOME_ADDRESS.into(), address: None, port: 45464 }
}

/// Goes through with a code, and has what both sides end with.
fn proven() -> (Paired, Paired) {
    let mut shown = Some(Code::new("AA".into()).unwrap());
    let code = shown.as_mut().unwrap();
    let (typed, request) = Typed::new(&code.digits).unwrap();
    let (answer, _, guess) = code.answer(&request, [10, 0, 0, 1].into()).unwrap();
    let (finish, theirs) = typed.finish(&answer, "AA").unwrap();
    (Code::check(&mut shown, guess, &finish).unwrap(), theirs)
}

/// `from` types the code that shows on `to`.
fn pair(from: &mut Group, to: &mut Group) {
    let (shows, types) = proven();
    let answer = to.join(&cert(from), sent(from.invite().unwrap()), None, &shows).unwrap();
    from.joined(&cert(to), sent(&answer.lines), answer.fresh, at(), &types).unwrap();
}

/// `from` calls `to`. False when that one doesn't know it.
fn sync(from: &mut Group, to: &mut Group) -> bool {
    from.vouch().unwrap();
    let token = from.token_for(&cert(to));
    let answer = if let Some(who) = to.who(&token) {
        to.vouch().unwrap();
        to.hear(&who, sent(everything(from))).unwrap();
        everything(to)
    } else if let Some(removed) = to.removed(&token) {
        vec![removed]
    } else {
        return false;
    };
    from.hear(&cert(to).print, sent(answer)).unwrap();
    true
}

#[test]
fn a_computer_added_to_one_is_added_to_all() {
    let ((_a, mut a), (_b, mut b), (_c, mut c)) = (new("a"), new("b"), new("c"));
    pair(&mut b, &mut a);
    pair(&mut c, &mut a);
    assert_eq!((names(&a), names(&b), names(&c)), (vec!["b".into(), "c".into()], vec!["a".to_string()], vec!["a".into(), "b".into()]));
    assert!(sync(&mut a, &mut b));
    assert_eq!(names(&b), ["a", "c"]);
    assert!(sync(&mut b, &mut c));
}

#[test]
fn a_removed_computer_stays_out_whatever_it_says() {
    let ((_a, mut a), (_b, mut b), (_c, mut c)) = (new("a"), new("b"), new("c"));
    pair(&mut b, &mut a);
    pair(&mut c, &mut a);
    sync(&mut a, &mut b);
    sync(&mut a, &mut c);
    let gone = cert(&c).print;
    a.remove(&gone).unwrap();
    assert!(a.who(&c.token_for(&cert(&a))).is_none());
    assert_eq!(a.untold().len(), 1);

    // b hasn't heard. c raises its own line past any removal and vouches for itself as it can
    let key = format!("{COMPUTER}{gone}");
    let mut raised = c.lines()[&key].clone();
    raised.life += 5;
    raised.count += 100;
    let vouch =
        Line { key: format!("vouch/{gone}/{gone}"), value: json!({ "sig": c.identity().vouch(&gone, raised.life) }), by: gone.clone(), ..raised.clone() };
    b.hear(&gone, sent([&raised, &vouch])).unwrap();
    assert_eq!(b.lines()[&key].life, 1);
    // Nor does b's word of the life that ended bring it back
    sync(&mut b, &mut a);
    assert_eq!((names(&a), names(&b)), (vec!["b".into()], vec!["a".into()]));
    assert!(a.lines()[&key].gone);

    // It hears so by its own line, and the others are over for it
    assert!(sync(&mut c, &mut a));
    assert!(names(&c).is_empty());

    // Its owner may still pair it again, which reaches the others by a's word
    pair(&mut c, &mut a);
    assert_eq!(names(&c), ["a", "b"]);
    sync(&mut a, &mut b);
    assert_eq!(names(&b), ["a", "c"]);
}

#[test]
fn only_a_listed_computers_word_lets_one_in() {
    let ((_a, mut a), (_b, mut b), (_c, c), (_d, mut d)) = (new("a"), new("b"), new("c"), new("d"));
    pair(&mut b, &mut a);
    let mut stranger = d.invite().unwrap();
    let (print, by) = (cert(&d).print, cert(&b).print);
    let word = |signature: String, by: &str| Line {
        key: format!("vouch/{print}/{by}"),
        value: json!({ "sig": signature }),
        by: by.into(),
        count: 9,
        life: 1,
        gone: false,
    };
    let own = b.lines()[&format!("{COMPUTER}{by}")].clone();
    b.vouch().unwrap();
    let vouches = b.lines().values().find(|line| line.key.starts_with("vouch/")).unwrap().clone();
    // Signed by one that isn't listed, by the wrong one, and for another life
    for word in [word(c.identity().vouch(&print, 1), &cert(&c).print), word(c.identity().vouch(&print, 1), &by), word(b.identity().vouch(&print, 2), &by)] {
        a.hear(&by, sent(stranger.iter().chain([&own, &vouches, &word]).collect::<Vec<_>>())).unwrap();
        assert_eq!(names(&a), ["b"]);
    }
    stranger.extend([own, vouches, word(b.identity().vouch(&print, 1), &by)]);
    a.hear(&by, sent(stranger)).unwrap();
    assert_eq!(names(&a), ["b", "d"]);
}

#[test]
fn the_list_is_the_same_after_a_restart() {
    let ((folder, mut a), (_b, mut b)) = (new("a"), new("b"));
    pair(&mut b, &mut a);
    a.rename(None, "Attic").unwrap();
    a.rename(Some(&cert(&b).print), "Basement").unwrap();
    let before = everything(&a);
    drop(a);
    let mut a = folder.open("another");
    assert_eq!((a.name().as_str(), names(&a), everything(&a)), ("Attic", vec!["Basement".into()], before));
    assert!(sync(&mut b, &mut a));
    assert_eq!(b.name(), "Basement");
}

#[test]
fn two_groups_become_one() {
    let ((_a, mut a), (_b, mut b), (_c, mut c), (_d, mut d)) = (new("a"), new("b"), new("c"), new("d"));
    pair(&mut b, &mut a);
    pair(&mut d, &mut c);
    pair(&mut c, &mut b);
    for _ in 0..2 {
        sync(&mut b, &mut a);
        sync(&mut c, &mut d);
    }
    assert_eq!((names(&a).concat(), names(&d).concat()), ("bcd".into(), "abc".into()));
}

#[test]
fn a_code_is_guessed_few_times_and_used_once() {
    let mut shown = Some(Code::new("AA".into()).unwrap());
    let guess = |shown: &mut Option<Code>, digits: &str, from: IpAddr| {
        let (typed, request) = Typed::new(digits).unwrap();
        shown.as_mut().unwrap().answer(&request, from).map(|(answer, _, guess)| (typed, answer, guess))
    };
    let digits = shown.as_ref().unwrap().digits.clone();
    let (typed, answer, wrong) = guess(&mut shown, "000000", [10, 0, 0, 1].into()).unwrap();
    assert!(typed.finish(&answer, "AA").is_none());
    assert!(Code::check(&mut shown, wrong, "AAAA").is_err());
    assert!(guess(&mut shown, &digits, [10, 0, 0, 1].into()).is_err_and(|error| error.is::<paper::Trouble>()));
    // The same network, as IPv6 hands it out
    guess(&mut shown, "000000", "2001:db8::1".parse().unwrap()).unwrap();
    assert!(guess(&mut shown, "000000", "2001:db8::2".parse().unwrap()).is_err());
    // The right code, shown another certificate by someone in between
    let (typed, answer, _) = guess(&mut shown, &digits, [10, 0, 0, 2].into()).unwrap();
    assert!(typed.finish(&answer, "BB").is_none());
    let (typed, answer, first) = guess(&mut shown, &digits, [10, 0, 0, 3].into()).unwrap();
    let (again, other_answer, second) = guess(&mut shown, &digits, [10, 0, 0, 4].into()).unwrap();
    Code::check(&mut shown, first, &typed.finish(&answer, "AA").unwrap().0).unwrap();
    assert!(Code::check(&mut shown, second, &again.finish(&other_answer, "AA").unwrap().0).is_err());
}

#[test]
fn lines_that_make_no_sense_are_left_out() {
    let (_a, mut a) = new("a");
    let own = a.invite().unwrap().remove(0);
    let line = |key: &str, value: Value| json!({ "key": key, "value": value, "by": "x", "count": 1, "life": 1 });
    let mut other_name = own.clone();
    other_name.key = format!("{COMPUTER}{}", "0".repeat(64));
    let read = sent([
        serde_json::to_value(&own).unwrap(),
        serde_json::to_value(other_name).unwrap(),
        line("panel/..", json!({ "version": "1.0.0" })),
        line("panel/drive", json!({ "version": "1.0.0" })),
        line("later/kind", json!([1, 2])),
        line("home/window", json!("text")),
        json!({ "key": "panel/blocks" }),
    ]);
    assert_eq!(read.iter().map(|line| line.key.as_str()).collect::<Vec<_>>(), [own.key.as_str(), "panel/drive", "later/kind"]);
}

/// A computer that runs v0.5.
struct Old {
    _folder: Folder,
    child: Child,
    ask: ChildStdin,
    said: Reading<BufReader<ChildStdout>>,
    cert: Cert,
}

impl Old {
    fn new() -> Self {
        let folder = Folder::new();
        Self::at(folder)
    }

    fn at(folder: Folder) -> Self {
        testkit::older::code();
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/v05.ts");
        let mut child = Command::new("bun").arg(script).arg(&folder.0).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().expect("these tests need bun");
        let said = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut own = Self { _folder: folder, ask: child.stdin.take().unwrap(), child, said, cert: cert(&new("nobody").1) };
        own.cert = Cert::read(own.tell("cert", json!({})).as_str().unwrap()).unwrap();
        own
    }

    fn tell(&mut self, what: &str, mut with: Value) -> Value {
        with["do"] = what.into();
        writeln!(self.ask, "{with}").unwrap();
        let said = self.said.by_ref().map(Result::unwrap).find_map(|line| line.strip_prefix("> ").map(str::to_owned)).expect("v0.5 ended");
        let mut said: Value = serde_json::from_str(&said).unwrap();
        assert!(said["error"].is_null(), "v0.5, asked to {what}: {}", said["error"]);
        said["ok"].take()
    }

    fn names(&mut self) -> Value {
        self.tell("names", json!({}))
    }
}

impl Drop for Old {
    fn drop(&mut self) {
        // quiet: it's over either way
        self.child.kill().ok();
        self.child.wait().ok();
    }
}

#[test]
fn v05_and_this_know_each_other_by_the_same_things() {
    let mut old = Old::new();
    let (_a, a) = new("a");
    let theirs = old.tell("tokens", json!({ "cert": cert(&a).pem }));
    let ours = a.identity().tokens_with(&old.cert);
    assert_eq!((&theirs["ours"], &theirs["theirs"]), (&ours.theirs.into(), &ours.ours.into()));

    // v0.5's own files, as an update to this version finds them
    old.tell("invite", json!({}));
    let updated = old._folder.open("updated");
    assert_eq!((updated.identity().cert.print.clone(), updated.lines().len()), (old.cert.print.clone(), 2));
}

#[test]
fn a_code_works_between_v05_and_this_both_ways() {
    let mut old = Old::new();
    let (typed, request) = Typed::new("123 456").unwrap();
    old.tell("show", json!({ "code": "123456" }));
    let answer = old.tell("answer", json!({ "request": request }));
    let (finish, _) = typed.finish(answer.as_str().unwrap(), &old.cert.fingerprint()).unwrap();
    assert_eq!(old.tell("proven", json!({ "finish": finish })), true);

    let mut shown = Some(Code::new("AA:BB".into()).unwrap());
    let request = old.tell("type", json!({ "code": shown.as_ref().unwrap().digits }));
    let (response, _, guess) = shown.as_mut().unwrap().answer(request.as_str().unwrap(), [10, 0, 0, 1].into()).unwrap();
    let finish = old.tell("finish", json!({ "response": response, "fingerprint": "AA:BB" }));
    Code::check(&mut shown, guess, finish.as_str().unwrap()).unwrap();
}

#[test]
fn v05_and_this_are_one_group() {
    let ((_a, mut a), (_b, mut b), mut old) = (new("a"), new("b"), Old::new());
    // v0.5 types this one's code
    let lines = old.tell("invite", json!({}));
    let (shows, types) = proven();
    let answer = a.join(&old.cert, Handed::read(lines), None, &shows).unwrap();
    old.tell("keep", json!({ "cert": cert(&a).pem, "answer": { "lines": answer.lines, "fresh": answer.fresh } }));
    old.tell("rename", json!({ "name": "old" }));
    assert_eq!(old.names(), json!(["a"]));
    assert_eq!(a.lines()["panel/terminal"].value["version"], "0.5.0");

    // Another joins here, and v0.5 hears of it by this one's vouch
    pair(&mut b, &mut a);
    a.vouch().unwrap();
    let token = a.token_for(&old.cert);
    let answer = old.tell("sync", json!({ "token": token, "lines": everything(&a) }));
    a.hear(&old.cert.print, Handed::read(answer["lines"].clone())).unwrap();
    assert_eq!((old.names(), names(&a)), (json!(["a", "b"]), vec!["b".into(), "old".into()]));
    sync(&mut b, &mut a);

    // It's removed there, and v0.5's word of that is good here
    old.tell("remove", json!({ "cert": cert(&b).pem }));
    let lines = old.tell("lines", json!({}));
    a.hear(&old.cert.print, Handed::read(lines)).unwrap();
    assert_eq!(names(&a), ["old"]);

    // v0.5 is removed here and hears so when it calls. It pairs again, this time as the one that shows the code
    a.remove(&old.cert.print).unwrap();
    let removed = a.untold().remove(0).1;
    old.tell("sync", json!({ "token": token, "lines": [removed] }));
    assert_eq!(old.names(), json!([]));
    let answer = old.tell("join", json!({ "cert": cert(&a).pem, "lines": a.invite().unwrap() }));
    a.joined(&old.cert, Handed::read(answer["lines"].clone()), answer["fresh"] == true, at(), &types).unwrap();
    assert_eq!((old.names(), names(&a)), (json!(["a"]), vec!["old".into()]));
}

const PANEL: &str = "dev.paperboard.terminal";

fn open_shared(folder: &Folder) -> Shared {
    Shared::new(folder.0.join("sync"))
}

fn exchange(from: &mut Shared, to: &mut Shared) {
    let list = from.list(PANEL).unwrap();
    to.take(PANEL, &list).unwrap();
    let answer = to.list(PANEL).unwrap();
    from.take(PANEL, &answer).unwrap();
}

#[test]
fn what_a_panel_shares_becomes_the_same_everywhere() {
    let (at_a, at_b) = (Folder::new(), Folder::new());
    let (mut a, mut b) = (open_shared(&at_a), open_shared(&at_b));
    assert!(a.set(PANEL, "tabs/order", json!(["x"])).unwrap());
    assert!(!a.set(PANEL, "tabs/order", json!(["x"])).unwrap());
    b.set(PANEL, "tabs/last", json!("y")).unwrap();
    exchange(&mut a, &mut b);
    assert_eq!((a.values(PANEL).unwrap().len(), a.fingerprints().unwrap()), (2, b.fingerprints().unwrap()));
    assert!(a.differing(&b.fingerprints().unwrap()).unwrap().is_empty());

    // What's taken out stays out, and an older copy of a file doesn't bring it back
    let file = at_a.0.join(format!("sync/{PANEL}.json"));
    let copy = std::fs::read(&file).unwrap();
    a.set(PANEL, "tabs/order", json!(["z"])).unwrap();
    a.set(PANEL, "tabs/order", json!(["x", "z"])).unwrap();
    a.set(PANEL, "tabs/last", Value::Null).unwrap();
    exchange(&mut a, &mut b);
    std::fs::write(&file, copy).unwrap();
    let mut a = open_shared(&at_a);
    a.set(PANEL, "tabs/new", json!(1)).unwrap();
    // The one that forgot something hears it first, and is heard next time
    exchange(&mut b, &mut a);
    exchange(&mut a, &mut b);
    let expected = json!({ "tabs/new": 1, "tabs/order": ["x", "z"] });
    assert_eq!((json!(a.values(PANEL).unwrap()), json!(b.values(PANEL).unwrap())), (expected.clone(), expected));

    // A list that makes no sense is refused whole, and so is a name that leads elsewhere
    let mut list = json!(a.list(PANEL).unwrap());
    list["seen"] = json!({});
    assert!(serde_json::from_value::<Values>(list).is_err());
    assert!(["../terminal", "..", "a/b", "", "A", ".a", "a."].iter().all(|id| a.values(id).is_err()));
    assert!(["order", "a/b/c"].iter().all(|key| a.set(PANEL, key, json!(1)).is_err()) && a.set(PANEL, "a/b", json!("x".repeat(20_000))).is_err());
}

#[test]
fn v05_and_this_share_the_same_values() {
    let (folder, mut old) = (Folder::new(), Old::new());
    let mut new = open_shared(&folder);
    // Any order of changes and calls ends the same. The numbers only have to be a mix
    for step in 1..60_u32 {
        let mix = step.wrapping_mul(2_654_435_761) >> 16;
        let (key, value) = (format!("tabs/{}", mix % 5), if mix % 3 == 0 { Value::Null } else { json!({ "é\u{7f}🦊": step }) });
        if mix % 2 == 0 {
            new.set(PANEL, &key, value).unwrap();
        } else {
            old.tell("share", json!({ "panel": PANEL, "key": key, "value": value }));
        }
        if mix % 7 == 0 {
            let answer = old.tell("exchange", json!({ "panel": PANEL, "list": new.list(PANEL).unwrap() }));
            new.take(PANEL, &serde_json::from_value(answer.clone()).unwrap()).unwrap();
            assert_eq!(json!(new.fingerprints().unwrap()), old.tell("fingerprints", json!({})));
            assert_eq!(new.values(PANEL).unwrap().len(), answer["lines"].as_array().unwrap().len());
        }
    }
}
