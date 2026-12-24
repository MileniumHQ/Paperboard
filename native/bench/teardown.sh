#!/usr/bin/env bash
# Stops the virtual desktop setup.sh started (by its own PID) and bins BENCH_ROOT.
set -euo pipefail
: "${BENCH_ROOT:?}"
[ -f "$BENCH_ROOT/kwin.pid" ] && kill "$(cat "$BENCH_ROOT/kwin.pid")" 2>/dev/null || true
sleep 1
# never bin a folder with something mounted inside it
if findmnt -rno TARGET | grep -q "^$BENCH_ROOT"; then echo "something is mounted under $BENCH_ROOT" >&2; exit 1; fi
# the trash can't take /var/tmp, so the folder moves under HOME first
stage=$(mktemp -d "$HOME/.cache/pb-baseline-done.XXXXXX")
mv "$BENCH_ROOT" "$stage/"
gio trash "$stage"
