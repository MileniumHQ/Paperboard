//! What there is to know of a server's players while someone looks at them, and what's being done
//! about them.
use super::*;
use crate::{
    games::{Endpoints, Players, Vital},
    words::{Naming, Order, Player, Seen, Vitals, Who},
};

/// How often they're read again, which finds what nothing said, and how often it's asked how one is.
const AGAIN: Duration = Duration::from_secs(30);
const VITALS: Duration = Duration::from_secs(15);
/// How long a server may take to do something about one, and how often its files are looked at for it.
const ANSWER: Duration = Duration::from_secs(15);
const LEAVING: Duration = Duration::from_secs(60);
/// How long after someone left the server has surely written what they did.
const WRITTEN: Duration = Duration::from_secs(2);
const CHECK: Duration = Duration::from_millis(250);
/// How long what someone is called is good for, how many are asked for in one go, and how many of them at once.
const NAMED: Duration = Duration::from_secs(3600);
const NAMES: usize = 100;
const AT_ONCE: usize = 4;
/// The longest reason, in characters.
const WHY: usize = 200;

pub struct Known {
    all: Vec<Player>,
    trouble: Option<String>,
    naming: Result<Option<Naming>, String>,
    /// What they're called now, by their ID, and when that was asked. Files only have what they were called.
    names: HashMap<String, (Option<String>, Instant)>,
    naming_them: bool,
    read: Option<Instant>,
    reading: bool,
    /// Something is different by now.
    pub stale: bool,
    /// Something will be different by then.
    later: Option<Instant>,
    /// Whoever looks doesn't know all of it yet.
    pub news: bool,
    /// By name, in lower case, with when they were asked for.
    vitals: HashMap<String, (Instant, Vitals)>,
    waiting: Vec<Waiting>,
}

/// Something a running server was told to do.
struct Waiting {
    ticket: u64,
    order: Order,
    command: String,
    /// Whoever is to be forgotten has left.
    left: bool,
    /// What finds it in the server's files, or gives up. It ends when this goes.
    _watch: JoinSet<()>,
}

impl Default for Known {
    fn default() -> Self {
        Self {
            all: Vec::new(),
            trouble: None,
            naming: Ok(None),
            names: HashMap::new(),
            naming_them: false,
            read: None,
            reading: false,
            stale: false,
            later: None,
            news: false,
            vitals: HashMap::new(),
            waiting: Vec::new(),
        }
    }
}

impl Known {
    pub fn is_fresh(&self) -> bool {
        self.read.is_some() && !self.reading && !self.stale
    }
}

/// Whether the game calls the one with this name that, which can have more in it.
pub fn is_named(whose: &str, name: &str) -> bool {
    whose.split(|c: char| !c.is_ascii_alphanumeric() && !"_.+-".contains(c)).any(|part| part.eq_ignore_ascii_case(name))
}

