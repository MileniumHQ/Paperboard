//! Keeps this computer and the others in step, adds and removes them, and lets them in.
use std::{
    cell::{Cell, Ref, RefCell},
    collections::{BTreeMap, HashMap},
    env,
    net::{IpAddr, SocketAddr, TcpListener as StdListener},
    path::{Path, PathBuf},
    rc::Rc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, ensure};
use paper::{
    About, Adding, ComputerInfo, Control, Frame, Identity, PROTOCOL, Ports, ShownCode, Trouble, Words, as_is,
    link::{self, Reader, Sender},
    store,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use socket2::{Domain, Protocol, Socket, Type};
use tokio::{
    io::{AsyncReadExt, split},
    net::{TcpListener, TcpStream},
    sync::{
        Notify,
        mpsc::{UnboundedSender, unbounded_channel},
        watch,
    },
    task::{AbortHandle, spawn_local},
    time::{interval, sleep, timeout},
};
use tokio_rustls::TlsAcceptor;

use super::{
    admission::{HOME, Handed, LOCATION, PANEL},
    door::{Cert, random},
    files::{OnShelf, Way, wants_file},
    group::{Computer, Group, Place, Runs, Upload, id_of},
    here::{address, here, name},
    list::Lines,
    nearby::{Announced, Looking, is_let},
    pairing::{Code, Guess, Paired, SHOWN, Typed},
    setup::{self, Answer, Answers, Impostor},
    shared::{Shared, Values},
    ssh::problem,
    tls::{self, ANSWER, Expected, Secure, call, has_frames},
    v05::{Asked, Asking, Refused, UNAUTHORIZED, trouble},
};
use crate::{
    cloud::lines::Change,
    hub::Event,
    identity::{OWN, arch},
    panels::keep_from_panels,
    ports,
};

const PORT: u16 = 45464;
const ROUND: Duration = Duration::from_secs(60);
/// A few changes at once travel together.
const GATHER: Duration = Duration::from_millis(150);
/// How long the others wait to be let in after a start, while this one hears whether any was
/// removed meanwhile.
const FIRST_ROUND: Duration = Duration::from_secs(15);
/// The most that's handed over before signing in: v0.5 takes 1 MB there, with everything around it.
const INVITE: usize = 960 * 1024;
/// How long a caller that hasn't signed in may say nothing, and one that has.
const STRANGER: Duration = Duration::from_secs(30);
pub(super) const QUIET: Duration = Duration::from_secs(120);
/// How long someone has to say whether the others of a computer should be added too.
const CONFIRM: Duration = Duration::from_secs(9 * 60);
const STRANGERS: usize = 64;

/// Everything about the other computers, for the one thread that the daemon runs on.
#[derive(Clone)]
pub struct Peers(Rc<Inner>);

struct Inner {
    group: RefCell<Group>,
    /// What panels share.
    shared: RefCell<Shared>,
    hub: UnboundedSender<Event>,
    acceptor: TlsAcceptor,
    chosen: Chosen,
    /// `local/network.json`, which holds the port.
    file: PathBuf,
    /// Paperboard's folder.
    home: PathBuf,
    /// Where backups are kept, also those of other computers.
    backups: PathBuf,
    /// The panels here that others can have, by ID.
    handed: RefCell<BTreeMap<String, OnShelf>>,
    port: RefCell<Option<(u16, AbortHandle)>>,
    code: RefCell<Option<Code>>,
    /// While a code shows.
    announced: RefCell<Option<Announced>>,
    /// While someone wants to know who's nearby, or why that didn't work.
    looking: RefCell<Option<Result<Looking, Words>>>,
    adding: RefCell<Option<Adding>>,
    /// Stops adding, while that's still possible, or answers what it asks.
    add: RefCell<Option<(AbortHandle, UnboundedSender<Answer>)>>,
    /// Computers that are about to join, here or there.
    joining: Cell<usize>,
    strangers: Cell<usize>,
    /// By print.
    calls: RefCell<HashMap<String, Standing>>,
    changed: Notify,
    /// Told of whenever the list changes.
    news: watch::Sender<()>,
    /// They're about to be called.
    soon: Cell<bool>,
    /// The first round is over.
    ready: Cell<bool>,
}

/// How it goes with calling one computer.
#[derive(Default)]
struct Standing {
    calling: bool,
    /// Something changed during the call.
    again: bool,
    /// Nothing until it was called.
    went: Option<Result<(), Trouble>>,
}

#[derive(Serialize, Deserialize)]
struct Network {
    port: u16,
    /// Whether this computer may be found on its network, and look for others there.
    #[serde(default = "yes")]
    nearby: bool,
}

/// What was chosen for this run, instead of what's in the file.
#[derive(Clone, Copy, Debug, Default)]
pub struct Chosen {
    pub port: Option<u16>,
    /// The only address it can be reached at.
    pub host: Option<IpAddr>,
}

impl Chosen {
    fn address(&self) -> Option<String> {
        match self.host.filter(|host| !host.is_unspecified()) {
            Some(IpAddr::V6(host)) => Some(format!("[{host}]")),
            Some(host) => Some(host.to_string()),
            None => address(),
        }
    }
}

fn yes() -> bool {
    true
}

/// What a caller turned out to be.
enum Caller {
    Stranger(Option<Guess>),
    /// It typed the code, and may join.
    Invited(Paired),
    /// It's on the list, with this print.
    Listed(String),
}

impl Peers {
    /// `home` is Paperboard's folder.
    pub fn start(home: &Path, chosen: Chosen, hub: UnboundedSender<Event>) -> Result<Self> {
        let local = home.join("local");
        let group = Group::load(&local, here())?;
        let acceptor = tls::acceptor(group.identity())?;
        let own = Self(Rc::new(Inner {
            acceptor,
            hub,
            chosen,
            file: local.join("network.json"),
            home: home.into(),
            backups: home.join("backups"),
            handed: RefCell::default(),
            port: RefCell::default(),
            code: RefCell::default(),
            announced: RefCell::default(),
            looking: RefCell::default(),
            adding: RefCell::default(),
            add: RefCell::default(),
            joining: Cell::default(),
            strangers: Cell::default(),
            calls: RefCell::default(),
            changed: Notify::new(),
            news: watch::Sender::default(),
            soon: Cell::default(),
            ready: Cell::default(),
            group: RefCell::new(group),
            shared: RefCell::new(Shared::new(home.join("sync"))),
        }));
        if own.in_use() {
            own.open()?;
        }
        let rounds = own.clone();
        spawn_local(async move { rounds.rounds().await });
        Ok(own)
    }

    pub fn own(&self) -> ComputerInfo {
        let group = self.0.group.borrow();
        ComputerInfo {
            id: group.id(),
            name: group.name(),
            has_own_name: group.has_own_name(),
            icon: group.icon(),
            has_own_icon: group.own_icon().is_some(),
            address: self.0.chosen.address().unwrap_or_default(),
            online: true,
            trouble: None,
        }
    }

    pub fn others(&self) -> Vec<ComputerInfo> {
        let calls = self.0.calls.borrow();
        let info = |other: Computer| {
            let went = calls.get(&other.cert.print).and_then(|standing| standing.went.as_ref());
            // One that answers, whatever it says, is there
            let online = went.is_some_and(|went| !matches!(went, Err(Trouble::Unreachable { .. })));
            let address = other.places.first().map(|(host, _)| host.clone()).unwrap_or_default();
            ComputerInfo {
                id: other.id(),
                name: other.name,
                has_own_name: false,
                icon: other.icon,
                has_own_icon: other.has_own_icon,
                address,
                online,
                trouble: went.and_then(|went| went.clone().err()),
            }
        };
        let mut others: Vec<ComputerInfo> = self.0.group.borrow().others().into_iter().map(info).collect();
        others.sort_by(|a, b| (a.name.to_lowercase(), &a.id).cmp(&(b.name.to_lowercase(), &b.id)));
        others
    }

    pub fn pairing(&self) -> Control {
        let shown = |code: &Code| {
            let port = self.0.port.borrow().as_ref().map_or(PORT, |(port, _)| *port);
            let address = self.0.chosen.address().unwrap_or_default();
            let until = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default() + code.left();
            ShownCode {
                digits: code.digits.clone(),
                address: if port == PORT { address } else { format!("{address}:{port}") },
                host: self.0.chosen.host.filter(|host| !host.is_unspecified()).map(|host| host.to_string()),
                port,
                fingerprint: self.0.group.borrow().identity().cert.fingerprint(),
                until: until.as_millis() as u64,
            }
        };
        Control::Pairing { code: self.0.code.borrow().as_ref().map(shown), adding: self.0.adding.borrow().clone() }
    }

    /// Whether a computer is still on the list.
    pub fn has(&self, print: &str) -> bool {
        self.find(|other| other.cert.print == print).is_some()
    }

    /// The print of the computer with this ID.
    pub fn print_of(&self, id: &str) -> Option<String> {
        self.find(|other| other.id() == id).map(|other| other.cert.print)
    }

    pub fn id_of(&self, print: &str) -> String {
        id_of(print)
    }

    /// How the others are reached from another thread, by ID.
    pub fn ways(&self) -> HashMap<String, Way> {
        let group = self.0.group.borrow();
        group
            .others()
            .into_iter()
            .map(|other| (other.id(), group.token_for(&other.cert), other))
            .map(|(id, token, other)| (id, Way::new(other, token)))
            .collect()
    }

    pub(super) fn backups(&self) -> &Path {
        &self.0.backups
    }

    pub(super) fn home(&self) -> &Path {
        &self.0.home
    }

    /// Others can have these panels from here.
    pub fn hand_out(&self, panels: BTreeMap<String, OnShelf>) {
        self.0.handed.replace(panels);
    }

    pub(super) fn handed(&self) -> Ref<'_, BTreeMap<String, OnShelf>> {
        self.0.handed.borrow()
    }

    fn find(&self, which: impl Fn(&Computer) -> bool) -> Option<Computer> {
        self.0.group.borrow().others().into_iter().find(which)
    }

    // Changing the group

    /// Shows a code for another computer to type.
    pub fn show_code(&self) -> Result<()> {
        self.open()?;
        let code = Code::new(self.0.group.borrow().identity().cert.fingerprint())?;
        *self.0.code.borrow_mut() = Some(code);
        self.announce()?;
        self.tell_hub();
        let own = self.clone();
        spawn_local(async move {
            sleep(SHOWN).await;
            // Another may show by now
            if own.0.code.borrow().as_ref().is_some_and(Code::is_over) {
                own.hide_code();
            }
        });
        Ok(())
    }

    /// Lets others on this network find this computer.
    fn announce(&self) -> Result<()> {
        let port = self.0.port.borrow().as_ref().map(|(port, _)| *port);
        let mut announced = self.0.announced.borrow_mut();
        if let Some(port) = port
            && announced.is_none()
            && !self.0.chosen.host.is_some_and(|host| host.is_loopback())
            && self.network()?.nearby
        {
            match Announced::start(&self.0.group.borrow(), port) {
                Ok(now) => *announced = Some(now),
                // The code still works with the address beside it
                Err(error) => eprintln!("papercrane: others can't find this computer on their own: {error:#}"),
            }
        }
        Ok(())
    }

    pub fn hide_code(&self) {
        *self.0.code.borrow_mut() = None;
        self.close_unused();
        self.tell_hub();
    }

    /// Starts or stops looking for others on this network.
    pub fn look(&self, on: bool) {
        if on == self.0.looking.borrow().is_some() {
            return;
        }
        *self.0.looking.borrow_mut() = None;
        let wanted = on && self.network().is_ok_and(|network| network.nearby);
        if !wanted {
            return;
        }
        if !is_let() {
            *self.0.looking.borrow_mut() = Some(Err((&problem("connection.notLet")).into()));
            return self.look_once_let();
        }
        let (looking, heard) = match Looking::start() {
            Ok(started) => started,
            Err(error) => {
                eprintln!("papercrane: can't look for computers nearby: {error:#}");
                *self.0.looking.borrow_mut() = Some(Err(as_is(&format!("{error:#}"))));
                return;
            }
        };
        *self.0.looking.borrow_mut() = Some(Ok(looking));
        let own = self.clone();
        spawn_local(async move {
            // Ends with the one that was started above
            while let Ok(event) = heard.recv_async().await {
                if let Some(Ok(looking)) = own.0.looking.borrow_mut().as_mut()
                    && looking.hear(event)
                {
                    // quiet: fails only when the daemon itself is ending
                    let _ = own.0.hub.send(Event::Nearby);
                }
            }
        });
    }

    /// Someone may be answering the system's question just now.
    fn look_once_let(&self) {
        let own = self.clone();
        spawn_local(async move {
            while matches!(&*own.0.looking.borrow(), Some(Err(_))) {
                sleep(Duration::from_secs(1)).await;
                if is_let() {
                    *own.0.looking.borrow_mut() = None;
                    own.look(true);
                    // quiet: fails only when the daemon itself is ending
                    let _ = own.0.hub.send(Event::Nearby);
                    return;
                }
            }
        });
    }

    pub fn nearby(&self) -> Control {
        let group = self.0.group.borrow();
        let known: Vec<String> = group.others().iter().map(|other| other.cert.fingerprint()).chain([group.identity().cert.fingerprint()]).collect();
        match &*self.0.looking.borrow() {
            Some(Ok(looking)) => Control::Nearby { computers: looking.new_ones(&known), looking: true, why: None },
            Some(Err(why)) => Control::Nearby { computers: Vec::new(), looking: false, why: Some(why.clone()) },
            None => Control::Nearby { computers: Vec::new(), looking: false, why: None },
        }
    }

    /// Adds the computer at this address, which shows this code.
    pub fn add(&self, address: String, code: String) {
        let own = self.clone();
        self.begin_add(Adding::Asking { address: address.clone() }, async move |mut answers| {
            Some(match own.try_add(&address, &code, None, &mut answers).await {
                Ok((name, one_way)) => Adding::Added { name, one_way, notice: None },
                Err(error) => {
                    eprintln!("papercrane: {address} wasn't added: {error:#}");
                    Adding::Failed { why: trouble(&error) }
                }
            })
        });
    }

    /// Adds the computer at this address over SSH.
    pub fn set_up(&self, address: String) {
        let own = self.clone();
        self.begin_add(Adding::SettingUp(Box::new(setup::at_first(&address))), async move |answers| setup::set_up(&own, &address, answers).await);
    }

    fn begin_add(&self, first: Adding, job: impl AsyncFnOnce(Answers) -> Option<Adding> + 'static) {
        self.end_add();
        self.set_adding(Some(first));
        let own = self.clone();
        let (sender, answers) = unbounded_channel();
        let task = spawn_local(async move {
            let _busy = Count::one(&own, |inner| &inner.joining);
            let went = job(answers).await;
            own.set_adding(went);
        });
        *self.0.add.borrow_mut() = Some((task.abort_handle(), sender));
    }

    /// Answers what adding a computer asks.
    pub fn answer_add(&self, answer: Answer) {
        if let Some((_, answers)) = &*self.0.add.borrow() {
            // quiet: fails only when it ended meanwhile
            let _ = answers.send(answer);
        }
    }

    /// Paperboard's folder.
    pub(super) fn home(&self) -> &Path {
        &self.0.home
    }

    /// Stops adding, unless the two computers are joining right now.
    pub fn end_add(&self) {
        let add = self.0.add.borrow_mut().take();
        if let Some((task, _)) = add {
            task.abort();
        }
        self.set_adding(None);
    }

    pub(super) fn set_adding(&self, adding: Option<Adding>) {
        let changed = *self.0.adding.borrow() != adding;
        *self.0.adding.borrow_mut() = adding;
        if changed {
            self.tell_hub();
        }
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        let print = self.print_of(id).ok_or(Trouble::Interrupted)?;
        self.0.group.borrow_mut().remove(&print)?;
        self.settle();
        Ok(())
    }

    /// Names a computer. An empty ID is this one's.
    pub fn rename(&self, id: &str, name: &str) -> Result<()> {
        let name = name.trim();
        ensure!(!name.is_empty() && name.chars().count() <= 64 && !name.chars().any(char::is_control), "that isn't a name");
        let print = self.other(id)?;
        self.0.group.borrow_mut().rename(print.as_deref(), name)?;
        self.settle();
        Ok(())
    }

    /// Gives a computer an icon, or that of what it is.
    pub fn choose_icon(&self, id: &str, icon: Option<&str>) -> Result<()> {
        ensure!(icon.is_none_or(is_symbol), "that isn't an icon");
        let print = self.other(id)?;
        self.0.group.borrow_mut().choose_icon(print.as_deref(), icon)?;
        self.settle();
        Ok(())
    }

    /// The print of the one with this ID, or `None` for this computer.
    fn other(&self, id: &str) -> Result<Option<String>> {
        let own = id.is_empty() || id == self.0.group.borrow().id();
        if own { Ok(None) } else { Ok(Some(self.print_of(id).ok_or(Trouble::Interrupted)?)) }
    }

    // What they are

    /// What a computer says of itself, and which ports it uses: a `Control::Computer`.
    pub async fn about(&self, id: &str) -> Control {
        let asked = async {
            let Some(print) = self.other(id)? else { return Ok((self.about_here(), self.ports())) };
            // Whether it can be reached is found out again too
            self.call(print.clone());
            let mut asking = self.reach(&self.listed(&print)?).await?;
            let about = serde_json::from_value(asking.ask("system:info", json!({})).await?)?;
            Ok::<_, anyhow::Error>((about, asking.ask("ports:all", json!({})).await.and_then(ports_in)))
        };
        let (about, ports) = asked.await.map_or_else(|error| (None, Err(error)), |(about, ports): (About, _)| (Some(Box::new(about)), ports));
        let (ports, why) = ports.map_or_else(|error| (None, Some(trouble(&error))), |ports| (Some(ports), None));
        Control::Computer { id: id.into(), about, ports, why }
    }

    fn about_here(&self) -> About {
        // quiet: an account without a name is shown without
        let username = ["USER", "USERNAME"].into_iter().find_map(|name| env::var(name).ok()).unwrap_or_default();
        let identity = Identity { icon: self.0.group.borrow().icon(), ..OWN.clone() };
        About { identity, arch: arch().into(), version: env!("CARGO_PKG_VERSION").into(), hostname: name(), username }
    }

    fn ports(&self) -> Result<Ports> {
        ports::load(&self.0.home).map_err(|error| Trouble::Said { text: format!("{error:#}") }.into())
    }

    /// Whether a computer refuses a port that's taken.
    pub async fn refuse_ports(&self, id: &str, on: bool) -> Result<()> {
        match self.other(id)? {
            Some(print) => drop(self.ask(&print, "ports:policy-set", json!({ "policy": policy(on) })).await?),
            None => {
                ports::refuse(&self.0.home, on).map_err(|error| Trouble::Said { text: format!("{error:#}") })?;
                // quiet: fails only when the daemon itself is ending
                let _ = self.0.hub.send(Event::Ports);
            }
        }
        Ok(())
    }

    /// Returns its name, and whether it can't reach this computer. `print` is that of the only
    /// certificate it may have, if that's known.
    pub(super) async fn try_add(&self, address: &str, digits: &str, print: Option<&str>, answers: &mut Answers) -> Result<(String, bool)> {
        let (host, port) = place_in(address).ok_or(Trouble::NoAddress)?;
        self.open()?;
        let called = call(&[(host.clone(), port)], Expected::Anyone, false).await?;
        let cert = called.cert.clone();
        ensure!(print.is_none_or(|print| cert.fingerprint().eq_ignore_ascii_case(print)), Impostor);
        ensure!(cert.print != self.0.group.borrow().identity().cert.print, Trouble::Itself);
        let mut other = Asking::open(called, "").await?;

        let (typed, request) = Typed::new(digits)?;
        let begun = other.ask("auth:pair-begin", json!({ "request": request })).await.map_err(|error| match error.downcast_ref::<Refused>() {
            // One from before v0.5
            Some(refused) if refused.code == UNAUTHORIZED => Trouble::OtherVersion.into(),
            _ => error,
        })?;
        let wait = begun["waitSeconds"].as_u64().unwrap_or_default() as u32;
        let (finish, paired) = typed.finish(begun["response"].as_str().unwrap_or_default(), &cert.fingerprint()).ok_or(Trouble::WrongCode { wait })?;
        let own_name = self.0.group.borrow().name();
        let facts = other.ask("auth:pair", json!({ "finish": finish, "clientName": own_name })).await?;

        let theirs = other.ask("peer:group", json!({})).await?;
        let mut have: Vec<String> = self.others().into_iter().map(|other| other.id).collect();
        have.push(self.0.group.borrow().id());
        let theirs = theirs["computers"].as_array().into_iter().flatten().filter(|other| !have.iter().any(|id| other["id"] == id.as_str()));
        let also: Vec<String> = theirs.filter_map(|other| other["name"].as_str()).map(Into::into).collect();
        if !also.is_empty() {
            let name = facts["hostname"].as_str().unwrap_or(&host).into();
            self.set_adding(Some(Adding::Confirm { name, also }));
            let confirmed = async {
                loop {
                    match answers.recv().await {
                        Some(Answer::Confirm) => return Ok(()),
                        Some(_) => {}
                        None => return Err(Trouble::NoCode),
                    }
                }
            };
            timeout(CONFIRM, confirmed).await.map_err(|_| Trouble::NoCode)??;
            self.set_adding(Some(Adding::Asking { address: address.into() }));
        }

        let lines = serde_json::to_value(self.0.group.borrow_mut().invite()?)?;
        ensure!(lines.to_string().len() <= INVITE, Trouble::TooLarge);
        // From here on the other computer may have this one on its list, so it isn't stopped anymore
        *self.0.add.borrow_mut() = None;
        let at = Place { host, address: None, port };
        let joined = match other.ask("peer:join", json!({ "from": self.0.group.borrow().identity().cert.pem, "lines": lines })).await {
            Ok(mut answer) => {
                let handed = Handed::read(answer["lines"].take());
                self.0.group.borrow_mut().joined(&cert, handed, answer["fresh"] == true, at.clone(), &paired)
            }
            Err(error) => Err(error),
        };
        if let Err(error) = joined {
            self.take_back(&cert, &at).await;
            return Err(error);
        }
        // Nobody may answer for that name, which takes a while to turn out
        let (own, name) = (self.clone(), facts["mdnsName"].as_str().map(String::from));
        spawn_local({
            let cert = cert.clone();
            async move { own.reached_by_name(&cert, &at, name.as_deref()).await }
        });
        self.settle();
        let name = self.find(|other| other.cert.print == cert.print).ok_or(Trouble::Interrupted)?.name;
        let back = self.ask(&cert.print, "peer:call-back", json!({})).await;
        Ok((name, back.is_ok_and(|back| back["reachable"] == false)))
    }

    /// The pairing stopped after the other computer may have taken this one in, so it's asked to
    /// forget it.
    async fn take_back(&self, cert: &Cert, at: &Place) {
        let token = self.0.group.borrow().token_for(cert);
        let told = async {
            let called = call(&[(at.host.clone(), at.port)], Expected::This(cert.clone()), false).await?;
            Asking::open(called, &token).await?.ask("auth:revoke-self", json!({})).await
        };
        match told.await {
            Err(error) if !matches!(trouble(&error), Trouble::NotHeardOf) => {
                eprintln!("papercrane: a computer that pairing stopped with wasn't told: {error:#}");
            }
            _ => {}
        }
    }

    /// Its name on the local network keeps finding it when its address changes, if it leads there.
    async fn reached_by_name(&self, cert: &Cert, at: &Place, name: Option<&str>) {
        let Some(name) = name.filter(|name| *name != at.host) else { return };
        if call(&[(name.into(), at.port)], Expected::This(cert.clone()), false).await.is_ok() {
            let place = Place { host: name.into(), address: Some(at.host.clone()), port: at.port };
            if let Err(error) = self.0.group.borrow_mut().found_at(&cert.print, place) {
                eprintln!("papercrane: {error:#}");
            }
        }
    }

    // Where backups go

    /// The places that someone added, as every computer knows them.
    pub fn locations(&self) -> Vec<Value> {
        let group = self.0.group.borrow();
        group.lines().values().filter(|line| line.key.starts_with(LOCATION) && !line.gone).map(|line| line.value.clone()).collect()
    }

    /// Adds one, or changes it, for all of them.
    pub fn put_location(&self, location: &impl Serialize) -> Result<()> {
        let location = serde_json::to_value(location)?;
        self.edit(|group| group.put_location(location))
    }

    /// How Home is arranged, on a window and on a phone: the same on all of them.
    pub fn home_layout(&self) -> BTreeMap<String, Value> {
        let group = self.0.group.borrow();
        let own = group.lines().values().filter(|line| !line.gone).filter_map(|line| Some((line.key.strip_prefix(HOME)?.into(), line.value.clone())));
        own.collect()
    }

    pub fn put_home(&self, layout: &str, value: Value) -> Result<()> {
        self.edit(|group| group.put_home(layout, value))
    }

    pub fn forget_location(&self, id: &str) -> Result<()> {
        self.edit(|group| group.forget_location(id))
    }

    // Which panels there are

    /// The panels that all of them have, and with false those that were removed.
    pub fn panels(&self) -> BTreeMap<String, bool> {
        let group = self.0.group.borrow();
        group.lines().values().filter_map(|line| Some((line.key.strip_prefix(PANEL)?.into(), !line.gone))).collect()
    }

    /// The newest of each that runs anywhere.
    pub fn runs(&self) -> BTreeMap<String, Runs> {
        self.0.group.borrow().runs()
    }

    /// Those that someone uploaded, with nothing for one that was removed.
    pub fn uploads(&self) -> BTreeMap<String, Option<Upload>> {
        self.0.group.borrow().uploads()
    }

    pub fn put_upload(&self, id: &str, upload: &Upload, new: bool) -> Result<()> {
        self.edit(|group| group.put_upload(id, upload, new))
    }

    pub fn end_upload(&self, id: &str) -> Result<()> {
        self.edit(|group| group.end_upload(id))
    }

    pub fn name_panel(&self, id: &str, again: bool) -> Result<()> {
        self.edit(|group| group.name_panel(id, again))
    }

    pub fn end_panel(&self, id: &str) -> Result<()> {
        self.edit(|group| group.end_panel(id))
    }

    pub fn raise(&self, id: &str, runs: &Runs, is_new_build: bool) -> Result<()> {
        self.edit(|group| group.raise(id, runs, is_new_build))
    }

    fn edit(&self, change: impl FnOnce(&mut Group) -> Result<bool>) -> Result<()> {
        if change(&mut self.0.group.borrow_mut())? {
            self.settle();
        }
        Ok(())
    }

    // Paperboard Cloud, whose lines `cloud` reads and writes

    pub fn lines<T>(&self, read: impl FnOnce(&Lines) -> T) -> T {
        read(self.0.group.borrow().lines())
    }

    /// Whenever the list changed, whoever changed it.
    pub fn news(&self) -> watch::Receiver<()> {
        self.0.news.subscribe()
    }

    pub fn say_for_cloud(&self, facts: Value) -> Result<()> {
        self.edit(|group| group.say_for_cloud(facts))
    }

    pub fn change_cloud(&self, changes: Vec<Change>) -> Result<()> {
        self.edit(|group| group.change_cloud(changes))
    }

    /// Everything this computer would tell the others.
    pub fn all_lines(&self) -> Result<Value> {
        self.0.group.borrow_mut().vouch()?;
        Ok(self.lines(|lines| serde_json::to_value(lines.values().collect::<Vec<_>>()))?)
    }

    /// Takes what a listed computer said through someone else. It's proven by then that it did.
    pub fn hear(&self, print: &str, lines: Value) -> Result<()> {
        self.edit(|group| group.hear(print, Handed::read(lines)))
    }

    // What panels share

    pub fn values(&self, panel: &str) -> Result<BTreeMap<String, Value>> {
        self.0.shared.borrow_mut().values(panel)
    }

    pub fn share(&self, panel: &str, key: &str, value: Value) -> Result<()> {
        if self.0.shared.borrow_mut().set(panel, key, value)? {
            self.call_soon();
        }
        Ok(())
    }

    /// Nothing of what it shares is kept here anymore.
    pub fn forget_values(&self, panel: &str) -> Result<()> {
        self.0.shared.borrow_mut().forget(panel)
    }

    fn take_values(&self, panel: &str, theirs: Value) -> Result<()> {
        let theirs: Values = serde_json::from_value(theirs)?;
        if self.0.shared.borrow_mut().take(panel, &theirs)? {
            // quiet: fails only when the daemon itself is ending
            let _ = self.0.hub.send(Event::Shared(panel.into()));
            self.call_soon();
        }
        Ok(())
    }

    // Keeping in step

    async fn rounds(&self) {
        self.call_all();
        // quiet: those that are off don't keep the others out
        let _ = timeout(FIRST_ROUND, self.heard_from_all_but(None)).await;
        self.0.ready.set(true);
        self.0.changed.notify_waiters();
        let mut round = interval(ROUND);
        round.tick().await;
        loop {
            round.tick().await;
            // This computer may have moved to another network
            let port = self.0.port.borrow().as_ref().map(|(port, _)| *port);
            if let Some(port) = port
                && let Err(error) = self.0.group.borrow_mut().announce(here(), port)
            {
                eprintln!("papercrane: where this computer is wasn't kept: {error:#}");
            }
            self.call_all();
        }
    }

    fn call_all(&self) {
        let group = self.0.group.borrow();
        let prints: Vec<String> = group.others().into_iter().chain(group.untold().into_iter().map(|(other, _)| other)).map(|other| other.cert.print).collect();
        drop(group);
        prints.into_iter().for_each(|print| self.call(print));
    }

    /// The group changed, so the port, the hub and the others follow.
    fn settle(&self) {
        self.0.news.send_replace(());
        self.close_unused();
        self.tell_hub();
        self.call_soon();
    }

    fn call_soon(&self) {
        if self.0.soon.replace(true) {
            return;
        }
        let own = self.clone();
        spawn_local(async move {
            sleep(GATHER).await;
            own.0.soon.set(false);
            own.call_all();
        });
    }

    fn tell_hub(&self) {
        // quiet: fails only when the daemon itself is ending
        let _ = self.0.hub.send(Event::Computers);
    }

    /// Hands a computer the list, and takes what it knows. Never twice at once.
    fn call(&self, print: String) {
        {
            let mut calls = self.0.calls.borrow_mut();
            let standing = calls.entry(print.clone()).or_default();
            if standing.calling {
                standing.again = true;
                return;
            }
            standing.calling = true;
        }
        let own = self.clone();
        spawn_local(async move {
            loop {
                let went = own.sync(&print).await.map_err(|error| trouble(&error));
                let news = {
                    let mut calls = own.0.calls.borrow_mut();
                    let standing = calls.entry(print.clone()).or_default();
                    let news = standing.went.as_ref() != Some(&went);
                    standing.went = Some(went);
                    standing.calling = std::mem::take(&mut standing.again);
                    if !standing.calling && !own.has(&print) {
                        calls.remove(&print);
                    }
                    news
                };
                own.0.changed.notify_waiters();
                if news {
                    own.tell_hub();
                }
                if !own.0.calls.borrow().get(&print).is_some_and(|standing| standing.calling) {
                    return;
                }
            }
        });
    }

    /// It was just heard from. One that couldn't be reached before is called at once, not in the next round.
    pub fn is_there(&self, print: &str) {
        let was_away = |standing: &Standing| matches!(standing.went, Some(Err(Trouble::Unreachable { .. })));
        if self.0.calls.borrow().get(print).is_some_and(was_away) {
            self.call(print.into());
        }
    }

    async fn sync(&self, print: &str) -> Result<()> {
        let untold = self.0.group.borrow().untold().into_iter().find(|(other, _)| other.cert.print == print);
        if let Some((other, line)) = untold {
            // It may be off for long, which is nobody's trouble anymore
            let told = async { self.reach(&other).await?.ask("peer:sync", json!({ "lines": [line] })).await }.await;
            if told.is_ok() || told.is_err_and(|error| matches!(trouble(&error), Trouble::NotHeardOf)) {
                self.0.group.borrow_mut().told(print)?;
            }
            return Ok(());
        }
        let lines = self.all_lines()?;
        let mut asking = self.reach(&self.listed(print)?).await?;
        let mut answer = asking.ask("peer:sync", json!({ "lines": lines })).await?;
        if !self.has(print) {
            return Ok(());
        }
        self.hear(print, answer["lines"].take())?;
        let prints = self.0.shared.borrow_mut().fingerprints()?;
        let answer = asking.ask("peer:panels", json!({ "fingerprints": prints })).await?;
        for panel in answer["differ"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            let own = self.0.shared.borrow_mut().list(panel);
            // One panel's trouble isn't the next one's, and the next round tries again
            let went = async {
                let mut answer = asking.ask("peer:panel", json!({ "panelId": panel, "list": own? })).await?;
                ensure!(self.has(print), Trouble::Interrupted);
                self.take_values(panel, answer["list"].take())
            };
            if let Err(error) = went.await {
                eprintln!("papercrane: what {panel} shares wasn't kept in step: {error:#}");
            }
        }
        Ok(())
    }

    fn listed(&self, print: &str) -> Result<Computer> {
        Ok(self.find(|other| other.cert.print == print).ok_or(Trouble::Interrupted)?)
    }

    async fn ask(&self, print: &str, action: &str, with: Value) -> Result<Value> {
        self.reach(&self.listed(print)?).await?.ask(action, with).await
    }

    /// A connection to ask things on.
    async fn reach(&self, other: &Computer) -> Result<Asking> {
        let token = self.0.group.borrow().token_for(&other.cert);
        let called = call(&other.places, Expected::This(other.cert.clone()), false).await?;
        if self.has(&other.cert.print) {
            self.0.group.borrow_mut().reached(&other.cert.print, &called.host, called.port)?;
        }
        Asking::open(called, &token).await
    }

    /// A connection for frames with another computer, signed in.
    pub async fn link(&self, print: &str) -> Result<(Sender, Reader)> {
        let other = self.listed(print)?;
        let token = self.0.group.borrow().token_for(&other.cert);
        let called = call(&other.places, Expected::This(other.cert), true).await.map_err(|error| {
            // It answered, but it's v0.5, which knows no frames
            let old = format!("{error:#}").contains("NoApplicationProtocol");
            if old { Trouble::OtherVersion.into() } else { error }
        })?;
        ensure!(has_frames(&called.connection), Trouble::OtherVersion);
        let (read, write) = split(called.connection);
        let (sender, reader) = link::open(read, write);
        sender.send(Frame::json(paper::FrameKind::Control, 0, &Control::HelloComputer { protocol: PROTOCOL, token }));
        Ok((sender, reader))
    }

    // The port

    fn in_use(&self) -> bool {
        !self.0.group.borrow().others().is_empty() || self.0.code.borrow().is_some() || self.0.joining.get() > 0
    }

    fn network(&self) -> Result<Network> {
        let kept = store::load(&self.0.file)?.unwrap_or(Network { port: PORT, nearby: true });
        Ok(Network { port: self.0.chosen.port.unwrap_or(kept.port), ..kept })
    }

    fn close_unused(&self) {
        if self.0.code.borrow().is_none() {
            *self.0.announced.borrow_mut() = None;
        }
        if !self.in_use()
            && let Some((_, task)) = self.0.port.borrow_mut().take()
        {
            task.abort();
        }
    }

    /// Lets others reach this computer, from now on until the last one is gone.
    fn open(&self) -> Result<()> {
        if self.0.port.borrow().is_some() {
            return Ok(());
        }
        let network = self.network()?;
        let wanted = network.port;
        let listener = listen(self.0.chosen.host, wanted).or_else(|error| {
            eprintln!("papercrane: port {wanted} is taken, so other computers get another: {error}");
            listen(self.0.chosen.host, 0)
        });
        let listener = TcpListener::from_std(listener.context("other computers can't reach this one")?)?;
        let port = listener.local_addr()?.port();
        store::save(&self.0.file, &Network { port, ..network })?;
        self.0.group.borrow_mut().announce(here(), port)?;
        let own = self.clone();
        let task = spawn_local(async move {
            loop {
                match listener.accept().await {
                    Ok((connection, from)) => own.accept(connection, from),
                    Err(error) => {
                        eprintln!("papercrane: a computer couldn't connect: {error}");
                        sleep(Duration::from_secs(1)).await;
                    }
                }
            }
        });
        *self.0.port.borrow_mut() = Some((port, task.abort_handle()));
        Ok(())
    }

    fn accept(&self, connection: TcpStream, from: SocketAddr) {
        if self.0.strangers.get() >= STRANGERS {
            return;
        }
        let own = self.clone();
        spawn_local(async move {
            let stranger = Count::one(&own, |inner| &inner.strangers);
            let greeted = async {
                keep_from_panels(&connection)?;
                connection.set_nodelay(true)?;
                Ok::<_, anyhow::Error>(Secure::from(timeout(ANSWER, own.0.acceptor.accept(connection)).await??))
            };
            // quiet: a computer calls every address it knows of this one, and hangs up on all but one
            let Ok(connection) = greeted.await else { return };
            let served = if has_frames(&connection) { own.let_in(connection, stranger).await } else { own.answer(connection, from.ip(), stranger).await };
            if let Err(error) = served {
                eprintln!("papercrane: {}: {error:#}", from.ip().to_canonical());
            }
        });
    }

    /// Hands the hub a computer that has signed in.
    async fn let_in(&self, mut connection: Secure, _stranger: Count) -> Result<()> {
        let hello = timeout(ANSWER, async {
            let length = connection.read_u32_le().await? as usize;
            ensure!((9..=4096).contains(&length), "that isn't a hello");
            let mut bytes = vec![0; length];
            connection.read_exact(&mut bytes).await?;
            Ok(serde_json::from_slice::<Control>(&bytes[9..])?)
        });
        let Control::HelloComputer { protocol, token } = hello.await.context("no hello")?? else { anyhow::bail!("that isn't a computer") };
        let (read, write) = split(connection);
        let (sender, reader) = link::open(read, write);
        let print = self.listed_with(&token).await;
        // quiet: fails only when the daemon itself is ending
        let _ = self.0.hub.send(Event::Caller { print, protocol, sender, reader });
        Ok(())
    }

    /// Ends once every computer but this one was called, or the first round is over.
    async fn heard_from_all_but(&self, print: Option<&str>) {
        let heard =
            |other: &Computer| Some(other.cert.print.as_str()) == print || self.0.calls.borrow().get(&other.cert.print).is_some_and(|it| it.went.is_some());
        while !self.0.ready.get() && !self.0.group.borrow().others().iter().all(heard) {
            self.0.changed.notified().await;
        }
    }

    /// The print of the computer with this token, once the others would have said if it was removed.
    /// It wouldn't say so itself, and two that start together would wait for each other.
    pub(super) async fn listed_with(&self, token: &str) -> Option<String> {
        let print = self.0.group.borrow().who(token);
        self.heard_from_all_but(print.as_deref()).await;
        self.0.group.borrow().who(token)
    }

    /// Answers a computer that speaks as v0.5 does.
    async fn answer(&self, connection: Secure, from: IpAddr, stranger: Count) -> Result<()> {
        // quiet: it hung up, as above
        let Ok((wants_file, connection)) = wants_file(connection).await else { return Ok(()) };
        if wants_file {
            return Ok(self.keep_files(connection, stranger).await?);
        }
        // quiet: as above
        let Ok(mut asked) = Asked::open(connection).await else { return Ok(()) };
        let mut stranger = Some(stranger);
        let mut caller = Caller::Stranger(None);
        if !asked.token.is_empty() {
            caller = self.listed_with(&asked.token).await.map_or(caller, Caller::Listed);
        }
        // Counts it for as long as it may join
        let mut joining = None;
        loop {
            if !matches!(caller, Caller::Stranger(_)) && stranger.take().is_some() {
                asked.trust();
            }
            let Some(question) = asked.next(if stranger.is_some() { STRANGER } else { QUIET }).await? else { return Ok(()) };
            let answer = self.answer_one(&question.action, &question.with, &mut caller, from).await;
            match (&caller, &joining) {
                (Caller::Invited(_), None) => joining = Some(Count::one(self, |inner| &inner.joining)),
                (Caller::Stranger(_) | Caller::Listed(_), Some(_)) => joining = None,
                _ => {}
            }
            asked.answer(question, answer).await?;
        }
    }

    async fn answer_one(&self, action: &str, with: &Value, caller: &mut Caller, from: IpAddr) -> Result<Value> {
        let text = |name: &str| with[name].as_str().unwrap_or_default();
        if let Caller::Stranger(guess) = caller {
            match action {
                "auth:pair-begin" => {
                    let mut code = self.0.code.borrow_mut();
                    let (response, wait, made) = code.as_mut().ok_or(Trouble::NoCode)?.answer(text("request"), from)?;
                    *guess = Some(made);
                    return Ok(json!({ "response": response, "waitSeconds": wait.as_secs() }));
                }
                "auth:pair" => {
                    let guess = guess.take().ok_or(Trouble::OtherVersion)?;
                    let paired = Code::check(&mut self.0.code.borrow_mut(), guess, text("finish"))?;
                    *caller = Caller::Invited(paired);
                    self.tell_hub();
                    let mut facts = self.facts();
                    // v0.5 wants one to sign in with on this connection, which has done so already
                    facts["token"] = format!("pc_{}", random()?).into();
                    return Ok(facts);
                }
                _ => {
                    if let Some(print) = self.listed_with(text("token")).await {
                        *caller = Caller::Listed(print);
                    } else if let Some(removed) = self.0.group.borrow().removed(text("token")).filter(|_| action == "peer:sync") {
                        return Ok(json!({ "lines": [removed] }));
                    } else {
                        return Err(refused(UNAUTHORIZED, "Unauthorized. Authentication required."));
                    }
                }
            }
        }
        // It may have been removed since it signed in
        if let Caller::Listed(print) = caller
            && !self.has(print)
        {
            *caller = Caller::Stranger(None);
            return Err(refused(UNAUTHORIZED, "Unauthorized. Authentication required."));
        }
        match (action, &*caller) {
            ("auth:verify", _) => Ok(self.facts()),
            ("auth:revoke-self", _) => {
                if let Caller::Listed(print) = caller {
                    self.0.group.borrow_mut().stopped(print)?;
                    self.settle();
                }
                *caller = Caller::Stranger(None);
                Ok(json!({ "revoked": true }))
            }
            ("peer:group", _) => {
                let computers: Vec<Value> = self.others().iter().map(|other| json!({ "id": other.id, "name": other.name, "icon": other.icon })).collect();
                Ok(json!({ "computers": computers }))
            }
            ("peer:join", Caller::Invited(paired)) => {
                let cert = Cert::read(text("from"))?;
                let answer = self.0.group.borrow_mut().join(&cert, Handed::read(with["lines"].clone()), Some(from.to_canonical().to_string()), paired)?;
                self.settle();
                let name = self.find(|other| other.cert.print == cert.print).map_or_else(|| id_of(&cert.print), |other| other.name);
                let notice = (!is_let()).then(|| (&problem("connection.notLet")).into());
                self.set_adding(Some(Adding::Added { name, one_way: false, notice }));
                let mut said = json!({ "lines": answer.lines });
                if answer.fresh {
                    said["fresh"] = true.into();
                }
                Ok(said)
            }
            ("peer:sync", Caller::Listed(print)) => {
                let mut group = self.0.group.borrow_mut();
                group.vouch()?;
                group.seen(print, Some(from.to_canonical().to_string()))?;
                let changed = group.hear(print, Handed::read(with["lines"].clone()))?;
                let lines = serde_json::to_value(group.lines().values().collect::<Vec<_>>())?;
                drop(group);
                if changed {
                    self.settle();
                }
                self.is_there(print);
                Ok(json!({ "lines": lines }))
            }
            ("peer:call-back", Caller::Listed(print)) => Ok(match self.ask(print, "auth:verify", json!({})).await {
                Ok(_) => json!({ "reachable": true }),
                Err(error) => json!({ "reachable": false, "error": format!("{error:#}") }),
            }),
            ("system:info", Caller::Listed(_)) => {
                let mut about = serde_json::to_value(self.about_here())?;
                (about["service"], about["ip"]) = ("papercrane".into(), address().into());
                Ok(about)
            }
            ("ports:all", Caller::Listed(_)) => {
                let ports = self.ports()?;
                Ok(json!({ "claims": ports.held, "policy": policy(ports.refuse) }))
            }
            ("ports:policy-set", Caller::Listed(_)) => {
                let on = ["next-free", "refuse"].iter().position(|own| *own == text("policy")).context("that isn't a policy")? == 1;
                self.refuse_ports("", on).await?;
                Ok(json!({ "policy": policy(on) }))
            }
            ("peer:panels", Caller::Listed(_)) => {
                let theirs = serde_json::from_value(with["fingerprints"].clone())?;
                Ok(json!({ "differ": self.0.shared.borrow_mut().differing(&theirs)? }))
            }
            ("peer:panel", Caller::Listed(_)) => {
                let panel = text("panelId");
                self.take_values(panel, with["list"].clone())?;
                Ok(json!({ "list": self.0.shared.borrow_mut().list(panel)? }))
            }
            ("backup:location-secrets", Caller::Listed(_)) => {
                let (home, lines) = (self.0.home.clone(), self.locations());
                let id = text("locationId").to_string();
                tokio::task::spawn_blocking(move || crate::backups::lend(&home, lines, &id)).await?
            }
            ("backup:stored" | "backup:stored-folder" | "backup:stored-remove", Caller::Listed(_)) => self.about_files(action, with).await,
            _ => Err(refused("NOT_FOUND", "That computer's Paperboard is newer. Update Paperboard on this one.")),
        }
    }

    fn facts(&self) -> Value {
        let (group, here) = (self.0.group.borrow(), here());
        let local = here.hosts.iter().find(|host| host.ends_with(".local"));
        let identity = Identity { icon: group.icon(), ..OWN.clone() };
        let mut facts = serde_json::to_value(identity).unwrap_or_else(|_| json!({}));
        (facts["success"], facts["hostname"], facts["arch"]) = (true.into(), group.name().into(), arch().into());
        if let Some(local) = local {
            facts["mdnsName"] = local.as_str().into();
        }
        facts
    }
}

