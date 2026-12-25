//! The pages with files: those of a place, what a search finds, the last ones, those with a star, and the trash.
use folders::{named, short, split};
use paper::{
    everywhere::{key, place_of},
    lang::{progress, size},
    *,
};

use crate::{
    WORDS,
    found::{MOST, Search},
    guarding::guarded,
    window::{Act, Computer, Menu, Window, find, icon, list_of, quiet, row},
    words::{BACKED, Effect, FILE, GUARDED, Job, Kind, LIST, Place, RECENT, SEARCH, STARRED, TRASH},
};

/// How long a name may be in a menu, and in the bar of a search.
const IN_MENU: usize = 36;

fn middle(key: &str, child: impl Into<Node>) -> Node {
    PaperFlex { key: key.into(), grow: true, justify: Justify::Center, align: Align::Center, children: vec![child.into()], ..Default::default() }.into()
}

impl Window {
    /// Why there are no files of a computer.
    pub fn away(&self, computer: &Computer) -> Option<Vec<Node>> {
        let (title, description) = computer.why_not(&self.lang, "Drive")?;
        Some(vec![middle("away", PaperEmptyState { icon: "cloud_off".into(), title, description, ..Default::default() })])
    }

    pub fn warning(&self, words: &str, whys: Vec<String>) -> Option<Node> {
        let line = |children| Node::from(PaperText { preset: PaperTextPreset::Body, children, ..Default::default() });
        let children = whys.into_iter().map(line).collect::<Vec<_>>();
        let quote = PaperQuote { variant: Some(PaperRole::Warning), icon: "cloud_off".into(), title: self.say(words), children, ..Default::default() };
        let padding = PaperSpacing::Half;
        (!quote.children.is_empty()).then(|| PaperFlex { key: words.into(), padding, children: nodes![quote], ..Default::default() }.into())
    }

    /// The bar over files, with what they're shown as and in which order. What `shows` them has more of its own.
    pub fn bar(&self, shows: &str, tools: Vec<Node>) -> PaperFileBar {
        let mut children = nodes![self.tool("sort", "swap_vert", "files.sortBy", Act::Menu(Menu::Sort))];
        children.extend(tools);
        PaperFileBar { key: "bar".into(), mode: self.mode(shows), on_mode: Action::new(Act::Mode), children, ..Default::default() }
    }

    pub fn close_search(&self) -> PaperButton {
        PaperButton { keybind: "Esc".into(), ..self.tool("stop finding", "close", "search.close", Act::StopFinding) }
    }

    /// Where words are typed to search for.
    pub fn find_field(&self, words: &str, hint: &str) -> PaperInput {
        PaperInput {
            key: "search".into(),
            icon: "search".into(),
            placeholder: self.say(hint),
            value: words.into(),
            size: ControlSize::Small,
            full_width: true,
            auto_focus: true,
            on_input: Action::new(Act::Words),
            on_escape: Action::new(Act::StopFinding),
            ..Default::default()
        }
    }

    /// What a search begins with, or the field for it.
    fn find_tool(&self) -> Node {
        let Some(finding) = &self.finding else {
            return PaperButton { keybind: "Mod+F".into(), ..self.tool("find", "search", "search.title", Act::Find) }.into();
        };
        let field = nodes![self.find_field(&finding.words, "search.title"), self.close_search()];
        PaperFlex { up_to: Some(PaperSize::FieldWide), ..row(PaperSpacing::Half, field) }.into()
    }

    fn upload(&self, key: &str, size: ControlSize) -> PaperButton {
        PaperButton {
            key: key.into(),
            size,
            variant: PaperButtonVariant::Primary,
            wide_words: size == ControlSize::Small,
            title: self.say("files.upload"),
            picks: Some(FileKind::File),
            on_click: Action::new(Act::Upload),
            children: nodes![icon("upload"), self.say("files.upload")],
            ..Default::default()
        }
    }

