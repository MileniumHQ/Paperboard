#!/usr/bin/env bash
# Stops the virtual desktop setup.sh started (by its own PID) and bins BENCH_ROOT.
set -euo pipefail
: "${BENCH_ROOT:?}"
[ -f "$BENCH_ROOT/kwin.pid" ] && kill "$(cat "$BENCH_ROOT/kwin.pid")" 2>/dev/null || true
sleep 1
gio trash "$BENCH_ROOT"
