#!/bin/sh
# Fetches everything the Blood app builds against, at pinned versions:
#   pkg/    Blood's own packages from the release tag, with patches/*.patch applied
#   .deps/  wgpu-native, which draws the window on Linux
# Safe to run again: it does nothing when the pins and patches haven't changed.
set -eu

BLOOD_VERSION=0.0.21
BLOOD_COMMIT=37743b769c9a
WGPU_VERSION=v29.0.1.1
WGPU_LINUX_X64=95a4d90c071005a98d03eab348beaa6b07e16eb00d1dcdb9f8348f75eb97ec5a

root=$(cd "$(dirname "$0")/.." && pwd)
deps="$root/.deps"
die() { printf 'setup: %s\n' "$*" >&2; exit 1; }

command -v "${BLOOD:-$HOME/.blood/bin/blood}" >/dev/null || die "install Blood $BLOOD_VERSION first (https://blood-lang.org)"
mkdir -p "$deps"

stamp=$(cat "$0" "$root"/patches/*.patch 2>/dev/null | sha256sum | cut -c1-64)
if [ "$(cat "$deps/stamp" 2>/dev/null || true)" = "$stamp" ]; then
  echo "setup: up to date"
  exit 0
fi

src="$deps/blood"
if [ ! -d "$src/.git" ]; then
  git clone --quiet --depth 1 --branch "v$BLOOD_VERSION" https://github.com/anomalyco/blood.git "$src"
else
  git -C "$src" fetch --quiet --depth 1 origin tag "v$BLOOD_VERSION"
fi
git -C "$src" checkout --quiet --force "v$BLOOD_VERSION"
got=$(git -C "$src" rev-parse --short=12 HEAD)
[ "$got" = "$BLOOD_COMMIT" ] || die "tag v$BLOOD_VERSION is $got, expected $BLOOD_COMMIT"

mkdir -p "$root/pkg"
rsync -a --delete "$src/pkg/" "$root/pkg/"
for patch in "$root"/patches/*.patch; do
  [ -e "$patch" ] || continue
  (cd "$root" && patch --quiet -p1 < "$patch") || die "$(basename "$patch") no longer applies"
done

case "$(uname -sm)" in
  "Linux x86_64")
    if [ ! -f "$deps/wgpu/lib/libwgpu_native.so" ]; then
      zip="$deps/wgpu.zip"
      curl -fsSL -o "$zip" "https://github.com/gfx-rs/wgpu-native/releases/download/$WGPU_VERSION/wgpu-linux-x86_64-release.zip"
      echo "$WGPU_LINUX_X64  $zip" | sha256sum --check --quiet || die "wgpu-native doesn't match its checksum"
      unzip -qo "$zip" -d "$deps/wgpu"
      rm -f "$zip"
    fi
    ;;
  *) echo "setup: wgpu-native isn't pinned for $(uname -sm) yet" >&2 ;;
esac

echo "$stamp" > "$deps/stamp"
echo "setup: ready"