    pub fn files(&self, computers: &[Computer], computer: &Computer, place: &Place) -> Vec<Node> {
        if let Some(away) = self.away(computer) {
            return away;
        }
        let title = self.title(computers, computer, place);
        if !place.available {
            return vec![middle(
                "missing",
                PaperEmptyState {
                    icon: "folder_off".into(),
                    title: self.say_of("places.missingTitle", &title),
                    description: WORDS.get(&self.lang, "places.missingNote", &[("location", &place.location)]),
                    children: nodes![PaperButton {
                        key: "unlink".into(),
                        on_click: Action::new(Act::AskUnlink(self.liking.place.clone())),
                        children: nodes![icon("link_off"), self.say("places.unlink")],
                        ..Default::default()
                    }],
                },
            )];
        }
        let (folder, list, searching) = (self.folder(), list_of(computer, place), self.is_searching());
        let mut tools = Vec::new();
        if place.kind == Kind::Disk {
            tools.push(self.tool("eject", "eject", "places.eject", Act::Eject(self.liking.place.clone())).into());
        }
        tools.push(self.find_tool());
        let new = self.tool("new", "create_new_folder", "files.newFolder", Act::New);
        tools.push(PaperButton { keybind: "Mod+Shift+N".into(), disabled: searching, ..new }.into());
        tools.push(PaperButton { disabled: searching, ..self.upload("upload", ControlSize::Small) }.into());
        let crumbs = folders::crumbs(title.clone(), folder);
        let bar = self.bar(self.shows(), tools);
        let mut children = nodes![PaperFileBar { items: crumbs, on_navigate: Action::new(Act::Go), on_put: Action::new(Act::Put), list: list.clone(), ..bar }];
        if let Some(error) = computer.state.trouble.clone().filter(|_| place.kind == Kind::Own) {
            let title = self.say("places.unreadable");
            children.push(PaperQuote { variant: Some(PaperRole::Danger), icon: "error".into(), title, children: nodes![error], ..Default::default() }.into());
        }
        if searching {
            children.extend(self.found(computers, Some((computer, place)), &title));
        } else {
            children.push(self.folder_view(computers, computer, place, title, list));
        }
        children.extend(self.jobs(computer, place));
        children
    }

    fn folder_view(&self, computers: &[Computer], computer: &Computer, place: &Place, title: String, list: String) -> Node {
        let folder = self.folder();
        let empty = match (folder, place.kind) {
            ("", Kind::Own) => self.say("files.emptyDrive"),
            ("", _) => self.say_of("files.emptyPlace", &title),
            _ => self.say("files.emptyFolder"),
        };
        PaperFileView {
            key: format!("files {}", self.liking.place),
            label: if folder.is_empty() { title.clone() } else { split(folder).1.into() },
            sources: vec![key(&computer.info.id, &format!("{FILE}/{}", place.id))],
            lists: vec![list],
            folder: folder.into(),
            top: title,
            mode: self.mode(LIST),
            sort: self.sort(LIST),
            faded: self.clip.iter().filter(|clip| clip.cut).flat_map(|clip| clip.files.iter().cloned()).collect(),
            chosen: self.chosen.clone(),
            renaming: self.renaming,
            on_sort: Action::new(Act::Sort),
            on_open: Action::new(Act::Open),
            on_rename: Action::new(Act::Name),
            on_delete: Action::new(Act::Trash),
            on_copy: Action::new(Act::Copy),
            on_cut: Action::new(Act::Cut),
            on_paste: Action::new(Act::Paste),
            on_undo: Action::new(Act::Undo(None)),
            on_up: if folder.is_empty() { Action::default() } else { Action::new(Act::Up(split(folder).0.into())) },
            on_put: Action::new(Act::Put),
            file_menu: self.file_menu(Some(FileKind::File)),
            folder_menu: self.file_menu(Some(FileKind::Folder)),
            several_menu: self.file_menu(None),
            file_tools: self.file_tools(),
            space_menu: self.space_menu(computers, computer, place),
            empty: nodes![PaperEmptyState {
                icon: "cloud_upload".into(),
                title: empty,
                description: self.say("files.emptyNote"),
                children: nodes![self.upload("upload here", ControlSize::Medium)],
            }],
            ..Default::default()
        }
        .into()
    }

