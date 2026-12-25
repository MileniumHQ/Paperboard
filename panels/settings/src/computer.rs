//! The page of one computer: what it is, where it's reached, and the ports that its panels use.
use std::collections::{HashMap, HashSet};

use paper::{panel::Panel, *};

use crate::{
    Window,
    computers::{Act, called, on, parts, state},
    icon,
};

/// What a computer said of itself.
#[derive(Default)]
struct Seen {
    /// Whether it was online when it was last asked, since what it says is asked for again once that changes.
    online: bool,
    asking: bool,
    about: Option<Box<About>>,
    ports: Option<Ports>,
    why: Option<Trouble>,
}

/// Those that some window shows.
#[derive(Default)]
pub struct Pages {
    seen: HashMap<String, Seen>,
    /// How often an icon wasn't kept. Its field begins again then, with the one that's true.
    lost: u32,
}

impl Pages {
    pub fn ask(&mut self, panel: &Panel, id: &str) {
        self.seen.entry(id.into()).or_default().asking = true;
        panel.control(&Control::AskComputer { id: id.into() });
    }

    pub fn icon_not_kept(&mut self) {
        self.lost += 1;
    }

    pub fn refuse_ports(&mut self, panel: &Panel, id: &str, on: bool) {
        // It flips at once. What's true is heard afterwards.
        if let Some(ports) = self.seen.get_mut(id).and_then(|seen| seen.ports.as_mut()) {
            ports.refuse = on;
            panel.control(&Control::RefusePorts { id: id.into(), on });
        }
    }

    /// Back to what it was.
    pub fn ports_not_kept(&mut self, id: &str) {
        if let Some(ports) = self.seen.get_mut(id).and_then(|seen| seen.ports.as_mut()) {
            ports.refuse = !ports.refuse;
        }
    }

    pub fn settle(&mut self, panel: &Panel, computers: &[&ComputerInfo], open: &HashSet<&str>) {
        self.seen.retain(|id, _| open.contains(id.as_str()));
        for computer in computers.iter().filter(|computer| open.contains(computer.id.as_str())) {
            let is_new = !self.seen.contains_key(&computer.id);
            let seen = self.seen.entry(computer.id.clone()).or_default();
            if is_new || computer.online && !seen.online {
                self.ask(panel, &computer.id);
            }
            if let Some(seen) = self.seen.get_mut(&computer.id) {
                seen.online = computer.online;
            }
        }
    }

    pub fn on_answer(&mut self, id: &str, about: Option<Box<About>>, ports: Option<Ports>, why: Option<Trouble>) {
        if let Some(seen) = self.seen.get_mut(id) {
            seen.asking = false;
            // What was known stays while it can't say anything new
            seen.about = about.or(seen.about.take());
            seen.ports = ports.or(seen.ports.take());
            seen.why = why;
        }
    }

