//! Builds the small library for Intel that programs load in a Mac's small Linux: `low/low.rs`.
use std::{env, path::Path, process::Command};

fn main() {
    println!("cargo::rerun-if-changed=low/low.rs");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let into = env::var("OUT_DIR").expect("Cargo says where");
    let mut rustc = Command::new(env::var("RUSTC").expect("Cargo says which"));
    rustc.args(["--edition", "2024", "--target", "x86_64-unknown-linux-gnu", "--crate-type", "cdylib"]);
    for own in ["panic=abort", "opt-level=2", "strip=symbols", "linker-flavor=ld.lld", "linker=rust-lld"] {
        rustc.args(["-C", own]);
    }
    let went = rustc.arg("-o").arg(Path::new(&into).join("low.so")).arg("low/low.rs").status();
    assert!(went.is_ok_and(|went| went.success()), "low.rs isn't built. Its target comes with rust-toolchain.toml");
}
