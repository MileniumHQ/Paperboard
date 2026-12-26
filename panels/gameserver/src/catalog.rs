//! What can be looked up for those who choose software: the versions there are, and modpacks.
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};

use anyhow::{Context, Error};
use paper::panel::Panel;
use tokio::{sync::mpsc, task::JoinSet, time::sleep};

use crate::{
    games::{self, Endpoints, PackRelease, Pending, Runs, Version},
    words::{Offer, Offers},
};

/// How long what was looked up is good for.
const FRESH: Duration = Duration::from_secs(600);
/// How long nothing may be typed before the library is asked.
const TYPING: Duration = Duration::from_millis(300);
/// How many of a library's are shown, how many more each time, and the most.
pub const SOME: u32 = 24;
pub const MANY: u32 = 96;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Query {
    Versions {
        game: String,
        software: String,
    },
    /// Those for this software.
    Packs {
        game: String,
        software: String,
        typed: String,
        many: u32,
    },
    Releases {
        game: String,
        project: String,
    },
}

#[derive(Clone)]
pub enum Answer {
    Versions(Vec<Version>),
    Packs(Offers),
    /// The newest first.
    Releases(Offer, Vec<PackRelease>),
}

impl Query {
    fn game(&self) -> &str {
        let (Self::Versions { game, .. } | Self::Packs { game, .. } | Self::Releases { game, .. }) = self;
        game
    }

    fn ask(&self, runs: &'static dyn Runs, endpoints: &Endpoints, lang: &str) -> Pending<Answer> {
        let endpoints = endpoints.clone();
        match self.clone() {
            Self::Versions { software, .. } => {
                let looking = runs.versions(&software, &endpoints);
                Box::pin(async move { Ok(Answer::Versions(looking.await?)) })
            }
            Self::Packs { software, typed, many, .. } => Box::pin(async move {
                if !typed.is_empty() {
                    sleep(TYPING).await;
                }
                Ok(Answer::Packs(runs.packs().context("it has no modpacks")?.find(&software, typed, many, endpoints).await?))
            }),
            Self::Releases { project, .. } => {
                let lang = lang.to_string();
                Box::pin(async move {
                    let (own, all) = runs.packs().context("it has no modpacks")?.releases(project, endpoints, lang).await?;
                    Ok(Answer::Releases(own, all))
                })
            }
        }
    }
}

struct Listing {
    asked: Instant,
    /// It ends when this goes.
    going: Option<JoinSet<()>>,
    found: Option<Result<Answer, Error>>,
}

pub struct Catalog {
    all: HashMap<Query, Listing>,
    news: mpsc::UnboundedSender<Found>,
}

pub struct Found(Query, Result<Answer, Error>);

impl Catalog {
    pub fn new(news: mpsc::UnboundedSender<Found>) -> Self {
        Self { all: HashMap::new(), news }
    }

    pub fn of(&self, query: &Query) -> Option<&Result<Answer, Error>> {
        self.all.get(query)?.found.as_ref()
    }

    /// Looks up what windows ask for, unless that's known. Each comes with the language of its window.
    pub fn want(&mut self, panel: &Panel, queries: impl Iterator<Item = (Query, String)>) {
        let mut wanted = HashSet::new();
        for (query, lang) in queries {
            wanted.insert(query.clone());
            let is_known = |own: &Listing| own.going.is_some() || own.asked.elapsed() < FRESH || matches!(own.found, Some(Err(_)));
            if self.all.get(&query).is_some_and(is_known) {
                continue;
            }
            let Some(runs) = games::find(query.game()).and_then(|game| game.runs) else { continue };
            let found = self.all.remove(&query).and_then(|own| own.found);
            let (news, looking) = (self.news.clone(), query.ask(runs, panel.endpoints(), &lang));
            let (mut going, own) = (JoinSet::new(), query.clone());
            going.spawn(async move {
                // quiet: fails only when this program is ending
                let _ = news.send(Found(own, looking.await));
            });
            self.all.insert(query, Listing { asked: Instant::now(), going: Some(going), found });
        }
        // Someone typed on, and so waits for something else
        self.all.retain(|query, own| !matches!(query, Query::Packs { .. }) || wanted.contains(query) || own.going.is_none() && own.asked.elapsed() < FRESH);
    }

    pub fn hear(&mut self, Found(query, went): Found) {
        if let Err(error) = &went {
            eprintln!("no answer to {query:?}: {error:#}");
        }
        let Some(own) = self.all.get_mut(&query) else { return };
        own.going = None;
        // Those that were known are still there
        if went.is_ok() || !matches!(own.found, Some(Ok(_))) {
            own.found = Some(went);
        }
    }

    /// What couldn't be looked up is tried again.
    pub fn forget_failures(&mut self) {
        self.all.retain(|_, own| !matches!(own.found, Some(Err(_))));
    }

    /// Where the pictures are of all that it has.
    pub fn icons(&self) -> impl Iterator<Item = &str> {
        let offers = self.all.values().filter_map(|own| own.found.as_ref()?.as_ref().ok()).flat_map(|own| match own {
            Answer::Versions(_) => &[],
            Answer::Packs(own) => &own.all[..],
            Answer::Releases(own, _) => std::slice::from_ref(own),
        });
        offers.map(|own| own.icon.as_str()).filter(|own| !own.is_empty())
    }
}