/// Counts something for as long as this lives.
pub(super) struct Count(Peers, fn(&Inner) -> &Cell<usize>);

impl Count {
    fn one(peers: &Peers, which: fn(&Inner) -> &Cell<usize>) -> Self {
        let count = which(&peers.0);
        count.set(count.get() + 1);
        Self(peers.clone(), which)
    }
}

impl Drop for Count {
    fn drop(&mut self) {
        let count = self.1(&self.0.0);
        count.set(count.get() - 1);
        self.0.close_unused();
    }
}

pub(super) fn refused(code: &str, why: &str) -> anyhow::Error {
    Refused { code: code.into(), why: why.into() }.into()
}

fn policy(refuse: bool) -> &'static str {
    if refuse { "refuse" } else { "next-free" }
}

/// As another computer says them.
fn ports_in(said: Value) -> Result<Ports> {
    Ok(Ports { refuse: said["policy"] == "refuse", held: serde_json::from_value(said["claims"].clone())? })
}

/// A Material Symbol, or v0.5's `emoji:` or `monogram:` with what to show.
fn is_symbol(icon: &str) -> bool {
    let is_name = |name: &str| !name.is_empty() && name.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_');
    let shown = icon.strip_prefix("emoji:").or_else(|| icon.strip_prefix("monogram:"));
    icon.len() <= 250 && shown.map_or_else(|| is_name(icon), |shown| !shown.is_empty() && !shown.contains(char::is_control))
}