impl Server {
    /// Does something about its players. Returns whether that's done by now. If it isn't, `answers`
    /// has this ticket once it is.
    pub fn order(&mut self, panel: &mut Panel, mut order: Order, ticket: u64) -> Result<bool> {
        let players = self.runs().context("no such game")?.players();
        let status = self.live.status;
        if !self.saved.is_set_up() || !matches!(status, Status::Online | Status::Offline) {
            bail!(self.word("players.wait", &[]));
        }
        if let Order::Kick { why, .. } | Order::Ban { why, .. } = &mut order {
            // A second line would be a second command
            *why = why.replace(char::is_control, " ").trim().chars().take(WHY).collect();
        }
        // Those who are only in its files have to be found there
        let writes = !self.runs().is_some_and(|runs| runs.has_commands())
            || match order {
                Order::Forget(_) => true,
                Order::Allow { on, .. } | Order::Operator { on, .. } => on && status == Status::Offline,
                Order::Ban { .. } => status == Status::Offline,
                _ => false,
            };
        let listed = matches!(order, Order::Allow { .. } | Order::Operator { .. });
        if let Some(why) = players.holds_back(&self.facts).filter(|_| listed) {
            bail!(self.word(why, &[]));
        }
        let gives = matches!(order, Order::Allow { on: true, .. } | Order::Operator { on: true, .. });
        let allows = matches!(order, Order::Allow { on: true, .. });
        // Its lists only have accounts
        let writes = writes || players.goes_by_ids() && matches!(order, Order::Ban { .. } | Order::Pardon(_) | Order::Operator { .. });
        let naming = if listed { self.naming()()? } else { None };
        if let Some(who) = order.who() {
            who.name = who.name.trim().into();
            if !players.is_name(&who.name) {
                let own = games::words(&self.lang, "players", &self.saved.game, "badName", &[]);
                bail!(own.unwrap_or_else(|| self.word("players.badName", &[])));
            }
            if gives && !players.is_account(&who.name, naming.as_ref()) {
                bail!(match &naming {
                    Some(own) => self.word("players.badNameCrossplay", &[("name", &who.name), ("prefix", &own.prefix)]),
                    None => self.word("players.badJavaName", &[("name", &who.name)]),
                });
            }
            // One of another edition who can't be found is told here, and not only in the console
            let crosses = allows && naming.as_ref().is_some_and(|own| own.gamertag(&who.name).is_some());
            if (writes || crosses) && who.id.is_empty() {
                let finding = players.find(self.folder.clone(), who.name.clone(), naming, panel.endpoints().clone(), self.lang.clone());
                let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
                tokio::spawn(async move {
                    let what = What::Found { ticket, order, who: finding.await };
                    // quiet: fails only when this program is ending
                    let _ = news.send(News { server, run, what }).await;
                });
                return Ok(false);
            }
        }
        if let Some(why) = players.refuses(&order) {
            bail!(self.word(why, &[]));
        }
        if status == Status::Offline && players.needs_server() && matches!(order, Order::Ban { .. } | Order::Pardon(_)) {
            bail!(self.word(&format!("players.{}.needsServer", self.saved.game), &[]));
        }
        if status == Status::Online {
            players.point(&self.live, &mut order);
        }
        let is_on = |who: &Who| self.live.players.iter().any(|name| who.is(name));
        let finds_all = !players.finds_only_those_on();
        match (&order, status) {
            (Order::Kick { who, .. }, Status::Online) if !finds_all && !is_on(who) => bail!(self.word("players.notOnline", &[("name", &who.name)])),
            (Order::Ban { who, .. }, Status::Online) if !finds_all && !is_on(who) => {}
            (Order::Kick { .. } | Order::Kill(_), Status::Offline) => bail!(self.word("errors.commandOffline", &[])),
            // It has nothing of them in mind that it could write again
            (Order::Forget(who), Status::Online) if !is_on(who) => {}
            (_, Status::Online) => {
                if let Some(command) = players.command(&self.its(), &order, naming.as_ref())? {
                    self.pass(players, order, &command, ticket);
                    return Ok(false);
                }
            }
            _ => {}
        }
        players.apply(&self.folder, &order, &self.lang)?;
        if status == Status::Online {
            players.tells(&order, &self.live).iter().for_each(|command| self.say_to_it(command));
        }
        self.known.stale = true;
        self.look(panel);
        Ok(true)
    }

    /// Has it send this one away who just joined, if they're banned and the game doesn't see to that.
    pub(super) fn turn_away(&mut self, runs: &'static dyn Runs, name: &str) {
        let its = Its { saved: &self.saved, folder: &self.folder, secrets: &self.secrets, lang: &self.lang };
        match runs.players().turns_away(&its, &self.live, name) {
            Ok(Some((command, says))) => {
                self.say_to_it(&command);
                self.console.add(ConsoleLineType::Warn, &says);
            }
            Ok(None) => {}
            Err(error) => self.console.add(ConsoleLineType::Error, &format!("{error:#}")),
        }
    }

