# Baseline: Paperboard v0.5.0

Performance of today's Paperboard (Electron app, daemon, Go supervisor and five
panels), measured on 2026-12-23 at commit `046f7b07e`, to compare a rewrite
against. The scripts were in `native/bench` until `47f899695`, since they measure v0.5 itself.

## Setup

| | |
| --- | --- |
| Machine | Ryzen 5 7600 (6 cores, 12 threads), 30 GiB RAM, Radeon RX 7800 XT, Samsung 990 EVO Plus NVMe (btrfs) |
| OS | Arch Linux, kernel 7.3.8 |
| Toolchain | Bun 1.4.5, Go 1.27.4, Electron 45.3.4 |
| Build | production: `electron-builder` directory output (`linux-unpacked`), panels built with `build:panels`, daemon compiled with `bun build --compile` |
| Display | private `kwin_wayland --virtual` desktop at 1440×900, 60 Hz; the app's window is 1100×720; GPU compositing and rasterisation on |
| Data | throwaway `PAPERBOARD_DIR`, `HOME` and `--user-data-dir`; the five panels linked from the source tree |
| Cache | OS file cache warm (a discarded warm-up run comes first in the timings) |

Other work (Rust compiles, renders) ran on the machine at times. Each result
gives the 1-minute load average it was measured at, and noisy series were run
again.

The desktop app runs its daemon inside Electron's main process, on Node. The
standalone daemon is a Bun binary. Both are measured, and they are not the same
process.

## 1. Cold start

Time from spawning the app's process. "Window mapped" is KWin's `windowAdded`
for that PID. "Home usable" is when Home's page lists all five panels, seen by
a `MutationObserver` attached over CDP (attached in time in every run).

| Milestone | Median | Min | Max | Runs | Load |
| --- | --- | --- | --- | --- | --- |
| First window mapped | 451 ms | 429 ms | 572 ms | 12 | 1.0 to 2.4 |
| Home lists 5 panels | 570 ms | 539 ms | 688 ms | 12 | 1.0 to 2.4 |

An earlier series at load about 3 gave 466 ms and 602 ms.

## 2. Standalone daemon start

Time from spawning `papercrane serve --headless` on a loopback port to the first
accepted TCP connection (the port is read from its "Listening on" line). Panel
services start after that and are not included.

| State | Median | Min | Max | Runs | Load |
| --- | --- | --- | --- | --- | --- |
| 5 panels installed | 105 ms | 93 ms | 108 ms | 15 | 1.0 to 1.9 |
| No panels | 101 ms | 86 ms | 107 ms | 15 | 1.3 to 1.9 |

## 3. Idle memory and CPU

PSS from `/proc/<pid>/smaps_rollup`, taken 60 s after the screen appeared, in
MiB. CPU is `utime + stime` over the following 60 s, as a percentage of one
core. Median of 3 rounds; totals moved by less than 10 MiB between rounds.

| Process | App on Home | App with Terminal open | Standalone daemon |
| --- | --- | --- | --- |
| Electron main, with the embedded daemon | 118.1 | 105.1 | |
| Renderer(s) | 82.8 | 129.4 (2) | |
| GPU process | 51.8 | 51.7 | |
| Zygotes (3) | 22.0 | 20.0 | |
| Network utility | 20.7 | 20.3 | |
| Daemon | | | 45.4 |
| Blocks service | 33.4 | 32.8 | 29.8 |
| Bot Creator service | 36.3 | 35.6 | 34.3 |
| Drive service | 36.0 | 35.5 | 33.6 |
| Game Server service | 40.1 | 39.3 | 38.8 |
| Terminal service | 34.5 | 34.2 | 30.1 |
| Supervisor (one shell) | | 9.0 | |
| The shell (`bash`) | | 1.2 | |
| **Total PSS** | **475** | **514** | **212** |
| **Idle CPU** | **3.3 %** (2.7 main, 0.5 renderer) | **0.15 %** | **0.2 %** |
| Load | 0.1 to 1.3 | 0.3 to 2.2 | 1.9 to 14.7 |

The desktop app has no separate daemon process, so its daemon cannot be split
from Electron main.

## 4. Install size

| Item | Bytes | |
| --- | --- | --- |
| Unpacked app (`linux-unpacked`) | 337,756,505 | 338 MB |
| of which `app.asar` | 45,784,620 | 46 MB |
| AppImage | 148,164,739 | 148 MB |
| Supervisor binary (linux-x64) | 3,956,896 | 4.0 MB |
| Standalone daemon binary | 96,808,048 | 97 MB (41 MB with `gzip -9`) |

Panels are not part of the app; each is installed from the library. Packaged as
publishing does it (`manifest.json`, `dist/`, `branding/` in a `.tar.gz`):

| Panel | Unpacked | Package |
| --- | --- | --- |
| Blocks | 10.5 MB | 4.6 MB |
| Bot Creator | 15.7 MB | 6.4 MB |
| Drive | 31.2 MB | 11.7 MB |
| Game Server | 15.2 MB | 6.4 MB |
| Terminal | 9.8 MB | 4.3 MB |

## 5. Terminal

`bash` with Paperboard's shell integration and an empty `HOME`. Times end two
animation frames after the text is in the terminal's DOM (xterm's DOM
renderer). "First open" is from clicking Terminal's tile on a freshly started
app, so it includes loading the panel and starting the supervisor.