    pub fn draw(&self, panel: &Panel, window: &Window, computer: &ComputerInfo) -> Vec<Node> {
        let own = computer.id == panel.own().id;
        let nobody = Seen::default();
        let seen = self.seen.get(&computer.id).unwrap_or(&nobody);
        let rename =
            PaperButton { on_click: on(Act::Rename(computer.id.clone())), children: nodes![icon("edit"), window.say("info.changeName")], ..Default::default() };
        let (status, words) = state(window, computer, own);
        let header = PaperPageHeader {
            icon: computer.icon.clone(),
            title: called(panel, window, computer),
            subtitle: words,
            status: Some(status),
            children: nodes![rename],
        };
        let failed = |title: String, why: &Trouble| {
            let action = window.say(if seen.asking { "info.checking" } else { "preferences.tryAgain" });
            let on_action = on(Act::Ask(computer.id.clone()));
            Node::from(PaperError { title, error: why.say(&window.lang), action, busy: seen.asking, on_action, ..Default::default() })
        };
        let section = |symbol: &str, key: &str, children: Vec<Node>| {
            let header = PaperSectionHeader { icon: symbol.into(), title: window.say(key), ..Default::default() };
            let children = [header.into()].into_iter().chain(children).collect();
            Node::from(PaperFlex { key: key.into(), gap: PaperSpacing::Half, children, ..Default::default() })
        };
        let list = |children| Node::from(PaperSettingList { children, ..Default::default() });

        let mut children = Vec::new();
        let trouble = computer.trouble.as_ref().filter(|_| !own);
        if let Some(why) = trouble {
            children.push(failed(window.say_with("info.unreachable", &[("name", &computer.name)]), why));
        }
        children.push(list(vec![self.icon_row(window, computer)]));

        let mut rows: Vec<Node> = seen.about.iter().flat_map(|about| facts(window, about)).map(|(key, value)| row(window, key, label(&value))).collect();
        if let (None, None, Some(why)) = (trouble, &seen.about, &seen.why) {
            rows.push(failed(window.say("info.failed"), why));
        }
        if !rows.is_empty() {
            children.push(section("info", "info.system", vec![list(rows)]));
        }
        let rows = addresses(window, computer, own);
        if !rows.is_empty() {
            children.push(section("lan", "info.address", vec![list(rows)]));
        }
        if trouble.is_none() && (own || computer.online) {
            let hint = |key| Node::from(PaperText { preset: PaperTextPreset::Hint, inset: true, children: window.say(key), ..Default::default() });
            let mut parts = Vec::new();
            match (&seen.ports, &seen.why) {
                (Some(ports), _) => {
                    parts.push(list(vec![refuse_row(window, computer, ports)]));
                    parts.push(if ports.held.is_empty() { hint("ports.none") } else { list(held(window, ports)) });
                }
                // Said above
                (None, Some(_)) if seen.about.is_none() => {}
                (None, Some(why)) => parts.push(failed(window.say("ports.failed"), why)),
                (None, None) => parts.push(hint("ports.loading")),
            }
            if !parts.is_empty() {
                children.push(section("lan", "ports.title", nodes![PaperFlex { gap: PaperSpacing::Full, children: parts, ..Default::default() }]));
            }
        }
        if !own {
            let remove = PaperButton {
                variant: PaperButtonVariant::Danger,
                on_click: on(Act::Remove(computer.id.clone())),
                children: nodes![window.say("info.remove")],
                ..Default::default()
            };
            children.extend(nodes![PaperFlex { direction: FlexDirection::Row, children: nodes![remove], ..Default::default() }]);
        }
        nodes![header, PaperFlex { gap: PaperSpacing::Double, children, ..Default::default() }]
    }

    fn icon_row(&self, window: &Window, computer: &ComputerInfo) -> Node {
        let reset = PaperButton {
            variant: PaperButtonVariant::Outline,
            title: window.say("info.resetIconHint"),
            on_click: on(Act::ResetIcon(computer.id.clone())),
            children: nodes![window.say("info.resetIcon")],
            ..Default::default()
        };
        let input = PaperInput {
            key: format!("icon {}", self.lost),
            r#type: InputType::Symbol,
            value: computer.icon.clone(),
            on_change: on(Act::ChooseIcon(computer.id.clone())),
            action: computer.has_own_icon.then(|| reset.into()).into_iter().collect(),
            ..Default::default()
        };
        let (title, description) = (window.say("info.icon"), window.say("info.iconHint"));
        PaperSettingItem { key: "icon".into(), title, description, children: nodes![input], ..Default::default() }.into()
    }
}

fn label(value: &str) -> Vec<Node> {
    nodes![PaperText { preset: PaperTextPreset::Label, children: value.into(), ..Default::default() }]
}

fn row(window: &Window, key: &str, children: Vec<Node>) -> Node {
    PaperSettingItem { key: key.into(), title: window.say(key), children, ..Default::default() }.into()
}

