//! What can be set about a server.
use serde_json::{Map, Value, json};

/// `options.<game>.<id>` has its `name`, and what it's `about` where that needs saying.
#[derive(Clone, Copy, Debug)]
pub struct Field {
    pub id: &'static str,
    pub page: Page,
    pub kind: Kind,
    /// What it's listed under there, after those under nothing. `options.<game>.sections.<id>` has its `title`, and what
    /// that's `about`.
    pub section: &'static str,
}

/// Where one is set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Options,
    /// Few people need these.
    Advanced,
    /// How a world is made, so only that of a new one can be chosen.
    NewWorld,
    /// They're about something that's among the add-ons.
    Addons,
    /// It's chosen where the server is shown.
    Overview,
}

/// `usual` is what the game takes when nothing is set.
#[derive(Clone, Copy, Debug)]
pub enum Kind {
    Switch {
        usual: bool,
    },
    Number {
        least: i64,
        most: i64,
        usual: i64,
    },
    /// One that's typed, and can have decimals.
    Decimal {
        least: f64,
        most: f64,
        usual: f64,
    },
    /// Its words have a `format`, such as `{value} GB`.
    Slider {
        least: f64,
        most: f64,
        step: f64,
        marks: &'static [f64],
        usual: f64,
    },
    /// Each has a name among its words.
    Pick {
        of: &'static [&'static str],
        usual: &'static str,
    },
    Text {
        usual: &'static str,
        /// It can be nothing.
        optional: bool,
        /// How many letters it can have.
        longest: usize,
    },
    /// Its value is only whether it's set. What it's kept as is the server's ID, a hyphen and this.
    Secret {
        name: &'static str,
    },
    /// What it says in the game's list. That's set where it's shown.
    Message,
}

impl Field {
    /// How it's set in these, where it's kept by its ID.
    pub fn value(&self, settings: &Map<String, Value>) -> Value {
        settings.get(self.id).map_or_else(|| self.kind.usual(), |own| self.kind.fit(own).unwrap_or_else(|| own.clone()))
    }
}

impl Kind {
    pub fn usual(&self) -> Value {
        match *self {
            Self::Switch { usual } => json!(usual),
            Self::Number { usual, .. } => json!(usual),
            Self::Decimal { usual, .. } | Self::Slider { usual, .. } => json!(usual),
            Self::Pick { usual, .. } => json!(usual),
            Self::Text { usual, .. } => json!(usual),
            Self::Message => json!(""),
            Self::Secret { .. } => json!(false),
        }
    }

    /// `given` the way this is kept, or `None` when it can't be that. Text counts as what it says.
    pub fn fit(&self, given: &Value) -> Option<Value> {
        let text = text(given);
        let text = text.trim();
        match *self {
            Self::Switch { .. } => text.to_ascii_lowercase().parse().ok().map(Value::Bool),
            Self::Number { least, most, .. } => text.parse().ok().filter(|own| (least..=most).contains(own)).map(|own: i64| json!(own)),
            Self::Decimal { least, most, .. } => text.parse().ok().filter(|own: &f64| (least..=most).contains(own)).map(|own| json!(own)),
            Self::Slider { least, most, step, .. } => {
                let fits = |own: &f64| (least..=most).contains(own) && (((own - least) / step).round() * step + least - own).abs() < step / 100.;
                text.parse().ok().filter(fits).map(|own: f64| json!(own))
            }
            Self::Pick { of, .. } => of.iter().find(|own| **own == text).map(|own| json!(own)),
            Self::Text { optional, longest, .. } => {
                let fits = (optional || !text.is_empty()) && text.chars().count() <= longest && !text.contains(char::is_control);
                fits.then(|| json!(text))
            }
            // Nothing takes it away
            Self::Secret { .. } => {
                let own = given.as_str().unwrap_or_default();
                (own.len() < 4096 && !own.contains(char::is_control)).then(|| json!(own))
            }
            Self::Message => given.as_str().filter(|own| own.len() < 4096).map(|own| json!(own)),
        }
    }
}

/// How a value is written in a file.
pub fn text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        // Whole ones have no decimals this way
        Value::Number(number) if number.is_f64() => number.as_f64().unwrap_or_default().to_string(),
        other => other.to_string(),
    }
}
