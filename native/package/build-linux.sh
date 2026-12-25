#!/bin/bash
# Builds the programs for Linux, in PyPA's manylinux_2_28 image: they need no newer glibc than its 2.28 then, which
# RHEL 8, Debian 10 and Ubuntu 20.04 have. The repository is at /src, and what's built and downloaded stays in /target.
set -euo pipefail
dnf install -y -q libxkbcommon-devel libxkbcommon-x11-devel wayland-devel fontconfig-devel freetype-devel libxcb-devel cmake
export CARGO_HOME=/target/cargo RUSTUP_HOME=/target/rustup CARGO_TARGET_DIR=/target
export PATH="$CARGO_HOME/bin:$PATH"
command -v cargo >/dev/null || curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path
cd /src/native
cargo build "$@"
chown -R "$(stat -c %u:%g /src)" /target