    /// What can be done with a file that's over the page.
    pub fn file_tools(&self) -> Vec<Node> {
        nodes![PaperButton {
            key: "download".into(),
            size: ControlSize::Small,
            on_click: Action::new(Act::Download),
            children: nodes![icon("download"), self.say("files.download")],
            ..Default::default()
        }]
    }

    pub fn star_items(&self) -> Vec<Node> {
        let star = |on: bool, words: &str| PaperContextMenuItem { tag: STARRED.into(), untagged: on, ..self.item("star", words, "", Act::Star(on)) };
        nodes![star(true, "starred.add"), star(false, "starred.remove")]
    }

    pub fn trash_item(&self) -> PaperContextMenuItem {
        PaperContextMenuItem { danger: true, ..self.item("delete", "files.trash", "Delete", Act::Trash) }
    }

    pub fn download_item(&self, kind: Option<FileKind>) -> PaperContextMenuItem {
        self.item("download", if kind == Some(FileKind::File) { "files.download" } else { "files.downloadZip" }, "", Act::Download)
    }

    /// Of one file or folder, or of several.
    fn file_menu(&self, kind: Option<FileKind>) -> Vec<Node> {
        let open = if kind == Some(FileKind::Folder) { "folder_open" } else { "visibility" };
        let mut items = Vec::new();
        if kind.is_some() {
            items.extend(nodes![self.item(open, "files.open", "Enter", Act::Open), self.item("edit", "files.rename", "F2", Act::Rename)]);
        }
        if kind == Some(FileKind::Folder) {
            let of = |words: &str, untagged| PaperContextMenuItem { tag: BACKED.into(), untagged, ..self.item("shield", words, "", Act::AskGuard(None)) };
            items.extend(nodes![of("guard.menu", true), of("guard.backups", false)]);
        }
        if kind.is_some() {
            items.push(PaperContextMenuItem { tag: GUARDED.into(), ..self.item("history", "versions.menu", "", Act::Versions(None)) }.into());
        }
        items.push(self.download_item(kind).into());
        items.extend(self.star_items());
        items.extend(nodes![
            PaperSeparator::default(),
            self.item("content_cut", "files.cut", "Mod+X", Act::Cut),
            self.item("content_copy", "files.copy", "Mod+C", Act::Copy),
            self.item("file_copy", "files.duplicate", "Mod+D", Act::Duplicate),
            PaperSeparator::default(),
            self.trash_item()
        ]);
        items
    }

    pub fn find_item(&self) -> PaperContextMenuItem {
        PaperContextMenuItem { hidden: true, ..self.item("search", "search.title", "Mod+F", Act::Find) }
    }

    fn space_menu(&self, computers: &[Computer], computer: &Computer, place: &Place) -> Vec<Node> {
        let mut items = nodes![
            self.find_item(),
            self.item("create_new_folder", "files.newFolder", "Mod+Shift+N", Act::New),
            PaperContextMenuItem { picks: Some(FileKind::File), ..self.item("upload", "files.uploadFiles", "", Act::Upload) },
            PaperContextMenuItem { picks: Some(FileKind::Folder), ..self.item("drive_folder_upload", "files.uploadFolder", "", Act::Upload) }
        ];
        if crate::guard::guards(&computer.state.guarded, &place.id, self.folder()).is_some() {
            let at = (key(&computer.info.id, &place.id), self.folder().to_string());
            items.push(self.item("history", "versions.menu", "", Act::Versions(Some(at))).into());
        }
        if let Some(clip) = self.clip.as_ref().filter(|clip| clip.files.iter().all(|file| find(computers, &crate::window::place_in(&file.list)).is_some())) {
            let what = match clip.files.as_slice() {
                [file] => named(&self.lang, &folders::short_to(split(&file.path).1, IN_MENU)),
                files => folders::items(&self.lang, files.len()),
            };
            let children = WORDS.get(&self.lang, "files.paste", &[("what", &what)]);
            items.extend(nodes![PaperSeparator::default(), PaperContextMenuItem { children, ..self.item("content_paste", "files.copy", "Mod+V", Act::Paste) }]);
        }
        items
    }

    /// "Backups…" of a folder that has them, or "Back Up…".
    pub fn guard_item(&self, computers: &[Computer], place: &str, path: &str) -> PaperContextMenuItem {
        let words = if guarded(computers, place, path).is_some() { "guard.backups" } else { "guard.menu" };
        self.item("shield", words, "", Act::AskGuard(Some((place.into(), path.into()))))
    }