/// `atlas.local`, `192.168.1.20:45465`, `[fe80::1]:45465` or `fe80::1`.
pub(super) fn place_in(address: &str) -> Option<(String, u16)> {
    let address = address.trim();
    let (host, port) = if let Some(rest) = address.strip_prefix('[') {
        let (host, port) = rest.split_once(']')?;
        (host, port.strip_prefix(':'))
    } else {
        match address.rsplit_once(':') {
            Some((host, port)) if !host.contains(':') => (host, Some(port)),
            _ => (address, None),
        }
    };
    let port = port.map_or(Some(PORT), |port| port.parse().ok().filter(|port| *port != 0))?;
    let fits = !host.is_empty() && host.len() <= 253 && host.chars().all(|c| c.is_alphanumeric() || "-_.:%".contains(c));
    fits.then(|| (host.into(), port))
}

/// At this address, or on every network this computer is on, over IPv6 and IPv4.
fn listen(host: Option<IpAddr>, port: u16) -> std::io::Result<StdListener> {
    let bind = |domain, address: SocketAddr| -> std::io::Result<StdListener> {
        let socket = Socket::new(domain, Type::STREAM, Some(Protocol::TCP))?;
        if domain == Domain::IPV6 {
            socket.set_only_v6(false)?;
        }
        // On Unix only: elsewhere it lets another program take the port as well
        #[cfg(unix)]
        socket.set_reuse_address(true)?;
        socket.set_nonblocking(true)?;
        socket.bind(&address.into())?;
        socket.listen(128)?;
        Ok(StdListener::from(socket))
    };
    if let Some(host) = host.filter(|host| !host.is_unspecified()) {
        return bind(if host.is_ipv4() { Domain::IPV4 } else { Domain::IPV6 }, (host, port).into());
    }
    let both = bind(Domain::IPV6, (std::net::Ipv6Addr::UNSPECIFIED, port).into());
    match both {
        Err(error) if error.kind() != std::io::ErrorKind::AddrInUse => bind(Domain::IPV4, (std::net::Ipv4Addr::UNSPECIFIED, port).into()),
        both => both,
    }
}
