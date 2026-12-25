//! That Cloud's messages are only signed and checked in one place, and trust is only written in one.
use std::{fs, path::Path};

#[test]
fn only_the_door_signs_and_only_the_trust_store_writes() {
    let cloud = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../apps/daemon/src/cloud");
    for file in fs::read_dir(cloud).unwrap() {
        let path = file.unwrap().path();
        let (name, text) = (path.file_name().unwrap().to_string_lossy().into_owned(), fs::read_to_string(&path).unwrap());
        assert!(matches!(&*name, "door.rs" | "seal.rs") || !text.contains("aws_lc_rs"), "{name} signs or seals: that's for door.rs");
        for change in ["store::save", "change_cloud("] {
            assert!(name == "trust.rs" || !text.contains(change), "{name} changes what's trusted: that's for trust.rs");
        }
    }
}
