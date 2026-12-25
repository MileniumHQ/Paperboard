//! A bucket at whoever answers like Amazon S3: Cloudflare R2, Backblaze B2, MinIO and many others.
use std::{net::IpAddr, path::Path};

use ::backups::{News, Shelf, Slice};
use hmac::{Hmac, KeyInit, Mac};
use jiff::Timestamp;
use paper::problem::{Problem, Result};
use reqwest::{Method, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    web::{Answer, Ask, Failed, Sends, Web},
    word,
};

/// A thousand files each. Part of a list is worse than none: backups would look lost.
const PAGES: usize = 200;
/// Files are sent without their sum, which would have to be made first. The connection is encrypted.
const UNSIGNED: &str = "UNSIGNED-PAYLOAD";
/// Where Amazon began, and what others take when they have no places.
const REGION: &str = "us-east-1";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bucket {
    /// The address of the service.
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    /// The folder in it, with a slash at its end. Empty when it's all of it.
    pub prefix: String,
    pub access_key_id: String,
    /// The bucket goes in the path, and not in front of the host.
    pub path_style: bool,
}

impl Bucket {
    pub fn at(&self) -> String {
        let host = Url::parse(&self.endpoint).ok().and_then(|url| url.host_str().map(str::to_string)).unwrap_or_default();
        format!("{host}/{}/{}", self.bucket, self.prefix).trim_end_matches('/').into()
    }
}

/// Makes sure that a bucket can be used, and finds out what few people know about theirs: where it is,
/// and how it's asked.
pub fn find(name: &str, mut bucket: Bucket, secret: &str) -> Result<Bucket> {
    if !bucket.endpoint.contains("://") {
        bucket.endpoint = format!("https://{}", bucket.endpoint);
    }
    let url = Url::parse(&bucket.endpoint).ok().filter(fetch::is_safe).ok_or_else(|| word("notSecure"))?;
    let host = url.host_str().unwrap_or_default().to_string();
    bucket.endpoint = url.origin().ascii_serialization();
    bucket.prefix = bucket.prefix.trim_start_matches('/').into();
    if !bucket.prefix.is_empty() && !bucket.prefix.ends_with('/') {
        bucket.prefix.push('/');
    }
    let is_told = !bucket.region.is_empty();
    if !is_told {
        // s3.eu-west-1.amazonaws.com, s3.us-west-004.backblazeb2.com
        let mut parts = host.split('.');
        let region = parts.next().filter(|first| *first == "s3").and(parts.next()).filter(|_| parts.count() == 2);
        bucket.region = region.unwrap_or(REGION).into();
    }
    // No name can go in front of a number
    let only_path = host == "localhost" || host.trim_matches(['[', ']']).parse::<IpAddr>().is_ok();
    let mut found = Err(Failed::from(word("notSecure")));
    for path_style in [false, true].into_iter().skip(only_path.into()) {
        bucket.path_style = path_style;
        found = Open::new(name.into(), bucket.clone(), secret.into())?.check();
        // It says where it is when it was asked as if it were elsewhere
        let elsewhere = match &found {
            Err(Failed::Refused { text, .. }) if !is_told => inside(text, "Region").next().filter(|region| *region != bucket.region),
            _ => None,
        };
        if let Some(region) = elsewhere {
            bucket.region = region;
            found = Open::new(name.into(), bucket.clone(), secret.into())?.check();
        }
        if found.is_ok() {
            return Ok(bucket);
        }
    }
    found.map(|()| bucket).map_err(Problem::from)
}

/// What's in each element of this name, in XML that has no others of that name around them.
pub fn inside<'a>(xml: &'a str, name: &str) -> impl Iterator<Item = String> + use<'a> {
    let (begin, end) = (format!("<{name}>"), format!("</{name}>"));
    let mut rest = xml;
    std::iter::from_fn(move || {
        let from = rest.find(&begin)? + begin.len();
        let length = rest[from..].find(&end)?;
        let text = &rest[from..from + length];
        rest = &rest[from + length + end.len()..];
        Some(
            [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&apos;", "'"), ("&#39;", "'"), ("&amp;", "&")]
                .iter()
                .fold(text.into(), |text: String, (from, to)| text.replace(from, to)),
        )
    })
}

