# Status of the Rust rewrite

v0.6-exp, unreleased. Last checked 2026-12-23, on Linux only. How it's built is in
[docs/design.md](docs/design.md).

**In short:** one path works from end to end, in a native window and in a browser: Home, and the
Terminal panel. The other four panels, other computers and Cloud aren't started.

## Try it

```sh
./tools/try.sh       # the app
./tools/try.sh web   # prints an address for a browser on this computer
```

It keeps its data in `target/try`, or in `PAPERBOARD_DIR`. An installed Paperboard isn't touched.

Checks: `cargo test --workspace`, `cargo clippy --workspace --all-targets`, and `bun test` in `web`.

## Works

Tried by hand with real clicks and keys, in the app and in Chrome.

- **Daemon** (`papercrane`): starts panels when they're opened, passes messages on, starts a panel
  that crashed again when asked. A browser needs a pass, and a dropped connection goes on where it
  was.
- **Shells outlive what shows them**: they go on when the Terminal panel or the daemon crashes or
  restarts, with what they printed meanwhile. When the app started the daemon, they end 30 seconds
  after it's gone, so quitting and opening again right away loses nothing.
- **Home**: the panels, with their icons.
- **Terminal**: tabs on top or at the side, reordering, renaming, splits, find, menus, copy and
  paste with a question before several lines, links, mouse reporting, a question before closing a
  shell that's busy, and v0.5's tabs and settings read from where they are.
- **PaperUI** in Rust, as far as these need it, in light and dark. The web page uses
  `packages/paperui`.
- English, Spanish and French.

## Partly

- **Terminal**: missing against v0.5 are saved commands, Blocks bindings, tabs from other computers,
  the widget, jumping between prompts and Copy Last Output. Box-drawing lines come from the font, so they can have gaps.
- **The window**: the system draws its title bar, and it has no icon.
- **Phones**: the page fits, but a split stays side by side.
- **Toasts**: no time line, and they don't wait while the pointer is on them.
- **PaperUI in Rust**: only the components in `paper/src/component.rs`.

## Missing

- Drive, Blocks, Bot Creator and Game Server
- Other computers: TLS, pairing, sharing Home and settings; Cloud and its relay
- Keeping programs that don't have a terminal, such as game servers. Shells have it
- Going on with shells that v0.5 left running. Without it, they'd end up without a window
- Settings, themes, the library, installing and updating panels, widgets on Home
- Backups, secrets, the CLI's other commands, running as a service
- Noticing that a v0.5 daemon has the data folder open
- Windows: the daemon only has Unix sockets
- Packages, updates and CI

## Not tested

- macOS and Windows: nothing was ever built there
- Browsers other than Chrome, and real phones
- Shells other than bash
- Input methods for Chinese, Japanese and Korean, and screen readers
- Opening a link from the native terminal, and the app and a browser on one shell at once

## Measured

Release build, Linux, a virtual 1440×900 desktop. Memory is PSS, which counts shared pages once.

| | v0.6-exp | v0.5.0 |
|---|---|---|
| Launch to the first frame / window | 94 ms (90–106, 8 runs) | 466 ms (437–677, 12 runs) |
| Launch to Home with 5 panels | 168 ms (159–185, 8 runs) | 602 ms (550–784, 12 runs) |
| Memory at Home, app and daemon | 91 MB | being measured |
| Memory with a terminal, before and after printing 250 MB | 93 MB, 133 MB | being measured |
| Printing 50 MB with `cat` | 0.76 s (0.73–0.95, 5 runs) | being measured |
| CPU while idle | 0% at Home, 0.2% in a terminal | being measured |

- The two columns were timed by different scripts, so small differences between them mean nothing.
  The first row isn't the same moment either: v0.6 is timed to its first frame, v0.5 to its window
  being there.
- v0.6 does far less than v0.5 today. Its numbers will grow as the missing parts arrive.
- The memory and CPU numbers are from one run each.
- Four of the five panels on Home were copies of Terminal. Only the opened one ran.