/// What a computer is, from what operates it down to its processor, and then what runs Paperboard there.
fn facts(window: &Window, about: &About) -> impl Iterator<Item = (&'static str, String)> {
    let own = &about.identity;
    let version = own.os_version.as_deref().unwrap_or_default();
    let named = |name: &str| format!("{name} {version}").trim_end().to_string();
    let os = match (own.os.as_str(), own.distro_name.as_deref()) {
        ("linux", Some(name)) => name.into(),
        ("linux", None) => named("Linux"),
        ("macos", name) => named(name.unwrap_or("macOS")),
        ("windows", _) if own.distro_id.as_deref() == Some("windows-server") => named("Windows Server"),
        ("windows", _) => named("Windows"),
        ("", _) => window.say("info.unknownOs"),
        (os, _) => named(os),
    };
    let arch = match about.arch.as_str() {
        "x64" => "x86-64",
        "arm64" => "ARM64",
        "arm" => "ARM",
        "ia32" => "x86",
        "riscv64" => "RISC-V 64",
        "ppc64" => "PowerPC 64",
        "s390x" => "IBM Z",
        other => other,
    };
    let part = |part: &Option<Part>| part.as_ref().map(ToString::to_string).unwrap_or_default();
    [
        ("info.operatedBy", part(&own.operator)),
        ("info.system", part(&own.flavor)),
        ("info.os", os),
        ("info.runsIn", part(&own.machine)),
        ("info.motherboard", own.board.clone().unwrap_or_default()),
        ("info.architecture", arch.into()),
        ("info.server", about.version.clone()),
        ("info.hostname", about.hostname.clone()),
        ("info.runsAs", about.username.clone()),
    ]
    .into_iter()
    .filter(|(_, value)| !value.is_empty())
}

/// Where it answers: each is one to copy.
fn addresses(window: &Window, computer: &ComputerInfo, own: bool) -> Vec<Node> {
    let (host, port) = parts(&computer.address);
    let is_name = !host.contains(':') && host.contains(|own: char| own.is_ascii_alphabetic());
    let of_host = (if is_name { "info.networkName" } else { "info.ip" }, host);
    let rows = [Some(of_host).filter(|own| !own.1.is_empty()), port.filter(|_| !own).map(|port| ("info.port", port))];
    let copied = |(key, value): (&str, &str)| {
        let copy = PaperCopyButton { text: value.into(), title: window.say_with("info.copy", &[("what", &window.say(key))]), ..Default::default() };
        let children = label(value).into_iter().chain([copy.into()]).collect();
        let line = PaperFlex { direction: FlexDirection::Row, align: Align::Center, gap: PaperSpacing::Half, children, ..Default::default() };
        row(window, key, nodes![line])
    };
    rows.into_iter().flatten().map(copied).collect()
}

fn refuse_row(window: &Window, computer: &ComputerInfo, ports: &Ports) -> Node {
    let title = window.say("ports.refuse");
    let toggle = PaperToggle { checked: ports.refuse, title: title.clone(), on_change: on(Act::RefusePorts(computer.id.clone())), ..Default::default() };
    PaperSettingItem { key: "refuse".into(), title, description: window.say("ports.refuseHint"), children: nodes![toggle], ..Default::default() }.into()
}

fn held(window: &Window, ports: &Ports) -> Vec<Node> {
    let mut held: Vec<&HeldPort> = ports.held.iter().collect();
    held.sort_by_key(|own| own.port);
    let row = |own: &HeldPort| {
        let protocol = match own.protocol {
            PortProtocol::Tcp => "ports.tcp",
            PortProtocol::Udp => "ports.udp",
            PortProtocol::Both => "ports.both",
        };
        let ports = if own.count > 1 { format!("{}–{}", own.port, own.last()) } else { own.port.to_string() };
        let key = format!("{} {}", own.panel_id, own.name);
        Node::from(PaperSettingItem { key, title: own.label.clone(), description: window.say(protocol), children: label(&ports), ..Default::default() })
    };
    held.into_iter().map(row).collect()
}
