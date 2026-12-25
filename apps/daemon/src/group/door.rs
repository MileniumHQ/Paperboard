//! The one place that signs, checks and works out what computers trust each other by. Nothing
//! outside it touches a key.
use std::{fmt, path::Path};

use anyhow::{Context, Result, ensure};
use base64::{
    Engine,
    prelude::{BASE64_STANDARD as BASE64, BASE64_URL_SAFE_NO_PAD as BASE64URL},
};
use hkdf::Hkdf;
use p256::{
    PublicKey, SecretKey,
    ecdsa::{
        Signature, SigningKey, VerifyingKey,
        signature::{Signer, Verifier},
    },
    pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey},
};
use paper::store;
use rcgen::{CertificateParams, DistinguishedName, DnType, KeyPair, PKCS_ECDSA_P256_SHA256, SanType, SerialNumber};
use rustls_pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, pem::PemObject};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// The name every computer's certificate has. Trust is in the certificate, never in a name.
pub const SERVER_NAME: &str = "paperboard-server";

/// A computer's certificate, with a P-256 key in it.
#[derive(Clone, PartialEq)]
pub struct Cert {
    pub pem: String,
    pub der: CertificateDer<'static>,
    /// SHA-256 of the certificate, in 64 hex characters. It names the computer everywhere.
    pub print: String,
    key: PublicKey,
}

impl fmt::Debug for Cert {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Cert({})", self.print)
    }
}

impl Cert {
    pub fn read(pem: &str) -> Result<Self> {
        let der = CertificateDer::from_pem_slice(pem.as_bytes()).context("not a certificate")?;
        Self::with(pem.into(), der)
    }

    pub fn from_der(der: &CertificateDer<'_>) -> Result<Self> {
        let text = BASE64.encode(der);
        let lines: Vec<&str> = text.as_bytes().chunks(64).filter_map(|line| str::from_utf8(line).ok()).collect();
        Self::with(format!("-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n", lines.join("\n")), der.clone().into_owned())
    }

    fn with(pem: String, der: CertificateDer<'static>) -> Result<Self> {
        let spki = webpki::EndEntityCert::try_from(&der)?.subject_public_key_info();
        let key = PublicKey::from_public_key_der(&spki).context("its key isn't P-256")?;
        let print = hex(&Sha256::digest(&der));
        Ok(Self { pem, der, print, key })
    }

    /// The print as v0.5 shows it and proves pairing codes with: capitals, two by two.
    pub fn fingerprint(&self) -> String {
        self.print.to_uppercase().as_bytes().chunks(2).map(|two| String::from_utf8_lossy(two)).collect::<Vec<_>>().join(":")
    }
}

/// This computer's key and certificate, made once. A new one would be a new computer to all others.
pub struct Identity {
    pub cert: Cert,
    key: SecretKey,
}

#[derive(Serialize, Deserialize)]
struct Kept {
    key: String,
    cert: String,
}

/// What two computers sign in to each other with.
pub struct Tokens {
    /// This computer's at the other.
    pub theirs: String,
    /// The other's at this one.
    pub ours: String,
}

impl Identity {
    /// Reads it, or makes one when there's none. One that can't be read is never replaced: every
    /// computer paired with this one trusts it.
    pub fn load(file: &Path) -> Result<Self> {
        let kept = match store::load(file).with_context(|| format!("can't read {}, which paired computers know this one by", file.display()))? {
            Some(kept) => kept,
            None => {
                let kept = make()?;
                store::save(file, &kept).with_context(|| format!("can't write {}", file.display()))?;
                kept
            }
        };
        let Kept { key: key_pem, cert } = kept;
        let cert = Cert::read(&cert).with_context(|| format!("{} is damaged", file.display()))?;
        let key = SecretKey::from_pkcs8_pem(&key_pem).map_err(|_| anyhow::anyhow!("{} has no key that can be read", file.display()))?;
        ensure!(key.public_key() == cert.key, "{} has a key that isn't its certificate's", file.display());
        Ok(Self { cert, key })
    }

    /// The key for this computer's side of TLS.
    pub(super) fn tls_key(&self) -> Result<PrivateKeyDer<'static>> {
        Ok(PrivatePkcs8KeyDer::from(self.key.to_pkcs8_der()?.as_bytes().to_vec()).into())
    }

    /// Both computers work these out by themselves, so no token is ever sent to be kept.
    pub fn tokens_with(&self, other: &Cert) -> Tokens {
        let secret = p256::ecdh::diffie_hellman(self.key.to_nonzero_scalar(), other.key.as_affine());
        let token = |from: &Cert, to: &Cert| {
            let mut bytes = [0; 24];
            let what = format!("paperboard computer token\n{}\n{}", from.print, to.print);
            Hkdf::<Sha256>::new(None, secret.raw_secret_bytes()).expand(what.as_bytes(), &mut bytes).expect("24 bytes are few");
            format!("pc_{}", hex(&bytes))
        };
        Tokens { theirs: token(&self.cert, other), ours: token(other, &self.cert) }
    }

    /// This computer's word that another is on its list, in this life of its line.
    pub fn vouch(&self, print: &str, life: u64) -> String {
        let signature: Signature = SigningKey::from(&self.key).sign(&vouched(print, life));
        BASE64URL.encode(signature.to_bytes())
    }
}

/// Whether the computer with this certificate vouched for another.
pub fn vouches(by: &Cert, print: &str, life: u64, signature: &str) -> bool {
    let signature = BASE64URL.decode(signature).ok().and_then(|bytes| Signature::from_slice(&bytes).ok());
    signature.is_some_and(|signature| VerifyingKey::from(&by.key).verify(&vouched(print, life), &signature).is_ok())
}

fn vouched(print: &str, life: u64) -> Vec<u8> {
    serde_json::to_vec(&("pb-vouch-v1", print, life)).expect("it is JSON")
}

/// Whether two secrets are the same, in the time it takes whatever they are. An empty one never is.
pub fn same(a: &str, b: &str) -> bool {
    !a.is_empty() && a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |differs, (a, b)| differs | (a ^ b)) == 0
}

/// Text nobody can guess.
pub fn random() -> Result<String> {
    let mut random = [0; 24];
    getrandom::fill(&mut random)?;
    Ok(hex(&random))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn make() -> Result<Kept> {
    let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)?;
    let mut about = CertificateParams::default();
    about.distinguished_name = DistinguishedName::new();
    about.distinguished_name.push(DnType::CommonName, "Paperboard Server");
    about.subject_alt_names = vec![SanType::DnsName(SERVER_NAME.try_into()?)];
    let mut serial = [0; 16];
    getrandom::fill(&mut serial)?;
    // Positive, and without a zero in front
    serial[0] = serial[0] & 0x7f | 1;
    about.serial_number = Some(SerialNumber::from_slice(&serial));
    let now = time::OffsetDateTime::now_utc();
    about.not_before = now - time::Duration::days(1);
    about.not_after = now + time::Duration::days(3650);
    let cert = about.self_signed(&key)?;
    Ok(Kept { key: key.serialize_pem(), cert: cert.pem() })
}
