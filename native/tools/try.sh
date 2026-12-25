#!/usr/bin/env bash
# Builds and opens the app, or its page in a browser with `web`. It keeps its data in a folder of its
# own, away from an installed Paperboard: PAPERBOARD_DIR, or native/target/try.
set -euo pipefail
shopt -s nullglob
cd "$(dirname "$0")/.."
export PAPERBOARD_DIR="${PAPERBOARD_DIR:-$PWD/target/try}" PAPERBOARD_WEB="$PWD/web/dist"
# Without what makes a release small, which takes most of its time
CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 cargo build --release -p app -p daemon -p botcreator -p drive -p gameserver -p terminal
out="$PWD/target/release"
for manifest in panels/*/manifest.json; do
    panel="$(dirname "$manifest")"
    folder="$out/panels/$(sed -n 's/.*"id": *"\([^"]*\)".*/\1/p' "$manifest")"
    mkdir -p "$folder" "$PAPERBOARD_DIR"
    cp "$manifest" "$panel"/*.png "$folder/"
    ln -sf "$out/$(basename "$panel")" "$folder/"
done
if [ "${1:-}" != web ]; then exec "$out/paperboard"; fi
(cd web && bun run build)
"$out/papercrane" &
trap 'kill $!' EXIT
until address="$("$out/papercrane" web 2>/dev/null)"; do sleep 0.1; done
echo "$address"
wait