| Measurement | Median | Min | Max | Runs | Load |
| --- | --- | --- | --- | --- | --- |
| First open to prompt | 284 ms | 240 ms | 325 ms | 12 | 0.9 to 1.2 |
| New tab to prompt | 97 ms | 95 ms | 115 ms | 12 | 0.9 to 1.1 |
| `cat` 20 MiB, Enter to last line | 658 ms (32 MB/s) | 609 ms | 969 ms | 12 | 0.6 to 1.2 |
| `cat` 50 MiB, completed runs only | 1,765 ms (30 MB/s) | 1,599 ms | 1,949 ms | 7 of 20 | 0.4 to 1.7 |

A first-open series at load 5 to 10 ranged from 227 to 689 ms (median 428 ms).

### Bug: large output is cut off

**In 13 of 20 runs of `cat` on the 50 MiB file, the file's last line never
reached the screen.** The shell's next prompt appeared, with a stretch of the
output missing before it. A run counts as cut when the last line isn't shown
within 20 s; completed runs take under 2 s. All 12 runs at 20 MiB were whole.

The cause was not traced. Two places that give up on a slow reader are worth
checking first: the supervisor's 64 MiB per-client queue
(`apps/daemon/supervisor/buffers.go`) and the daemon's 32 MiB WebSocket bound
(`apps/daemon/src/server/wsFrames.ts`). A rewrite should be compared on whether
the output arrives whole, not only on speed.

## 6. Long lists

1,000 files in Drive's grid and 200 projects in Blocks (the most it keeps),
made up by `gen.ts`. "Click to list" runs from clicking the panel's tile to the
last item being in the page, including loading the panel. Then the list is
scrolled top to bottom at 40 px per animation frame, and the intervals between
frames are recorded.

| | Drive, 1,000 files | Blocks, 200 projects |
| --- | --- | --- |
| Click to list, median (min to max) | 282 ms (269 to 488) | 263 ms (257 to 286) |
| Frame interval, median / p95 / worst | 16.7 / 16.8 / 16.8 ms | 16.7 / 16.8 / 16.8 ms |
| Frames over 25 ms | 0 of 5,790 | 0 of 3,710 |
| Frame rate | 60 fps | 60 fps |
| Scroll height | 23,762 px | 15,494 px |
| Runs | 10 | 10 |
| Load | 1.9 to 2.7 | 2.7 to 3.6 |

Both lists hold the 60 Hz ceiling of the virtual display, so these numbers show
only that no frame was late, not how much time each frame had to spare. Neither
list is virtualised. An earlier Drive series right after a compile (load up to
7, 5-minute average 22) had 52 frames over 25 ms, the worst 67 ms.

## 7. Drive transfer, one 1 GiB file of random bytes

| Path | Median | Min | Max | Runs | Load |
| --- | --- | --- | --- | --- | --- |
| Upload through the Drive panel | 32.7 s (33 MB/s) | 31.9 s | 53.2 s | 10 | 2.5 to 4.5 |
| Download from the standalone daemon over HTTP | 0.51 s (2.1 GB/s) | 0.49 s | 0.55 s | 10 | 4.1 to 4.5 |

- **Upload** is Drive's own Upload: the file goes into the panel's file input,
  the page sends it to the service in 4 MiB pieces, and the clock stops when the
  finished file has its name on disk. An earlier series at load 3 to 11 gave a
  median of 34.7 s.
- **Download** is `GET /panel-files/…` with the daemon's token, saved to a file,
  over plain HTTP on loopback. It is mostly the page cache and is no measure of
  a network. An earlier series at load 9 to 15 gave a median of 1.8 s.
- The first run of each was checked byte for byte with SHA-256.

**Not measured: a copy between two computers.** Pairing two daemons opens a
listener on every network interface and announces it on the LAN, where the real
Paperboard could meet a throwaway one. The HTTP upload routes (`/panel-files`,
`/dav`) were not used for the upload, because they refuse files over 512 MiB by
default.

## Repeating it

Needs Bun, Go, KWin (`kwin_wayland`, `qdbus6`) and `dbus-run-session`, on Linux.
Run from the root of a checkout of `47f899695`, which still has v0.5. Nothing touches `~/.paperboard` or an installed
Paperboard.

```sh
eval "$(native/bench/setup.sh | tail -1)"    # builds, sets BENCH_ROOT

bun native/bench/coldstart.ts 12          # 1
bun native/bench/daemon.ts 15             # 2
bun native/bench/idle.ts app 3            # 3, app
bun native/bench/idle.ts daemon 3         # 3, standalone daemon
bun native/bench/terminal.ts 12 prompts   # 5, first open and new tab
bun native/bench/terminal.ts 12 cat 20    # 5, 20 MiB
bun native/bench/terminal.ts 20 cat 50    # 5, 50 MiB
bun native/bench/gen.ts                   # data for 6
bun native/bench/lists.ts 10              # 6
bun native/bench/transfer.ts 10           # 7

bun native/bench/stopall.ts               # after an interrupted run
native/bench/teardown.sh                  # stops the virtual desktop, bins BENCH_ROOT
```

Sizes (4):

```sh
du -sb apps/paperboard/dist/linux-unpacked apps/paperboard/dist/linux-unpacked/resources/app.asar
stat -c '%s %n' apps/paperboard/dist/*.AppImage apps/paperboard/resources/supervisor/linux-x64/* "$BENCH_ROOT/crane/papercrane"
gzip -9 -c "$BENCH_ROOT/crane/papercrane" | wc -c
for p in panels/*; do
    tar -C $p -czf "$BENCH_ROOT/packs/${p#panels/}.tar.gz" manifest.json dist branding
    echo "$p $(du -scb $p/manifest.json $p/dist $p/branding | tail -1 | cut -f1) $(stat -c%s "$BENCH_ROOT/packs/${p#panels/}.tar.gz")"
done
```
