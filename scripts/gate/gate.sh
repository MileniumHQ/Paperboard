#!/usr/bin/env bash
# Paperboard workspace gate: every part's suite and typechecks, the code
# check, and the changelog-existence backstop.
# Exits 0 only when everything passes; keeps going to report all failures.
#
# Usage: gate.sh [target...]
#   No target runs the whole gate. Named targets run only their own steps
#   plus the shared-library builds they consume. Targets:
#     rust           every crate, as Cargo's workspace has them: format, clippy,
#                    tests, and the panels' store listings
#     paperboard daemon drive gameserver home settings terminal
#                    clippy and tests of that program alone
#     web            the page that draws the panels in a browser: typecheck,
#                    build, tests
#     android        the Android app: clippy of what's built for Android,
#                    Android's lint, and the APK. It needs the Android SDK and
#                    NDK (see apps/android/build.ts), so the full gate skips it
#                    and CI runs it on its own
#     packages       shared library builds + packed external consumer check
#     paperapi       SDK: build, typecheck, tests
#     paperui        design system: build, tests, styling
#     release        @mileniumhq/release (release key, signed messages, package
#                    recipes, version order): typecheck, tests
#     npx            @mileniumhq/paperboard (npx launcher for the daemon):
#                    build, tests
#     paperdocs      docs site: production build with prerender
#     origami        registry service (+ worker tests)
#     library        the panel store page (tests + build)
#     arilink        short-link worker
#     panelapis      panel API proxy worker
#     issues         issue report worker and its dashboard
#     scripts        root scripts: typecheck, publisher tests, code check
#     global         repo-wide checks: changelogs, trust door, dated TODOs
#     platform       what npx does with the system, which CI runs on every
#                    release target. `npx` has it too, so the full gate skips it
#   TypeScript with code runs the code check (scripts/gate/check-solid.ts): the
#   mechanical Solid mistakes AGENTS.md's "Solid:" section names, and the house
#   rules that kept coming back (a catch that only logs, an effect without
#   on(), <For> fed fresh rows, fixed sleeps in tests).
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FAIL=0
TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/paperboard-gate-XXXXXX")"
export PAPERBOARD_DIR="$TEST_ROOT/data"
trap 'rm -rf "$TEST_ROOT"' EXIT

step() {
    local desc="$1"
    shift
    echo "--- gate: $desc"
    if "$@"; then
        echo "ok: $desc"
    else
        echo "FAIL: $desc" >&2
        FAIL=1
    fi
}

run_in() {
    local dir="$1"
    shift
    (cd "$dir" && "$@")
}

# ── target selection ─────────────────────────────────────────────────────────
# Every selectable target. The *-build names are prerequisites, not
# user-facing: they exist so a filtered run can pull in the shared library
# artifact a consumer needs without running that library's whole suite.
PROGRAMS="paperboard daemon drive gameserver home settings terminal"
KNOWN_TARGETS="global packages paperapi paperui release npx paperapi-build paperui-build web-build web android rust $PROGRAMS paperdocs origami library arilink panelapis issues scripts platform"

# Prerequisites per target, expanded transitively. What bundles the SDK or the
# design system needs their dist, and the daemon carries the page.
target_deps() {
    case "$1" in
        paperapi) echo "paperapi-build" ;;
        paperui) echo "paperui-build" ;;
        web-build | packages | paperdocs | library | issues) echo "paperapi-build paperui-build" ;;
        web | rust | daemon) echo "web-build" ;;
        *) echo "" ;;
    esac
}

is_known() {
    local t
    for t in $KNOWN_TARGETS; do
        [ "$t" = "$1" ] && return 0
    done
    return 1
}

TARGETS=("$@")
SELECTED=()
if [ "${#TARGETS[@]}" -gt 0 ]; then
    for t in "${TARGETS[@]}"; do
        if ! is_known "$t"; then
            echo "gate: unknown target \"$t\"" >&2
            echo "gate: known targets: $KNOWN_TARGETS" >&2
            exit 2
        fi
    done
    queue=("${TARGETS[@]}")
    while [ "${#queue[@]}" -gt 0 ]; do
        t="${queue[0]}"
        queue=("${queue[@]:1}")
        already=0
        if [ "${#SELECTED[@]}" -gt 0 ]; then
            for s in "${SELECTED[@]}"; do
                [ "$s" = "$t" ] && already=1 && break
            done
        fi
        [ "$already" -eq 1 ] && continue
        SELECTED+=("$t")
        for d in $(target_deps "$t"); do
            queue+=("$d")
        done
    done
    echo "--- gate: targets: ${SELECTED[*]}"
fi

# want <target>: is it in the selected set (or is this the full gate)?
want() {
    [ "${#SELECTED[@]}" -eq 0 ] && return 0
    local s
    for s in "${SELECTED[@]}"; do
        [ "$s" = "$1" ] && return 0
    done
    return 1
}

# gstep <target> <desc> <cmd...>: run a step only when its target is selected
gstep() {
    local target="$1"
    shift
    if want "$target"; then
        step "$@"
    fi
}

