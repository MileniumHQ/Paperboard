//! Builds the small libraries for Intel that programs load in a Mac's small Linux: `low/low.rs` and `low/curl.rs`.
use std::{env, path::Path, process::Command};

fn main() {
    println!("cargo::rerun-if-changed=low");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let into = env::var("OUT_DIR").expect("Cargo says where");
    for name in ["low", "curl"] {
        let mut rustc = Command::new(env::var("RUSTC").expect("Cargo says which"));
        rustc.args(["--edition", "2024", "--target", "x86_64-unknown-linux-gnu", "--crate-type", "cdylib"]);
        for own in ["panic=abort", "opt-level=2", "strip=symbols", "linker-flavor=ld.lld", "linker=rust-lld"] {
            rustc.args(["-C", own]);
        }
        let went = rustc.arg("-o").arg(Path::new(&into).join(name).with_extension("so")).arg(format!("low/{name}.rs")).status();
        assert!(went.is_ok_and(|went| went.success()), "{name}.rs isn't built. Its target comes with rust-toolchain.toml");
    }
}