    pub fn sort_items(&self) -> Vec<Node> {
        let shows = self.in_front();
        let sort = self.sort(shows);
        let by = |by: FileSortKey, words: &str| PaperContextMenuItem { checked: sort.by == by, ..self.item("", words, "", Act::SortBy(by)) };
        let down = |down: bool, words: &str| PaperContextMenuItem { checked: sort.down == down, ..self.item("", words, "", Act::SortDown(down)) };
        let date = match shows {
            RECENT => "recents.date",
            TRASH => "trash.deleted",
            _ => "files.sortModified",
        };
        nodes![
            by(FileSortKey::Name, "files.sortName"),
            by(FileSortKey::Modified, date),
            by(FileSortKey::Size, "files.sortSize"),
            by(FileSortKey::Kind, "files.sortKind"),
            PaperSeparator::default(),
            down(false, "files.ascending"),
            down(true, "files.descending")
        ]
    }

    /// What's on its way into this place.
    pub fn jobs(&self, computer: &Computer, place: &Place) -> Vec<Node> {
        computer.state.jobs.iter().filter(|job| job.place == place.id).map(|job| self.job(computer, job)).collect()
    }

    fn job(&self, computer: &Computer, job: &Job) -> Node {
        let what = if job.count == 1 { named(&self.lang, &short(&job.name)) } else { folders::items(&self.lang, job.count as usize) };
        let (symbol, going, failed) = match job.effect {
            Effect::Copy => ("content_copy", "jobs.copying", "failed.copy"),
            Effect::Move => ("drive_file_move", "jobs.moving", "failed.move"),
            Effect::Restore => ("history", "jobs.restoring", "failed.restore"),
            Effect::Upload if job.count == 1 => ("upload", "jobs.uploading", "failed.upload"),
            Effect::Upload => ("upload", "jobs.uploadingMany", "failed.uploadMany"),
        };
        let words = if job.failed.is_some() { failed } else { going };
        let children = WORDS.get(&self.lang, words, &[("what", &what), ("name", &short(&job.name)), ("count", &job.count)]);
        let title = PaperText { preset: PaperTextPreset::Label, truncate: true, children, ..Default::default() };
        let below: Node = match (&job.failed, job.total) {
            (Some(why), _) => quiet(why.clone()).into(),
            (None, total) => PaperProgress { value: total.map(|total| job.done as f32 / total as f32 * 100.), ..Default::default() }.into(),
        };
        let failed = job.failed.is_some();
        let color = Some(if failed { PaperColor::DangerInk } else { PaperColor::Primary });
        let mut children = nodes![
            PaperIcon { color, ..icon(if failed { "error" } else { symbol }) },
            PaperFlex { gap: PaperSpacing::Onefourth, grow: true, children: nodes![title, below], ..Default::default() }
        ];
        if let (false, Some(total)) = (failed, job.total) {
            children.push(PaperText { wide: true, ..quiet(progress(&self.lang, job.done, total)) }.into());
        }
        children.push(
            PaperButton {
                key: format!("end {}", job.id),
                size: ControlSize::Small,
                variant: PaperButtonVariant::Text,
                on_click: Action::new(Act::End(computer.info.id.clone(), job.id)),
                children: nodes![self.say(if failed { "jobs.dismiss" } else { "common.cancel" })],
                ..Default::default()
            }
            .into(),
        );
        let bar = PaperFlex { padding: PaperSpacing::Threefourths, padding_x: Some(PaperSpacing::Full), ..row(PaperSpacing::Full, children) };
        PaperFlex {
            key: format!("job {}", job.id),
            background: Some(PaperBackgroundSurface::SurfaceRaised),
            children: nodes![PaperSeparator { flush: true, ..Default::default() }, bar],
            ..Default::default()
        }
        .into()
    }