# ── shared library artifacts ─────────────────────────────────────────────────
# Test current shared artifacts, never whatever an earlier developer built.
# CI may restore a library's dist from a cache keyed by every file in the
# package plus the lockfile, and then names it in PAPERBOARD_GATE_PREBUILT.
# That's the same build of the same sources, so a consumer uses it as is. A
# run of the library's own target always builds it from scratch.
lib_build() {
    local name="$1"
    case " ${PAPERBOARD_GATE_PREBUILT:-} " in
        *" $name "*)
            if ! want "$name"; then
                echo "--- gate: $name build"
                if [ -f "$ROOT/packages/$name/dist/index.d.ts" ]; then
                    echo "ok: $name build (restored, built from these exact sources)"
                else
                    echo "FAIL: $name build: PAPERBOARD_GATE_PREBUILT names it, but packages/$name/dist has no build" >&2
                    FAIL=1
                fi
                return
            fi
            ;;
    esac
    step "$name build" run_in "$ROOT/packages/$name" bun run build
}
want paperapi-build && lib_build paperapi
want paperui-build && lib_build paperui
gstep packages "packed external consumers" bun "$ROOT/scripts/gate/check-package-artifacts.mjs"

# ── root dev scripts: typecheck, publisher release-math proofs, the browser
# test drivers, code check. The compiler is packages/paperui's, the
# same one check-solid.ts loads; the root package depends on none. ──────────
gstep scripts "root scripts typecheck" run_in "$ROOT" bun packages/paperui/node_modules/typescript/bin/tsc -p scripts/tsconfig.json
gstep scripts "root scripts tests" run_in "$ROOT" bun test --parallel scripts
gstep global "components for panels in TypeScript" run_in "$ROOT" bun scripts/dev/panel-types.ts --check
gstep scripts "root scripts code check" run_in "$ROOT" bun scripts/gate/check-solid.ts scripts

# ── the page, which the daemon carries, so it's built before that ───────────
gstep web-build "web build (with typecheck)" run_in "$ROOT/apps/web" bun run build
gstep web "web tests" run_in "$ROOT/apps/web" bun run test

# ── the Android app ─────────────────────────────────────────────────────────
# Only when named: most computers have no Android SDK
if [ "${#SELECTED[@]}" -gt 0 ]; then
    gstep android "android code check" run_in "$ROOT" bun scripts/gate/check-solid.ts apps/android
    gstep android "android build, lint and clippy" run_in "$ROOT" bun apps/android/build.ts --check
fi

# ── the Rust app, daemon, panels and what they share ────────────────────────
gstep rust "rust format" run_in "$ROOT" cargo fmt --all --check
gstep rust "rust clippy" run_in "$ROOT" cargo clippy --locked --workspace --all-targets --features daemon/page -- -D warnings
gstep rust "rust tests" run_in "$ROOT" cargo test --locked --workspace --no-fail-fast --features daemon/page
gstep rust "an update from a release's own feed" run_in "$ROOT/apps/daemon" bun test tests/update.test.ts
for panel in drive gameserver terminal; do
    gstep rust "$panel store listing" run_in "$ROOT" bun scripts/gate/check-store-listing.ts "panels/$panel"
done
# One program alone. The whole workspace had it already
if ! want rust; then
    for name in $PROGRAMS; do
        case "$name" in
            paperboard) crate="app" ;;
            home) crate="widgets" ;;
            *) crate="$name" ;;
        esac
        features=()
        [ "$name" = daemon ] && features=(--features daemon/page)
        gstep "$name" "$name clippy" run_in "$ROOT" cargo clippy --locked -p "$crate" --all-targets ${features[@]+"${features[@]}"} -- -D warnings
        gstep "$name" "$name tests" run_in "$ROOT" cargo test --locked --no-fail-fast -p "$crate" ${features[@]+"${features[@]}"}
        case "$name" in
            drive | gameserver | terminal)
                gstep "$name" "$name store listing" run_in "$ROOT" bun scripts/gate/check-store-listing.ts "panels/$name"
                ;;
        esac
    done
fi

# ── paperdocs: static site build (typecheck, site + docs prerender, alias files, shared 404) ──
gstep paperdocs "paperdocs build" run_in "$ROOT/apps/paperdocs" bun run build
gstep paperdocs "paperdocs code check" run_in "$ROOT" bun scripts/gate/check-solid.ts apps/paperdocs/src apps/paperdocs/scripts