    fn pass(&mut self, players: &'static dyn Players, order: Order, command: &str, ticket: u64) {
        self.say_to_it(command);
        // A plugin may say it in words of its own, so its files count too
        let (folder, asked) = (self.folder.clone(), order.clone());
        let late = self.word("players.noAnswer", &[]);
        let within = if matches!(order, Order::Forget(_)) { LEAVING } else { ANSWER };
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        let mut watch = JoinSet::new();
        watch.spawn(async move {
            let end = Instant::now() + within;
            let went = loop {
                sleep(CHECK).await;
                let (folder, order) = (folder.clone(), asked.clone());
                match spawn_blocking(move || players.is_so(&folder, &order)).await {
                    Ok(Ok(true)) => break Ok(()),
                    Ok(Ok(false)) => {}
                    Ok(Err(error)) => eprintln!("{server}'s lists can't be read: {error:#}"),
                    Err(error) => eprintln!("{server}'s lists can't be read: {error}"),
                }
                if Instant::now() > end {
                    break Err(late);
                }
            };
            // quiet: fails only when this program is ending
            let _ = news.send(News { server, run, what: What::Did { ticket, went } }).await;
        });
        self.known.waiting.push(Waiting { ticket, order, command: command.into(), left: false, _watch: watch });
    }

    pub(super) fn found(&mut self, panel: &mut Panel, ticket: u64, mut order: Order, found: Result<Who>) {
        let went = found.map_err(|error| explain(&error, &self.lang)).and_then(|found| {
            if let Some(who) = order.who() {
                *who = found;
            }
            self.order(panel, order, ticket).map_err(|error| format!("{error:#}"))
        });
        match went {
            Ok(true) => self.answers.push((ticket, Ok(Value::Null))),
            Ok(false) => {}
            Err(why) => self.answers.push((ticket, Err(why))),
        }
    }

    pub(super) fn did(&mut self, ticket: u64, went: Result<(), String>) {
        let Some(place) = self.known.waiting.iter().position(|own| own.ticket == ticket) else { return };
        self.known.waiting.remove(place);
        self.answers.push((ticket, went.map(|()| Value::Null)));
        (self.known.stale, self.unread) = (true, true);
    }

    /// The one it was told this for is known to be done, or not.
    pub(super) fn did_as_told(&mut self, command: &str, went: Result<(), String>) -> bool {
        let Some(ticket) = self.known.waiting.iter().find(|own| own.command == command).map(|own| own.ticket) else { return false };
        self.did(ticket, went);
        true
    }

    /// Whether a line answers something it was told to do.
    pub(super) fn answered(&mut self, runs: &'static dyn Runs, line: &str, said: &Said) {
        let players = runs.players();
        if matches!(said, Said::Left(_)) {
            self.known.later = Some(Instant::now() + WRITTEN);
        }
        let mut done = None;
        for own in &mut self.known.waiting {
            match (&own.order, said) {
                (Order::Forget(who), Said::Left(name)) if who.is(name) => {
                    // It writes what it has of them first
                    own.left = true;
                    self.write(runs.save());
                    return;
                }
                (Order::Forget(_), Said::Saved) if own.left => {
                    done = Some((own.ticket, players.apply(&self.folder, &own.order, &self.lang).map_err(|error| format!("{error:#}"))));
                }
                _ => done = players.answer(&own.order, line).map(|went| (own.ticket, went)),
            }
            if done.is_some() {
                break;
            }
        }
        if let Some((ticket, went)) = done {
            let refused = |why: String| self.word("players.refused", &[("reply", &why)]);
            self.did(ticket, went.map_err(refused));
        }
    }

    pub(super) fn vital(&mut self, whose: &str, what: Vital, value: f32) {
        let Some((_, own)) = self.known.vitals.iter_mut().find(|(name, _)| is_named(whose, name)) else { return };
        let place = match what {
            Vital::Health => &mut own.1.health,
            Vital::Food => &mut own.1.food,
            Vital::Level => &mut own.1.level,
            Vital::Progress => &mut own.1.progress,
        };
        self.known.news |= *place != Some(value);
        *place = Some(value);
    }

    pub(super) fn read_them(&mut self, went: Result<Vec<Player>>, naming: Result<Option<Naming>, String>) {
        let known = &mut self.known;
        known.naming = naming;
        (known.reading, known.read, known.news) = (false, Some(Instant::now()), true);
        match went {
            Ok(all) => (known.all, known.trouble) = (all, None),
            Err(error) => known.trouble = Some(format!("{error:#}")),
        }
        self.name_them();
    }

