//! A server's world from above, and where in it whoever plays is.
use super::*;
use crate::{
    games::{Maps, Whereabouts},
    words::{Land, Seen, Spot},
};

/// How often it's seen whether there's more of it, or something else.
const AGAIN: Duration = Duration::from_secs(15);
/// How often everyone is asked for, and how long an answer to that may take.
const ASK: Duration = Duration::from_secs(2);
const ANSWERED: Duration = Duration::from_secs(10);

/// What one of its pictures is fetched by: `map/<server>/<part>/<x>.<y>/<version>`.
pub const FILE: &str = "map";

/// Which part of the world someone is in, and where in that, as far as it's known.
#[derive(Clone, Default, PartialEq)]
struct Stand {
    land: Option<String>,
    at: Option<(i32, i32)>,
}

#[derive(Default)]
pub struct Charts {
    lands: Vec<Land>,
    trouble: Option<String>,
    /// It has been read at all.
    known: bool,
    /// None for one that's old, whenever that was.
    read: Option<Instant>,
    reading: bool,
    asked: Option<Instant>,
    /// By the player's name.
    places: BTreeMap<String, Stand>,
}

impl Server {
    fn maps(&self) -> Option<&'static dyn Maps> {
        self.runs().filter(|_| self.saved.is_set_up())?.map(&self.facts.version)
    }

    /// The next one to look sees what there is by then.
    pub fn survey(&mut self) {
        self.charts.read = None;
    }

    /// Someone looks at which parts there are. Returns when to do so again.
    pub fn watch_map(&mut self) -> Option<Duration> {
        let maps = self.maps()?;
        if self.charts.reading {
            return None;
        }
        if let Some(ago) = self.charts.read.map(|at| at.elapsed()).filter(|ago| *ago < AGAIN) {
            return Some(AGAIN - ago);
        }
        self.charts.reading = true;
        let (folder, lang) = (self.folder.clone(), self.lang.clone());
        let (news, server, run) = (self.news.clone(), self.saved.id.clone(), self.run);
        tokio::spawn(async move {
            let went = spawn_blocking(move || maps.lands(&folder, &lang)).await.map_err(Error::from).flatten();
            // quiet: fails only when this program is ending
            let _ = news.send(News { server, run, what: What::Lands(went) }).await;
        });
        None
    }

    pub(super) fn surveyed(&mut self, went: Result<Vec<Land>>) {
        let own = &mut self.charts;
        let (lands, trouble) = match went {
            Ok(lands) => (lands, None),
            Err(error) => (std::mem::take(&mut own.lands), Some(format!("{error:#}"))),
        };
        self.known.news |= !own.known || (&lands, &trouble) != (&own.lands, &own.trouble);
        *own = Charts { lands, trouble, known: true, read: Some(Instant::now()), reading: false, ..std::mem::take(own) };
    }

    /// Someone looks at where everyone is. Returns when to do so again.
    pub fn watch_places(&mut self) -> Option<Duration> {
        let maps = self.maps()?;
        let online = if self.live.status == Status::Online { self.live.players.as_slice() } else { &[] };
        let before = self.charts.places.len();
        self.charts.places.retain(|name, _| online.contains(name));
        self.known.news |= before != self.charts.places.len();
        if online.is_empty() {
            return None;
        }
        if let Some(ago) = self.charts.asked.map(|at| at.elapsed()).filter(|ago| *ago < ASK) {
            return Some(ASK - ago);
        }
        self.charts.asked = Some(Instant::now());
        let players = self.runs()?.players();
        let asks: Vec<String> = online.iter().filter(|name| players.is_name(name)).flat_map(|name| maps.ask(name)).collect();
        asks.iter().for_each(|ask| self.write(ask));
        Some(ASK)
    }

    /// Returns whether that's an answer to what was asked here. Someone else can ask for the same.
    pub(super) fn is_at(&mut self, whose: &str, at: Whereabouts) -> bool {
        let Some(name) = self.live.players.iter().find(|name| is_named(whose, name)) else { return false };
        if self.charts.asked.is_none_or(|at| at.elapsed() > ANSWERED) {
            return false;
        }
        let own = self.charts.places.entry(name.clone()).or_default();
        let before = own.clone();
        match at {
            Whereabouts::In(land) => own.land = Some(land),
            Whereabouts::At(x, y) => own.at = Some((x, y)),
        }
        self.known.news |= *own != before;
        true
    }

    pub(super) fn seen_map(&self) -> Option<Seen> {
        let side = self.maps().filter(|_| self.charts.known)?.side();
        Some(Seen::Map { side, lands: self.charts.lands.clone(), trouble: self.charts.trouble.clone() })
    }

    pub(super) fn seen_places(&self) -> Seen {
        let spot = |(name, own): (&String, &Stand)| {
            let (land, (x, y)) = (own.land.clone()?, own.at?);
            Some(Spot { name: name.clone(), land, x, y })
        };
        Seen::Places(self.charts.places.iter().filter_map(spot).collect())
    }

    /// What makes one of its pictures, for which this is the rest of its name.
    pub fn picture_of(&self, path: &str, lang: &str) -> Option<impl FnOnce() -> Result<Option<Vec<u8>>> + Send + use<>> {
        let maps = self.maps()?;
        let mut parts = path.split('/');
        let (land, (x, y)) = (parts.next()?.to_string(), parts.next()?.split_once('.')?);
        let (x, y) = (x.parse().ok()?, y.parse().ok()?);
        let (folder, lang) = (self.folder.clone(), lang.to_string());
        Some(move || maps.paint(&folder, &land, x, y, &lang))
    }
}
