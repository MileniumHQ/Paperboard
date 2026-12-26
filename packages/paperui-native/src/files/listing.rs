//! What a file view shows: a folder, and those that are opened in place in it, each kept up by the
//! panel for as long as it is.
use std::{cmp::Reverse, collections::HashMap, rc::Rc};

use gpui::App;
use paper::{FileKind, FileRow, FileRows, FileSort, ViewMessage};

use super::{fetch::Fetches, kind::Order};

/// One in a view: which of its lists it's from, and its path there.
pub type Key = (usize, String);

/// What one of the lists says of one folder.
struct List {
    stream: u32,
    rows: HashMap<String, Rc<FileRow>>,
    /// The start of a line whose end hasn't come yet.
    rest: Vec<u8>,
    whole: bool,
    /// Said below the files. While it isn't `whole`, they're still looked for.
    note: String,
    why: Option<String>,
}

/// What puts files in order.
#[derive(Clone, Copy)]
pub enum By {
    Sort(FileSort),
    /// The last photo first. Those of one moment and size are together, and the tagged ones last of them.
    When,
}

pub struct Listed {
    pub key: Key,
    pub row: Rc<FileRow>,
    /// How many folders it's in, of those that are opened in place.
    pub depth: usize,
}

/// What a tree has a line for.
#[derive(Clone, PartialEq)]
pub enum Branch {
    File {
        row: Rc<FileRow>,
        depth: usize,
        is_open: bool,
    },
    Loading(usize),
    Empty(usize),
    Failed {
        folder: String,
        depth: usize,
        why: String,
    },
    /// Said below the files of a folder.
    Note(usize, String),
}

pub struct Listing {
    pub names: Vec<String>,
    /// The one that's shown.
    pub folder: String,
    /// By the list and folder. The one that's shown, and those that are opened in it.
    folders: HashMap<Key, List>,
    lang: String,
    fetches: Fetches,
    /// A folder in it that can't be read stays, with why.
    tells: bool,
}

impl Listing {
    pub fn new(names: Vec<String>, folder: String, lang: &str, fetches: Fetches, cx: &mut App) -> Self {
        let mut own = Self { names, folder, folders: HashMap::new(), lang: lang.into(), fetches, tells: false };
        own.fetch(cx);
        own
    }

    pub fn telling(self) -> Self {
        Self { tells: true, ..self }
    }

    /// Gets all that's open anew.
    pub fn again(&mut self, cx: &mut App) {
        for key in self.folders.keys().cloned().collect::<Vec<_>>() {
            self.let_go(&key, cx);
            self.open(key, cx);
        }
    }

    fn fetch(&mut self, cx: &mut App) {
        for list in 0..self.names.len() {
            self.open((list, self.folder.clone()), cx);
        }
    }

    pub fn try_again(&mut self, cx: &mut App) {
        self.close(cx);
        self.fetch(cx);
    }

    pub fn open(&mut self, key: Key, cx: &mut App) {
        let (stream, file) = (self.fetches.number(), format!("{}/{}", self.names[key.0], key.1));
        self.fetches.say(ViewMessage::Fetch { stream, file, from: 0, upto: None, lang: self.lang.clone() }, cx);
        self.folders.insert(key, List { stream, rows: HashMap::new(), rest: Vec::new(), whole: false, note: String::new(), why: None });
    }

    pub fn is_open(&self, key: &Key) -> bool {
        self.folders.contains_key(key) && !self.is_top(key)
    }

    fn is_top(&self, key: &Key) -> bool {
        key.1 == self.folder
    }

    /// Closes this one, and those in it.
    pub fn shut(&mut self, key: &Key, cx: &mut App) {
        let inside = format!("{}/", key.1);
        let gone: Vec<Key> = self.folders.keys().filter(|own| own.0 == key.0 && (own.1 == key.1 || own.1.starts_with(&inside))).cloned().collect();
        for key in gone {
            self.let_go(&key, cx);
        }
    }

    fn let_go(&mut self, key: &Key, cx: &mut App) {
        if let Some(List { stream, why: None, .. }) = self.folders.remove(key) {
            self.fetches.say(ViewMessage::Unwatch { stream }, cx);
        }
    }

    /// Lets go of all of it.
    pub fn close(&mut self, cx: &mut App) {
        for key in self.folders.keys().cloned().collect::<Vec<_>>() {
            self.let_go(&key, cx);
        }
    }

    fn of(&mut self, stream: u32) -> Option<&mut List> {
        self.folders.values_mut().find(|list| list.stream == stream)
    }

    /// One begins, at first or anew. False when it isn't one of these.
    pub fn begin(&mut self, stream: u32) -> bool {
        self.of(stream).map(|list| (list.rows.clear(), list.rest.clear(), list.whole = false)).is_some()
    }

    pub fn fail(&mut self, stream: u32, why: String) -> bool {
        let Some(key) = self.folders.iter().find(|(_, list)| list.stream == stream).map(|(key, _)| key.clone()) else { return false };
        if self.is_top(&key) || self.tells {
            if let Some(list) = self.of(stream) {
                list.why = Some(why);
            }
        } else {
            // One that was opened in place closes
            self.folders.remove(&key);
        }
        true
    }