/// As the signature wants it: only what's never special stays as it is.
fn encode(text: &str) -> String {
    text.bytes()
        .map(|byte| if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) { char::from(byte).to_string() } else { format!("%{byte:02X}") })
        .collect()
}

fn encode_path(path: &str) -> String {
    path.split('/').map(encode).collect::<Vec<_>>().join("/")
}

fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn keyed(key: &[u8], text: &str) -> Vec<u8> {
    let mut sum = Hmac::<Sha256>::new_from_slice(key).expect("any length is a key");
    sum.update(text.as_bytes());
    sum.finalize().into_bytes().to_vec()
}

/// A request before it's signed. All of it is encoded, and its query and headers are in order.
struct Unsigned<'a> {
    method: &'a str,
    path: &'a str,
    query: &'a str,
    headers: &'a [(&'static str, String)],
    /// The sum of what's sent.
    sum: &'a str,
    /// Such as `20261224T093000Z`.
    now: &'a str,
}

impl Unsigned<'_> {
    /// Version 4 of Amazon's signatures.
    fn sign(&self, bucket: &Bucket, secret: &str) -> String {
        let names = self.headers.iter().map(|(name, _)| *name).collect::<Vec<_>>().join(";");
        let headers: String = self.headers.iter().map(|(name, value)| format!("{name}:{value}\n")).collect();
        let request = [self.method, self.path, self.query, &headers, &names, self.sum].join("\n");
        let day = &self.now[..8];
        let scope = format!("{day}/{}/s3/aws4_request", bucket.region);
        let text = ["AWS4-HMAC-SHA256", self.now, &scope, &hex(Sha256::digest(request))].join("\n");
        let key = [day, &bucket.region, "s3", "aws4_request"].iter().fold(format!("AWS4{secret}").into_bytes(), |key, part| keyed(&key, part));
        format!("AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={names}, Signature={}", bucket.access_key_id, hex(keyed(&key, &text)))
    }
}

pub struct Open {
    web: Web,
    bucket: Bucket,
    secret: String,
    /// With the port, when it's not the usual one.
    host: String,
    /// What comes before a file's own path.
    root: String,
    scheme: String,
}

impl Open {
    pub fn new(name: String, bucket: Bucket, secret: String) -> Result<Self> {
        let url = Url::parse(&bucket.endpoint).ok().filter(fetch::is_safe).ok_or_else(|| word("notSecure"))?;
        let host = url.port().map_or_else(|| url.host_str().unwrap_or_default().into(), |port| format!("{}:{port}", url.host_str().unwrap_or_default()));
        let (host, root) = if bucket.path_style { (host, format!("/{}/", encode(&bucket.bucket))) } else { (format!("{}.{host}", bucket.bucket), "/".into()) };
        Ok(Self { web: Web(name), scheme: url.scheme().into(), bucket, secret, host, root })
    }

