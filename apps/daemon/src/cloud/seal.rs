//! Sealing bytes, so that only who has the key can read or change them.
use aws_lc_rs::{
    aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    hkdf::{HKDF_SHA256, Salt},
};

fn cipher(key: &[u8; 32]) -> LessSafeKey {
    LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).expect("32 bytes are a key"))
}

/// A key and `iv` are for one message only. `about` isn't sealed, but has to be the same to open it.
pub fn seal(key: &[u8; 32], iv: [u8; 12], about: &[u8], data: &mut Vec<u8>) {
    cipher(key).seal_in_place_append_tag(Nonce::assume_unique_for_key(iv), Aad::from(about), data).expect("it isn't too long");
}

pub fn open(key: &[u8; 32], iv: [u8; 12], about: &[u8], data: &mut Vec<u8>) -> Result<(), ()> {
    let length = cipher(key).open_in_place(Nonce::assume_unique_for_key(iv), Aad::from(about), data).map_err(|_| ())?.len();
    data.truncate(length);
    Ok(())
}

/// A key made from a secret.
pub fn stretch(secret: &[u8], salt: &[u8], what_for: &[u8]) -> [u8; 32] {
    let mut key = [0; 32];
    let made = Salt::new(HKDF_SHA256, salt).extract(secret);
    made.expand(&[what_for], &AES_256_GCM).and_then(|key_material| key_material.fill(&mut key)).expect("32 bytes are few");
    key
}
