//! Services on the internet that keep backups: buckets, Google Drive and Dropbox.
mod bucket;
mod dropbox;
mod google;
mod sign_in;
mod web;

use std::{collections::BTreeMap, sync::LazyLock};

use backups::{Shelf, problem};
use paper::{
    lang::Strings,
    problem::{Problem, Result},
    strings,
};
use serde::{Deserialize, Serialize};

pub use bucket::Bucket;
pub use sign_in::{Client, SignedIn, Tab, sign_in};
pub use web::Sending;

use crate::{dropbox::Dropbox, google::Google};

static WORDS: LazyLock<Strings> = LazyLock::new(|| strings!("../lang"));

fn word(key: &'static str) -> Problem {
    Problem::new(&WORDS, key)
}

/// The folder at a service that everything goes in.
const FOLDER: &str = "Paperboard Backups";

/// Where they answer, by name. A person can have chosen another address.
pub type Hosts = BTreeMap<String, String>;

pub fn hosts() -> Hosts {
    let own = [
        ("google-accounts", "https://accounts.google.com"),
        ("google-sign-in", "https://oauth2.googleapis.com"),
        ("google-drive", "https://www.googleapis.com"),
        ("dropbox", "https://www.dropbox.com"),
        ("dropbox-api", "https://api.dropboxapi.com"),
        ("dropbox-files", "https://content.dropboxapi.com"),
    ];
    own.map(|(name, host)| (name.into(), host.into())).into()
}

/// What it takes to use a place, which only its computers know. By name, as v0.5 keeps them.
pub type Secrets = BTreeMap<String, String>;

/// A place, as every computer of a group knows it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Place {
    S3 { s3: Bucket },
    GDrive { drive: google::Folder },
    Dropbox { dropbox: dropbox::Account },
}

/// A service that someone signs in to with a browser.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Service {
    Google,
    Dropbox,
}

impl Service {
    pub const ALL: [Self; 2] = [Self::Google, Self::Dropbox];

    /// Of its places, as v0.5 has it.
    pub fn kind(self) -> &'static str {
        match self {
            Self::Google => "gdrive",
            Self::Dropbox => "dropbox",
        }
    }

    /// What people call it.
    pub fn name(self) -> &'static str {
        match self {
            Self::Google => "Google Drive",
            Self::Dropbox => "Dropbox",
        }
    }
}

impl Place {
    pub fn service(&self) -> Option<Service> {
        match self {
            Self::S3 { .. } => None,
            Self::GDrive { .. } => Some(Service::Google),
            Self::Dropbox { .. } => Some(Service::Dropbox),
        }
    }

    /// What it takes to use it.
    pub fn needs(&self) -> &'static [&'static str] {
        match self {
            Self::S3 { .. } => &["secret-key"],
            Self::GDrive { .. } => &["client-secret", "refresh-token"],
            Self::Dropbox { .. } => &["refresh-token"],
        }
    }

    /// `name` is what people call it.
    pub fn open(&self, name: &str, secrets: &Secrets, hosts: &Hosts) -> Result<Box<dyn Shelf>> {
        let name = name.to_string();
        Ok(match self {
            Self::S3 { s3 } => Box::new(bucket::Open::new(name, s3.clone(), secrets.get("secret-key").cloned().unwrap_or_default())?),
            Self::GDrive { drive } => Box::new(Google::new(name, drive.clone(), secrets, hosts)?),
            Self::Dropbox { dropbox } => Box::new(Dropbox::new(name, dropbox.clone(), secrets, hosts)?),
        })
    }

    /// A bucket, once these are right.
    pub fn bucket(name: &str, bucket: Bucket, secret: String) -> Result<(Self, Secrets)> {
        let s3 = bucket::find(name, bucket, &secret)?;
        Ok((Self::S3 { s3 }, [("secret-key".to_string(), secret)].into()))
    }

    /// What someone signed in to. When it's to `again`, it has to be the same as before.
    pub fn signed_in(name: &str, to: SignedIn, again: Option<&Self>, hosts: &Hosts) -> Result<(Self, Secrets)> {
        let SignedIn { service, client, token } = to;
        let mut secrets: Secrets = [("refresh-token".to_string(), token)].into();
        let place = match (service, again) {
            (Service::Google, again) => {
                secrets.insert("client-secret".into(), client.secret);
                let folder = match again {
                    Some(Self::GDrive { drive }) => drive.folder_id.clone(),
                    _ => String::new(),
                };
                let mut drive = google::Folder { client_id: client.id, folder_id: folder };
                let google = Google::new(name.into(), drive.clone(), &secrets, hosts)?;
                match again {
                    Some(_) => google.check()?,
                    None => drive.folder_id = google.own_folder()?,
                }
                Self::GDrive { drive }
            }
            (Service::Dropbox, again) => {
                let mut dropbox = dropbox::Account { client_id: client.id, account_id: String::new() };
                dropbox.account_id = Dropbox::new(name.into(), dropbox.clone(), &secrets, hosts)?.account()?;
                if let Some(Self::Dropbox { dropbox: was }) = again
                    && was.account_id != dropbox.account_id
                {
                    return Err(word("otherAccount").of(name));
                }
                Self::Dropbox { dropbox }
            }
        };
        Ok((place, secrets))
    }

    /// Whether files at both are the same ones.
    pub fn is_same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::S3 { s3: one }, Self::S3 { s3: other }) => (&one.endpoint, &one.bucket, &one.prefix) == (&other.endpoint, &other.bucket, &other.prefix),
            (Self::GDrive { drive: one }, Self::GDrive { drive: other }) => one.folder_id == other.folder_id,
            (Self::Dropbox { dropbox: one }, Self::Dropbox { dropbox: other }) => one.account_id == other.account_id,
            _ => false,
        }
    }

    /// Where exactly it is, in no language.
    pub fn at(&self) -> String {
        match self {
            Self::S3 { s3 } => s3.at(),
            Self::GDrive { .. } | Self::Dropbox { .. } => String::new(),
        }
    }
}

fn host<'a>(hosts: &'a Hosts, name: &str) -> Result<&'a str> {
    let host = hosts.get(name).ok_or_else(|| Problem::system(format!("no address for {name}")))?;
    if host.parse().is_ok_and(|url| fetch::is_safe(&url)) { Ok(host) } else { Err(problem("said").of(name).with("error", host)) }
}
