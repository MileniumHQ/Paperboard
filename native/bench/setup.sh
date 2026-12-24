#!/usr/bin/env bash
# Builds the production app, the panels and the standalone daemon, then prepares a
# throwaway root and a private virtual desktop. Never touches ~/.paperboard.
#   native/bench/setup.sh          # build + desktop
#   native/bench/setup.sh desktop  # desktop only (builds already there)
# Prints BENCH_ROOT; export it for the other scripts.
set -euo pipefail
REPO=$(cd "$(dirname "$0")/../.." && pwd)
ROOT=${BENCH_ROOT:-$(mktemp -d /var/tmp/pb-baseline.XXXXXX)}
mkdir -p "$ROOT"/{data,daemon-data,udd,home,cfg,xdg-data,cache,logs,files,packs,crane}
cd "$REPO"
if [ "${1:-}" != desktop ]; then
    bun install
    bun -e 'import {ensureElectron} from "./scripts/dev/ensureElectron"; import {dirname} from "path"; import {createRequire} from "module"; const r=createRequire(process.cwd()+"/apps/paperboard/package.json"); const p=r.resolve("electron/package.json"); ensureElectron(dirname(p), r(p).version)'
    bun run build:panels
    (cd apps/paperboard && env -u ELECTRON_RUN_AS_NODE bun run build:unpack &&
        env -u ELECTRON_RUN_AS_NODE bunx electron-builder --linux AppImage --x64 --publish never --prepackaged dist/linux-unpacked)
fi
PAPERBOARD_DIR="$ROOT/data" bun run link:panels
PAPERBOARD_DIR="$ROOT/daemon-data" bun run link:panels
bun -e 'import {craneCompileCommand} from "./scripts/build/supervisor"; const c=craneCompileCommand(process.argv[1]); const r=Bun.spawnSync(c.cmd,{cwd:c.cwd,stdio:["ignore","inherit","inherit"]}); process.exit(r.exitCode)' "$ROOT/crane/papercrane"

cat > "$ROOT/mapped.js" <<'JS'
workspace.windowAdded.connect(function (w) { print("PBMAP " + Date.now() + " " + w.pid + " " + w.frameGeometry.width + "x" + w.frameGeometry.height); });
JS
cat > "$ROOT/kwin.sh" <<KW
#!/bin/sh
export HOME=$ROOT/home XDG_CONFIG_HOME=$ROOT/cfg XDG_DATA_HOME=$ROOT/xdg-data XDG_CACHE_HOME=$ROOT/cache
unset DISPLAY WAYLAND_DISPLAY
export QT_LOGGING_RULES="kwin_scripting.debug=true" QT_FORCE_STDERR_LOGGING=1
exec dbus-run-session -- sh -c 'echo "\$DBUS_SESSION_BUS_ADDRESS" > $ROOT/dbus; echo \$\$ > $ROOT/kwin.pid; exec kwin_wayland --virtual --width 1440 --height 900 --socket pb-baseline-wl --no-lockscreen --no-global-shortcuts'
KW
chmod +x "$ROOT/kwin.sh"
setsid nohup "$ROOT/kwin.sh" > "$ROOT/logs/kwin.log" 2>&1 < /dev/null &
sleep 3
DBUS_SESSION_BUS_ADDRESS=$(cat "$ROOT/dbus") qdbus6 org.kde.KWin /Scripting loadScript "$ROOT/mapped.js" pbmap >/dev/null
DBUS_SESSION_BUS_ADDRESS=$(cat "$ROOT/dbus") qdbus6 org.kde.KWin /Scripting start
echo "export BENCH_ROOT=$ROOT"