    /// What a search finds: everywhere, or only in what's open, which is called `title`. That's a folder of `place`, or
    /// else files of all computers.
    fn found(&self, computers: &[Computer], place: Option<(&Computer, &Place)>, title: &str) -> Vec<Node> {
        let Some(finding) = &self.finding else { return Vec::new() };
        let (words, folder, shows) = (finding.words.trim(), self.folder(), self.shows());
        let search = |within| format!("{SEARCH}/{}", serde_json::to_string(&Search { words: words.into(), within }).expect("a search is JSON"));
        let only = place.filter(|_| !finding.everywhere);
        let list = match only {
            Some((_, place)) => search(Some((place.id.clone(), folder.into()))),
            None if finding.everywhere => search(None),
            None => format!("{shows}/{words}"),
        };
        let asked = computers.iter().filter(|own| only.is_none_or(|(computer, _)| own.info.id == computer.info.id));
        let (away, here): (Vec<_>, Vec<_>) = asked.partition(|own| own.away.is_some());
        let known = self.total(shows);
        let says = |key: &str| WORDS.get(&self.lang, key, &[("count", &lang::grouped(&self.lang, known.count as u64))]);
        let mut notes = vec![match known {
            FileTotal { whole: false, count: 0, .. } => self.say("search.searching"),
            FileTotal { whole: false, .. } => says("search.soFar"),
            _ if known.notes.iter().any(|note| note == crate::words::MORE) || known.count > MOST => says("search.first"),
            _ => says("search.found"),
        }];
        if !away.is_empty() {
            let names: Vec<_> = away.iter().map(|own| own.info.name.as_str()).collect();
            notes.push(WORDS.get(&self.lang, "search.away", &[("computers", &names.join(", "))]));
        }
        let button = |everywhere: bool, words: String| {
            let on = finding.everywhere == everywhere;
            PaperButton {
                key: if everywhere { "everywhere" } else { "only here" }.into(),
                size: ControlSize::Small,
                variant: if on { PaperButtonVariant::default() } else { PaperButtonVariant::Text },
                pressed: Some(on),
                on_click: Action::new(Act::Everywhere(everywhere)),
                children: nodes![words],
                ..Default::default()
            }
        };
        let name = if folder.is_empty() { title } else { split(folder).1 };
        let scope = nodes![
            quiet(self.say("search.in")),
            button(true, self.say("search.everywhere")),
            button(false, named(&self.lang, &short(name))),
            PaperFlex { grow: true, ..Default::default() },
            quiet(notes.join(" · "))
        ];
        let mut children = nodes![PaperFileBar { key: "scope".into(), row: FileBarRow::Note, children: scope, ..Default::default() }];
        children.extend(self.warning("search.failed", known.failed));
        let label = WORDS.get(&self.lang, "search.label", &[("query", &words)]);
        let empty = PaperEmptyState {
            icon: "search_off".into(),
            title: self.say("search.empty"),
            description: WORDS.get(&self.lang, "search.emptyNote", &[("words", &short(words))]),
            ..Default::default()
        };
        children.push(self.many(shows, label, &here, &list, empty).into());
        children
    }

    /// Files from many folders. They stay as they are there.
    fn many(&self, shows: &str, label: String, here: &[&Computer], list: &str, empty: PaperEmptyState) -> PaperFileView {
        let menu = |kind: Option<FileKind>| {
            let open = if kind == Some(FileKind::Folder) { "folder_open" } else { "visibility" };
            let mut items = Vec::new();
            if kind.is_some() {
                items.extend(nodes![self.item(open, "files.open", "Enter", Act::Open), self.item("folder", "files.reveal", "", Act::Reveal)]);
            }
            items.extend(nodes![self.download_item(kind), self.item("content_copy", "files.copy", "Mod+C", Act::Copy)]);
            items.extend(self.star_items());
            items.extend(nodes![PaperSeparator::default(), self.trash_item()]);
            items
        };
        PaperFileView {
            key: shows.into(),
            label,
            sources: here.iter().map(|own| key(&own.info.id, FILE)).collect(),
            lists: here.iter().map(|own| key(&own.info.id, list)).collect(),
            mode: self.mode(shows),
            sort: self.sort(shows),
            flat: true,
            date_label: if shows == RECENT { self.say("recents.date") } else { String::new() },
            on_known: Action::new(Act::Known(shows.into())),
            on_sort: Action::new(Act::Sort),
            on_open: Action::new(Act::Open),
            on_delete: Action::new(Act::Trash),
            on_copy: Action::new(Act::Copy),
            on_undo: Action::new(Act::Undo(None)),
            file_menu: menu(Some(FileKind::File)),
            folder_menu: menu(Some(FileKind::Folder)),
            several_menu: menu(None),
            file_tools: self.file_tools(),
            space_menu: nodes![self.find_item()],
            empty: nodes![empty],
            ..Default::default()
        }
    }

