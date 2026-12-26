//! Connections between computers: TLS 1.3, where a computer is its certificate and names say
//! nothing. The computer that's called shows its own; the one that calls signs in with a token,
//! once it has seen that certificate.
use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::{Context, Result, anyhow, ensure};
use tokio::{
    net::{TcpStream, lookup_host},
    task::JoinSet,
    time::timeout,
};
use tokio_rustls::{
    TlsAcceptor, TlsConnector, TlsStream,
    rustls::{
        self, ClientConfig, DigitallySignedStruct, ServerConfig, SignatureScheme,
        client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
        crypto::{CryptoProvider, aws_lc_rs, verify_tls13_signature},
        pki_types::{CertificateDer, ServerName, UnixTime},
        version::TLS13,
    },
};

use super::door::{Cert, Identity, SERVER_NAME};

/// What a connection carries that isn't v0.5's: `paper`'s frames, as they are.
const FRAMES: &[u8] = b"paperboard-frames/1";
/// How long a computer has to answer.
pub const ANSWER: Duration = Duration::from_secs(10);

pub type Secure = TlsStream<TcpStream>;

/// The side that's called.
pub fn acceptor(identity: &Identity) -> Result<TlsAcceptor> {
    let config = ServerConfig::builder_with_provider(provider()).with_protocol_versions(&[&TLS13])?.with_no_client_auth();
    let mut config = config.with_single_cert(vec![identity.cert.der.clone()], identity.tls_key()?)?;
    config.alpn_protocols = vec![FRAMES.into(), b"http/1.1".into()];
    Ok(Arc::new(config).into())
}

/// Whether what follows is frames. v0.5 says nothing of the kind.
pub fn has_frames(connection: &Secure) -> bool {
    connection.get_ref().1.alpn_protocol() == Some(FRAMES)
}

/// Who may answer a call.
#[derive(Clone)]
pub enum Expected {
    This(Cert),
    /// Whoever is there. A pairing code then proves who it was.
    Anyone,
}

pub struct Called {
    pub connection: Secure,
    pub cert: Cert,
    pub host: String,
    pub port: u16,
}

impl Called {
    /// As it's written in a web address.
    pub fn address(&self) -> String {
        if self.host.contains(':') { format!("[{}]:{}", self.host, self.port) } else { format!("{}:{}", self.host, self.port) }
    }
}

/// Calls every place at once. The first that shows the right certificate stands.
pub async fn call(places: &[(String, u16)], expected: Expected, frames: bool) -> Result<Called> {
    let mut calls = JoinSet::new();
    for (host, port) in places.iter().cloned() {
        let expected = expected.clone();
        calls.spawn(async move {
            let called = timeout(ANSWER, one(&host, port, expected, frames)).await.unwrap_or_else(|_| Err(anyhow!("no answer")));
            called.with_context(|| format!("{host}, port {port}"))
        });
    }
    let mut failed = Vec::new();
    while let Some(called) = calls.join_next().await {
        match called? {
            Ok(called) => return Ok(called),
            Err(error) => failed.push(format!("{error:#}")),
        }
    }
    ensure!(!failed.is_empty(), "it has no known address");
    Err(anyhow!(failed.join("; ")))
}

pub(super) async fn one(host: &str, port: u16, expected: Expected, frames: bool) -> Result<Called> {
    let addresses: Vec<SocketAddr> = lookup_host((host, port)).await?.collect();
    let connection = TcpStream::connect(addresses.as_slice()).await?;
    connection.set_nodelay(true)?;
    let shown = Arc::new(Shown { expected, provider: provider(), cert: Mutex::new(None) });
    let config = ClientConfig::builder_with_provider(provider()).with_protocol_versions(&[&TLS13])?.dangerous();
    let mut config = config.with_custom_certificate_verifier(shown.clone()).with_no_client_auth();
    if frames {
        config.alpn_protocols = vec![FRAMES.into()];
    }
    let connection = TlsConnector::from(Arc::new(config)).connect(ServerName::try_from(SERVER_NAME)?, connection).await?;
    let cert = shown.cert.lock().ok().and_then(|mut cert| cert.take()).context("it showed no certificate")?;
    Ok(Called { connection: connection.into(), cert, host: host.into(), port })
}

fn provider() -> Arc<CryptoProvider> {
    aws_lc_rs::default_provider().into()
}

/// Takes only the certificate that's expected, and keeps the one it was shown.
#[derive(Debug)]
struct Shown {
    expected: Expected,
    provider: Arc<CryptoProvider>,
    cert: Mutex<Option<Cert>>,
}

impl std::fmt::Debug for Expected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::This(cert) => cert.fmt(f),
            Self::Anyone => f.write_str("Anyone"),
        }
    }
}

impl ServerCertVerifier for Shown {
    fn verify_server_cert(
        &self,
        cert: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let refused = |why: &str| rustls::Error::General(why.into());
        let shown = Cert::from_der(cert).map_err(|_| refused("its certificate isn't one of Paperboard's"))?;
        if let Expected::This(expected) = &self.expected
            && expected.der != shown.der
        {
            return Err(refused("another computer is there"));
        }
        *self.cert.lock().map_err(|_| refused("it can't be kept"))? = Some(shown);
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        Err(rustls::Error::General("only TLS 1.3".into()))
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, signed, &self.provider.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}