# ── shared libraries ────────────────────────────────────────────────────────
gstep paperapi "paperapi typecheck" run_in "$ROOT/packages/paperapi" bunx tsc --noEmit
gstep paperapi "paperapi tests" run_in "$ROOT/packages/paperapi" bun run test
gstep paperapi "paperapi code check" run_in "$ROOT" bun scripts/gate/check-solid.ts packages/paperapi/src packages/paperapi/test
gstep paperapi "paperapi strings" run_in "$ROOT" bun scripts/gate/check-strings.ts packages/paperapi
gstep paperapi "paperapi trust door" run_in "$ROOT" bun scripts/gate/check-trust-door.ts
gstep paperui "paperui tests" run_in "$ROOT/packages/paperui" bun run test
gstep paperui "paperui styling invariant" bash "$ROOT/scripts/gate/check-paperui-styling.sh"
gstep paperui "paperui code check" run_in "$ROOT" bun scripts/gate/check-solid.ts packages/paperui/src
gstep paperui "paperui strings" run_in "$ROOT" bun scripts/gate/check-strings.ts packages/paperui
gstep release "release typecheck" run_in "$ROOT/packages/release" bunx tsc --noEmit
gstep release "release typecheck:tests" run_in "$ROOT/packages/release" bun run typecheck:tests
gstep release "release tests" run_in "$ROOT/packages/release" bun run test
gstep release "release code check" run_in "$ROOT" bun scripts/gate/check-solid.ts packages/release/src packages/release/test
gstep npx "npx typecheck:tests" run_in "$ROOT/packages/npx" bun run typecheck:tests
gstep npx "npx tests" run_in "$ROOT/packages/npx" bun run test
gstep npx "npx code check" run_in "$ROOT" bun scripts/gate/check-solid.ts packages/npx/src packages/npx/test

if [ "${#SELECTED[@]}" -gt 0 ] && ! want npx; then
    gstep platform "npx platform tests" run_in "$ROOT/packages/npx" bash -c "bun run build && bun test ./test/platform"
fi

# ── registry service: typecheck plus its worker suite (the library division
# has its own vitest suite below; `bun test ./test` scopes bun to the worker) ─
gstep origami "origami typecheck" run_in "$ROOT/services/origami" bun run typecheck
gstep origami "origami tests" run_in "$ROOT/services/origami" bun run test
gstep origami "origami code check" run_in "$ROOT" bun scripts/gate/check-solid.ts services/origami/src services/origami/test services/origami/scripts

# ── arilink: the pbd.lc short-link worker ───────────────────────────────────
gstep arilink "arilink typecheck" run_in "$ROOT/services/arilink" bun run typecheck
gstep arilink "arilink tests" run_in "$ROOT/services/arilink" bun run test
gstep arilink "arilink code check" run_in "$ROOT" bun scripts/gate/check-solid.ts services/arilink/src services/arilink/test

# ── panelapis: third-party API proxy worker ─────────────────────────────────
gstep panelapis "panelapis typecheck" run_in "$ROOT/services/panelapis" bun run typecheck
gstep panelapis "panelapis tests" run_in "$ROOT/services/panelapis" bun run test
gstep panelapis "panelapis code check" run_in "$ROOT" bun scripts/gate/check-solid.ts services/panelapis/src services/panelapis/test

# ── issues: the issues.ariapis.com worker and its dashboard ─────────────────
gstep issues "issues typecheck" run_in "$ROOT/services/issues" bun run typecheck
gstep issues "issues build" run_in "$ROOT/services/issues" bun run build
gstep issues "issues tests" run_in "$ROOT/services/issues" bun run test
gstep issues "issues code check" run_in "$ROOT" bun scripts/gate/check-solid.ts services/issues/src services/issues/test
gstep issues "issues styling" bash "$ROOT/scripts/gate/check-app-styling.sh" services/issues

# ── the panel library division of origami: browser-logic suite and the
# production build that static assets serve (typecheck rides origami's) ──────
gstep library "library tests" run_in "$ROOT/services/library" bun run test
gstep library "library build" run_in "$ROOT/services/library" bun run build
gstep library "library code check" run_in "$ROOT" bun scripts/gate/check-solid.ts services/library/src services/library/test
gstep library "library styling" bash "$ROOT/scripts/gate/check-app-styling.sh" services/library

# ── repo-wide checks (full gate, or `global`) ────────────────────────────────
if want global; then
    # changelog-existence gate: changelogs are suspended, zero CHANGELOG.md files
    echo "--- gate: changelog-existence"
    CHANGELOGS="$(find "$ROOT" -name 'CHANGELOG.md' -not -path '*/node_modules/*' -not -path '*/target/*' 2>/dev/null)"
    if [ -n "$CHANGELOGS" ]; then
        echo "FAIL: CHANGELOG.md files exist (changelogs suspended):" >&2
        echo "$CHANGELOGS" >&2
        FAIL=1
    else
        echo "ok: changelog-existence (zero CHANGELOG.md)"
    fi

    # trust door: Cloud data is signed and checked only by the signing door
    echo "--- gate: trust-door"
    if bun "$ROOT/scripts/gate/check-trust-door.ts"; then
        echo "ok: trust-door"
    else
        echo "FAIL: trust-door" >&2
        FAIL=1
    fi

    # deprecation-expiry gate: TODO(remove|deny after vX) must die on schedule
    echo "--- gate: todo-expiry"
    if bash "$ROOT/scripts/gate/check-todo-expiry.sh"; then
        echo "ok: todo-expiry"
    else
        echo "FAIL: todo-expiry" >&2
        FAIL=1
    fi
fi

if [ "$FAIL" -ne 0 ]; then
    echo "GATE FAILED" >&2
    exit 1
fi
echo "GATE GREEN"