    /// Some were asked what they're called now.
    pub(super) fn named(&mut self, names: Vec<(String, Result<Option<String>>)>) {
        self.known.naming_them = false;
        let (mut lost, mut last) = (0, None);
        for (id, went) in names {
            let name = went.unwrap_or_else(|error| {
                (lost, last) = (lost + 1, Some(error));
                None
            });
            self.known.names.insert(id, (name, Instant::now()));
        }
        if let Some(error) = last {
            let why = explain(&error, &self.lang);
            self.say(ConsoleLineType::Error, "players.lookupsFailed", &[("count", &lost), ("error", &why)]);
        }
        self.name_them();
    }

    /// Whoever is on keeps the name that they joined with.
    fn name_them(&mut self) {
        for own in &mut self.known.all {
            if let Some((Some(name), _)) = self.known.names.get(&own.who.id)
                && own.who.name != *name
                && !self.live.players.iter().any(|name| own.who.is(name))
            {
                own.who.name.clone_from(name);
                self.known.news = true;
            }
        }
    }

    /// Asks what those are called whose names are too old, some at a time.
    fn ask_names(&mut self, players: &'static dyn Players, endpoints: &Endpoints) {
        if self.known.naming_them || self.known.read.is_none() {
            return;
        }
        let naming = self.known.naming.as_ref().ok().and_then(Option::as_ref);
        let is_old = |id: &&str| self.known.names.get(*id).is_none_or(|(_, at)| at.elapsed() >= NAMED);
        let ask = |id: &str| Some((id.to_string(), players.name(id, naming, endpoints)?));
        let mut asks: Vec<_> = self.first(usize::MAX).filter(is_old).filter_map(ask).take(NAMES).collect();
        if asks.is_empty() {
            return;
        }
        self.known.naming_them = true;
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        tokio::spawn(async move {
            let (mut going, mut names) = (JoinSet::new(), Vec::new());
            loop {
                while going.len() < AT_ONCE
                    && let Some((id, asking)) = asks.pop()
                {
                    going.spawn(async move { (id, asking.await) });
                }
                let Some(went) = going.join_next().await else { break };
                names.push(went.expect("it's never called off"));
            }
            // quiet: fails only when this program is ending
            let _ = news.send(News { server, run, what: What::Named(names) }).await;
        });
    }

    /// Finds out what those who look at this want to know. Returns when to do so again.
    pub fn watch(&mut self, looks: &[&Look], endpoints: &Endpoints) -> Option<Duration> {
        let players = self.runs().filter(|_| !looks.is_empty())?.players();
        self.ask_names(players, endpoints);
        let mut next = AGAIN;
        let naming = self.naming();
        let known = &mut self.known;
        if let Some(later) = known.later {
            match later.checked_duration_since(Instant::now()) {
                Some(left) => next = left,
                None => (known.stale, known.later) = (true, None),
            }
        }
        match known.read.map(|at| at.elapsed()) {
            _ if known.reading => {}
            Some(ago) if ago < AGAIN && !known.stale => next = next.min(AGAIN - ago),
            _ => {
                (known.reading, known.stale) = (true, false);
                let (folder, online) = (self.folder.clone(), self.live.players.clone());
                let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
                tokio::spawn(async move {
                    let read = move || {
                        let naming = naming().map_err(|error| format!("{error:#}"));
                        (players.read(&folder, &online, naming.as_ref().ok().and_then(Option::as_ref)), naming)
                    };
                    let (went, naming) = spawn_blocking(read).await.unwrap_or_else(|error| (Err(error.into()), Ok(None)));
                    // quiet: fails only when this program is ending
                    let _ = news.send(News { server, run, what: What::Read(went, naming) }).await;
                });
            }
        }
        let online = self.live.status == Status::Online;
        let names: Vec<String> = looks
            .iter()
            .filter_map(|look| if let Look::Player { name, .. } = look { Some(name.to_lowercase()) } else { None })
            .filter(|name| online && players.is_name(name) && self.live.players.iter().any(|own| own.eq_ignore_ascii_case(name)))
            .collect();
        known.vitals.retain(|name, _| names.contains(name));
        let mut asks = Vec::new();
        for name in names {
            let ago = known.vitals.get(&name).map(|(at, _)| at.elapsed());
            if let Some(ago) = ago.filter(|ago| *ago < VITALS) {
                next = next.min(VITALS - ago);
                continue;
            }
            next = next.min(VITALS);
            asks.extend(players.ask(self.saved.text("version"), &name));
            known.vitals.entry(name).or_insert_with(|| (Instant::now(), Vitals::default())).0 = Instant::now();
        }
        asks.iter().for_each(|ask| self.write(ask));
        Some(next)
    }