    /// Those that were opened last, or those with a star.
    pub fn gathered(&self, computers: &[Computer]) -> Vec<Node> {
        let shows = self.shows();
        let (of, symbol) = if self.liking.place == RECENT { ("recents", "schedule") } else { ("starred", "star") };
        let say = |words: &str| self.say(&format!("{of}.{words}"));
        let mut children = nodes![self.bar(shows, vec![self.find_tool()])];
        if self.is_searching() {
            children.extend(self.found(computers, None, &say("title")));
            return children;
        }
        let empty = PaperEmptyState { icon: symbol.into(), title: say("empty"), description: say("emptyNote"), ..Default::default() };
        let here: Vec<_> = computers.iter().filter(|own| own.away.is_none()).collect();
        children.extend(self.warning(&format!("{of}.failed"), self.total(shows).failed));
        children.push(self.many(shows, say("title"), &here, shows, empty).into());
        children
    }

    /// What was deleted, from every place of every computer.
    pub fn trash(&self, computers: &[Computer]) -> Vec<Node> {
        let here = computers.iter().filter(|computer| computer.away.is_none());
        let lists = here.flat_map(|computer| {
            computer.state.places.iter().filter(|place| place.available).map(move |place| key(&computer.info.id, &format!("{TRASH}/{}", place.id)))
        });
        let known = self.total(TRASH);
        let menu = || {
            let delete = self.item("delete_forever", "trash.delete", "Delete", Act::AskEmpty);
            nodes![self.item("undo", "trash.putBack", "", Act::PutBack), PaperContextMenuItem { danger: true, ..delete }]
        };
        let mut tools = Vec::new();
        if known.count > 0 {
            let words = WORDS.get(&self.lang, "trash.summary", &[("count", &known.count), ("size", &size(&self.lang, known.size))]);
            let empty = PaperButton { key: "empty".into(), size: ControlSize::Small, on_click: Action::new(Act::AskEmpty), ..Default::default() };
            tools.extend(nodes![PaperText { wide: true, ..quiet(words) }, PaperButton { children: nodes![self.say("trash.empty")], ..empty }]);
        }
        let mut children = nodes![self.bar(TRASH, tools)];
        children.extend(self.warning("trash.failed", known.failed));
        let empty = self.item("delete_forever", "trash.emptyAll", "", Act::AskEmpty);
        children.push(
            PaperFileView {
                key: TRASH.into(),
                label: self.say("trash.title"),
                lists: lists.collect(),
                mode: self.mode(TRASH),
                sort: self.sort(TRASH),
                flat: true,
                date_label: self.say("trash.deleted"),
                on_known: Action::new(Act::Known(TRASH.into())),
                on_sort: Action::new(Act::Sort),
                on_open: Action::new(Act::Open),
                on_delete: Action::new(Act::AskEmpty),
                on_undo: Action::new(Act::Undo(None)),
                file_menu: menu(),
                folder_menu: menu(),
                several_menu: menu(),
                space_menu: nodes![PaperContextMenuItem { danger: true, disabled: known.count == 0, ..empty }],
                empty: nodes![PaperEmptyState {
                    icon: "delete".into(),
                    title: self.say("trash.isEmpty"),
                    description: self.say("trash.emptyNote"),
                    ..Default::default()
                }],
                ..Default::default()
            }
            .into(),
        );
        children
    }

    /// The computer and place that's shown.
    pub fn shown_on<'a>(&self, computers: &'a [Computer]) -> Option<&'a Computer> {
        let (id, _) = place_of(&self.liking.place);
        computers.iter().find(|own| own.info.id == id && own.away.is_none())
    }
}