    /// Bytes for one of them.
    pub fn read(&mut self, stream: u32, bytes: &[u8]) -> bool {
        let Some(list) = self.of(stream) else { return false };
        list.rest.extend(bytes);
        let end = list.rest.iter().rposition(|byte| *byte == b'\n').map_or(0, |end| end + 1);
        for line in list.rest.drain(..end).collect::<Vec<u8>>().split(|byte| *byte == b'\n').filter(|line| !line.is_empty()) {
            match serde_json::from_slice::<FileRows>(line) {
                Ok(news) => {
                    news.gone.iter().for_each(|path| drop(list.rows.remove(path)));
                    list.rows.extend(news.put.into_iter().map(|row| (row.path.clone(), Rc::new(row))));
                    list.whole |= news.whole;
                    list.note = news.note.unwrap_or_else(|| std::mem::take(&mut list.note));
                }
                Err(error) => list.why = Some(error.to_string()),
            }
        }
        true
    }

    fn top(&self) -> impl Iterator<Item = &List> {
        self.folders.iter().filter(|(key, _)| self.is_top(key)).map(|(_, list)| list)
    }

    /// It's known what's in the folder that's shown, or why not, or that it's still looked for.
    pub fn is_known(&self) -> bool {
        self.top().all(|list| list.whole || list.why.is_some() || !list.note.is_empty())
    }

    /// Nothing is still looked for.
    pub fn is_whole(&self) -> bool {
        self.top().all(|list| list.whole || list.why.is_some())
    }

    /// What the lists say of themselves, and why some of them aren't there, when others are.
    pub fn notes(&self) -> (Vec<String>, Vec<String>) {
        let mut top: Vec<_> = self.folders.iter().filter(|(key, _)| self.is_top(key)).collect();
        top.sort_by_key(|(key, _)| key.0);
        let (mut notes, mut failed) = (Vec::new(), Vec::new());
        for (_, list) in top {
            let (all, one) = if let Some(why) = &list.why { (&mut failed, why) } else { (&mut notes, &list.note) };
            if !one.is_empty() && !all.contains(one) {
                all.push(one.clone());
            }
        }
        (notes, failed)
    }

    /// Why nothing can be shown.
    pub fn why(&self) -> Option<&str> {
        let mut all = self.top().map(|list| list.why.as_deref());
        let first = all.next().flatten()?;
        all.all(|why| why.is_some()).then_some(first)
    }

    /// All that's shown, from the top down.
    pub fn listed(&self, by: By, tree: bool) -> Vec<Listed> {
        let mut all = Vec::new();
        let top = self.folders.iter().filter(|(key, _)| self.is_top(key));
        self.walk(top.flat_map(|(key, list)| list.rows.values().map(|row| (key.0, row))).collect(), 0, by, tree, &mut all);
        all
    }

    /// All of the first list as a tree, from the top down.
    pub fn tree(&self) -> Vec<Branch> {
        let mut all = Vec::new();
        self.branch(&self.folder, 0, &mut all);
        all
    }

    fn branch(&self, folder: &str, depth: usize, all: &mut Vec<Branch>) {
        let Some(list) = self.folders.get(&(0, folder.into())) else { return };
        if let Some(why) = &list.why {
            return all.push(Branch::Failed { folder: folder.into(), depth, why: why.clone() });
        }
        if !list.whole {
            return all.push(Branch::Loading(depth));
        }
        let mut rows: Vec<_> = list.rows.values().collect();
        rows.sort_by_cached_key(|row| Order::of(row, FileSort::default(), &self.lang));
        if rows.is_empty() {
            all.push(Branch::Empty(depth));
        }
        for row in rows {
            let is_open = row.kind == FileKind::Folder && self.folders.contains_key(&(0, row.path.clone()));
            all.push(Branch::File { row: row.clone(), depth, is_open });
            if is_open {
                self.branch(&row.path, depth + 1, all);
            }
        }
        if !list.note.is_empty() {
            all.push(Branch::Note(depth, list.note.clone()));
        }
    }

    fn walk(&self, mut rows: Vec<(usize, &Rc<FileRow>)>, depth: usize, by: By, tree: bool, all: &mut Vec<Listed>) {
        // Those that are otherwise the same keep their order
        rows.sort_by(|a, b| (a.0, &a.1.path).cmp(&(b.0, &b.1.path)));
        match by {
            By::Sort(sort) => rows.sort_by_cached_key(|(_, row)| Order::of(row, sort, &self.lang)),
            By::When => rows.sort_by_key(|(_, row)| (row.rank, Reverse(row.when), row.size, row.tags.len())),
        }
        for (list, row) in rows {
            let key = (list, row.path.clone());
            let inside = self.folders.get(&key).filter(|_| tree && row.kind == FileKind::Folder);
            all.push(Listed { key, row: row.clone(), depth });
            if let Some(inside) = inside {
                self.walk(inside.rows.values().map(|row| (list, row)).collect(), depth + 1, by, tree, all);
            }
        }
    }
}