    fn ask(&self, method: Method, name: Option<&str>, mut query: Vec<(&str, String)>, from: Option<&Slice>, went: &mut News<'_>) -> Result<Answer<'_>, Failed> {
        query.sort();
        let query = query.iter().map(|(name, value)| format!("{}={}", encode(name), encode(value))).collect::<Vec<_>>().join("&");
        let path = format!("{}{}", self.root, name.map(|name| encode_path(&format!("{}{name}", self.bucket.prefix))).unwrap_or_default());
        let sum = if from.is_some() { UNSIGNED.into() } else { hex(Sha256::digest("")) };
        let now = Timestamp::now().strftime("%Y%m%dT%H%M%SZ").to_string();
        let mut headers = vec![("host", self.host.clone()), ("x-amz-content-sha256", sum.clone()), ("x-amz-date", now.clone())];
        if from.is_some() {
            headers.insert(0, ("content-type", "application/octet-stream".into()));
        }
        let signature =
            Unsigned { method: method.as_str(), path: &path, query: &query, headers: &headers, sum: &sum, now: &now }.sign(&self.bucket, &self.secret);
        headers.push(("authorization", signature));
        let url = format!("{}://{}{path}{}{query}", self.scheme, self.host, if query.is_empty() { "" } else { "?" });
        self.web.ask(&Ask { method, url, headers, sends: from.map_or(Sends::Nothing, Sends::File) }, went)
    }

    fn page(&self, start: &str, more: Vec<(&str, String)>) -> Result<String, Failed> {
        let query = [("list-type", "2".into()), ("prefix", format!("{}{start}", self.bucket.prefix))].into_iter().chain(more).collect();
        Ok(self.ask(Method::GET, None, query, None, &mut |_| Ok(()))?.text()?)
    }

    fn check(&self) -> Result<(), Failed> {
        self.page("", vec![("max-keys", "1".into())]).map(drop)
    }
}

impl Shelf for Open {
    fn list(&self, start: &str) -> Result<Vec<(String, u64)>> {
        let (mut files, mut more) = (Vec::new(), Vec::new());
        for _ in 0..PAGES {
            let page = self.page(start, more)?;
            for file in inside(&page, "Contents") {
                let one = |name| inside(&file, name).next().unwrap_or_default();
                if let (Some(name), Ok(size)) = (one("Key").strip_prefix(&self.bucket.prefix), one("Size").parse()) {
                    files.push((name.into(), size));
                }
            }
            match inside(&page, "NextContinuationToken").next() {
                Some(next) if inside(&page, "IsTruncated").next().as_deref() == Some("true") => more = vec![("continuation-token", next)],
                _ => return Ok(files),
            }
        }
        Err(word("tooMany").of(&self.web.0))
    }

    fn put(&self, name: &str, from: &Slice, went: &mut News<'_>) -> Result<()> {
        self.ask(Method::PUT, Some(name), Vec::new(), Some(from), went)?;
        Ok(())
    }

    fn get(&self, name: &str, into: &Path, most: u64, went: &mut News<'_>) -> Result<()> {
        match self.ask(Method::GET, Some(name), Vec::new(), None, &mut |_| Ok(())) {
            Ok(answer) => answer.save(into, most, went),
            Err(Failed::Refused { status: 404, .. }) => Err(Problem::gone()),
            Err(failed) => Err(failed.into()),
        }
    }

    fn remove(&self, name: &str) -> Result<()> {
        match self.ask(Method::DELETE, Some(name), Vec::new(), None, &mut |_| Ok(())) {
            Ok(_) | Err(Failed::Refused { status: 404, .. }) => Ok(()),
            Err(failed) => Err(failed.into()),
        }
    }

    /// A bucket holds as much as someone pays for.
    fn free(&self) -> Result<Option<u64>> {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two of the examples that Amazon has with its description of signatures.
    #[test]
    fn it_signs_as_amazon_does() {
        let bucket = Bucket { region: REGION.into(), access_key_id: "AKIAIOSFODNN7EXAMPLE".into(), ..Default::default() };
        let (now, sum) = ("20130524T000000Z", hex(Sha256::digest("")));
        let sign = |path: &str, query: &str, more: Option<(&'static str, String)>| {
            let mut headers = vec![("host", "examplebucket.s3.amazonaws.com".to_string()), ("x-amz-content-sha256", sum.clone()), ("x-amz-date", now.into())];
            headers.extend(more);
            headers.sort();
            let signed = Unsigned { method: "GET", path, query, headers: &headers, sum: &sum, now }.sign(&bucket, "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY");
            signed.rsplit_once('=').unwrap().1.to_string()
        };
        let range = Some(("range", "bytes=0-9".to_string()));
        assert_eq!(sign("/test.txt", "", range), "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
        assert_eq!(sign("/", "max-keys=2&prefix=J", None), "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
    }
}
