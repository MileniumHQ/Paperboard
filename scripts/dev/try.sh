#!/usr/bin/env bash
# Builds and opens the app, or its page in a browser with `web`. It keeps its data in a folder of its
# own, away from an installed Paperboard: PAPERBOARD_DIR, or target/try.
set -euo pipefail
shopt -s nullglob
cd "$(dirname "$0")/../.."
out="$PWD/target/release"
export PAPERBOARD_DIR="${PAPERBOARD_DIR:-$PWD/target/try}" PAPERBOARD_WEB="$PWD/apps/web/dist" PAPERBOARD_PANELS="$out/panels"
# Only Xcode has what makes a Mac's shaders ahead of time. Without it, the window makes them as it opens
shaders=()
if [ "$(uname)" = Darwin ] && ! xcrun --find metal >/dev/null 2>&1; then shaders=(--features gpui_platform/runtime_shaders); fi
# Without what makes a release small, which takes most of its time
CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 cargo build --release -p app -p daemon -p botcreator -p drive -p gameserver -p terminal ${shaders[@]+"${shaders[@]}"}
for manifest in panels/*/manifest.json; do
    panel="$(dirname "$manifest")"
    folder="$out/panels/$(sed -n 's/.*"id": *"\([^"]*\)".*/\1/p' "$manifest")"
    mkdir -p "$folder"
    cp "$manifest" "$panel"/*.png "$folder/"
    ln -sf "$out/$(basename "$panel")" "$folder/"
    # What macOS only lets a program do that's signed for it
    if [ "$(uname)" = Darwin ] && [ -f "$panel/entitlements.plist" ]; then codesign --force --sign - --entitlements "$panel/entitlements.plist" "$out/$(basename "$panel")"; fi
done
if [ "${1:-}" != web ]; then exec "$out/paperboard"; fi
for part in packages/paperapi packages/paperui apps/web; do (cd "$part" && bun run build); done
"$out/papercrane" &
trap 'kill $!' EXIT
until address="$("$out/papercrane" web 2>/dev/null)"; do sleep 0.1; done
echo "$address"
wait
