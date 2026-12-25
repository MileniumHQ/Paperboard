//! Noticing that v0.5's daemon runs on the same data folder, which only one may write to.
//! TODO(remove after v0.7)
pub mod programs;
pub mod restores;

use std::{fs, path::Path, time::Duration};

use futures_util::StreamExt;
use hmac::{Hmac, KeyInit, Mac};
use serde::Deserialize;
use sha2::Sha256;
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{client_async, tungstenite::client::IntoClientRequest};

use crate::group::hex;

const ANSWER: Duration = Duration::from_secs(3);

/// `local/crane.json`, which v0.5's daemon leaves behind when it's killed.
#[derive(Deserialize)]
struct Crane {
    port: u16,
    /// None when that daemon asks nobody who they are, and can't prove who it is either.
    token: Option<String>,
}

#[derive(Deserialize)]
struct Proof {
    proof: String,
}

/// Whether the one that wrote `crane.json` still answers, and not another program on its port.
pub async fn is_running(home: &Path) -> bool {
    // quiet: no file, or one that isn't right, is from no daemon that runs
    let Some(crane) = fs::read(home.join("local/crane.json")).ok().and_then(|bytes| serde_json::from_slice::<Crane>(&bytes).ok()) else { return false };
    // quiet: neither is one that doesn't answer
    timeout(ANSWER, proves_itself(&crane)).await.ok().flatten().unwrap_or(false)
}

async fn proves_itself(crane: &Crane) -> Option<bool> {
    let connection = TcpStream::connect(("127.0.0.1", crane.port)).await.ok()?;
    let Some(token) = &crane.token else { return Some(true) };
    let mut random = [0; 32];
    getrandom::fill(&mut random).ok()?;
    let challenge = hex(&random);
    let mut request = format!("ws://127.0.0.1:{}/", crane.port).into_client_request().ok()?;
    request.headers_mut().insert("x-papercrane-challenge", challenge.parse().ok()?);
    let (mut socket, _) = client_async(request, connection).await.ok()?;
    let first = socket.next().await?.ok()?.into_text().ok()?;
    let proof: Proof = serde_json::from_str(&first).ok()?;
    let mut mac = Hmac::<Sha256>::new_from_slice(token.as_bytes()).ok()?;
    mac.update(format!("papercrane-local-proof-v1\n{challenge}").as_bytes());
    Some(hex(&mac.finalize().into_bytes()) == proof.proof)
}
