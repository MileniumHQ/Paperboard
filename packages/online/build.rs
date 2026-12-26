//! What Paperboard is known as at the services it signs in to. A build without it can't sign in to them.
use std::{env, fs};

/// Not in Git. Releases have it from the repository's secrets.
const KEPT: &str = "../../apps/paperboard/.env.local";

fn main() {
    let kept = fs::read_to_string(KEPT).unwrap_or_default();
    // One that isn't there counts as changed at every build
    if !kept.is_empty() {
        println!("cargo:rerun-if-changed={KEPT}");
    }
    println!("cargo:rerun-if-changed=build.rs");
    for name in ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "DROPBOX_CLIENT_ID"] {
        let long = format!("MAIN_VITE_{name}");
        println!("cargo:rerun-if-env-changed={long}");
        let from_file = || {
            kept.lines()
                .find_map(|line| line.trim().strip_prefix(&long)?.trim_start().strip_prefix('='))
                .map(|value| value.trim().trim_matches(['"', '\'']).into())
        };
        let value: String = env::var(&long).ok().or_else(from_file).unwrap_or_default();
        println!("cargo:rustc-env={name}={value}");
    }
}