    /// Those whose faces are worth looking up first.
    pub fn first(&self, most: usize) -> impl Iterator<Item = &str> {
        let on = |player: &Player| self.live.players.iter().any(|name| player.who.is(name));
        let mut all: Vec<&Player> = self.known.all.iter().filter(|player| !player.who.id.is_empty()).collect();
        all.sort_by_cached_key(|player| Reverse((on(player), player.record.map(|own| own.played))));
        all.into_iter().take(most).map(|player| player.who.id.as_str())
    }

    /// `None` until it's known.
    pub fn seen(&self, look: &Look, images: &Images) -> Option<Seen> {
        match look {
            Look::Players { .. } => {
                self.known.read?;
                let faced = |own: &Player| Player { face: images.of(&own.who.id), faceless: images.lost(&own.who.id).map(String::from), ..own.clone() };
                let bots = self.runs().map(|runs| runs.players().bots(&self.live)).unwrap_or_default();
                let all = self.known.all.iter().map(faced).chain(bots).collect();
                Some(Seen::Players { all, trouble: self.known.trouble.clone(), naming: self.known.naming.clone() })
            }
            Look::Chat { .. } => Some(self.chat.seen()),
            Look::Options { .. } => self.seen_options(),
            Look::Measures { .. } => match &self.talk {
                Some(talk) => talk.measured.clone().map(Seen::Measures),
                None => Some(Seen::Measures(Err(self.word("blocks.errors.noMeasures", &[("game", &self.game.map(|own| own.name).unwrap_or_default())])))),
            },
            Look::Config { .. } => self.seen_configs(),
            Look::Crossplay { .. } => self.seen_crossplay(),
            Look::Worlds { .. } => self.seen_worlds(),
            Look::Levels { .. } => self.seen_levels(images),
            Look::Mods { .. } => self.seen_mods(),
            Look::Shop { .. } => self.seen_shop(look, images),
            Look::Logs { .. } => self.seen_logs(),
            Look::Map { .. } => self.seen_map(),
            Look::Places { .. } => Some(self.seen_places()),
            Look::Ground { .. } => self.seen_ground(images),
            Look::Rules { .. } => self.seen_rules(),
            Look::Addons { .. } | Look::Library { .. } | Look::Project { .. } | Look::Plan { .. } => self.seen_addons(look, |id| images.of(id)),
            Look::Steam { .. } => Some(self.steam.seen()),
            // `Own` looks these up, as they aren't only of servers that are here
            Look::Backups { .. } | Look::AllBackups { .. } => None,
            Look::Player { name, .. } => Some(Seen::Player(self.known.vitals.get(&name.to_lowercase()).map(|(_, own)| *own).unwrap_or_default())),
        }
    }

    /// It doesn't run anymore, so nothing it was told to do gets done.
    pub(super) fn give_up(&mut self) {
        let why = self.word("players.stopped", &[]);
        let players = self.runs().map(|own| own.players());
        // It may just not have been noticed yet that it was
        let is_done = |order: &Order| players.is_some_and(|own| own.is_so(&self.folder, order).unwrap_or(false));
        let (done, lost): (Vec<_>, Vec<_>) = self.known.waiting.drain(..).partition(|own| is_done(&own.order));
        self.answers.extend(done.into_iter().map(|own| (own.ticket, Ok(Value::Null))));
        let undrawn = self.undrawn();
        let asked = self.book.over().into_iter().chain(self.rack.over()).chain(undrawn);
        let tickets = lost.into_iter().map(|own| own.ticket).chain(asked).chain(self.savers.drain(..));
        self.answers.extend(tickets.map(|ticket| (ticket, Err(why.clone()))));
        self.known.stale = true;
    }
}
