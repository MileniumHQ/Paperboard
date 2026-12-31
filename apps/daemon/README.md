This is Crane. The backend for Paperboard.

The README here exists because I just want to acknowledge how incredibly confusing the naming scheme for PaperCrane is. PaperCrane? Ah, see, there it is.

I either call it Crane, or PaperCrane, or Paperboard server daemon. NOT "Paperboard Server Daemon" no, "Paperboard server daemon". It's capitalized that way.

In general, internally it's "PaperCrane" or "Crane", in text its "Paperboard server daemon". Got it?

| Usage                    | Name                     |
| ------------------------ | ------------------------ |
| Internal / Code Name     | PaperCrane               |
| Display Name             | Paperboard Server Daemon |
| Use this sometimes idk?? | Crane                    |

Is this really dumb and confusing? Yes. Why is it this way? I don't know. I don't make the rules. Okay well I do but still.

\- Pxl

## Building it
From the root of the repo:
```zsh
bun install
bun run --cwd packages/paperapi build && bun run --cwd packages/paperui build && bun run --cwd apps/web build
cargo build --release --bin papercrane --features page
```
`page` builds [the web page](../web) into it, which the first two lines make. Without it, `papercrane` serves no page. The release build (`bun run publish`) makes it for every system.

## Running it
The server (`papercrane`, the Paperboard server daemon) is one binary. `papercrane --help` lists everything; the short version:
```zsh
papercrane                      # run it here, until Ctrl+C
papercrane install-service      # run it in the background, starting with the computer
papercrane pair                 # show a pairing code on the running daemon
papercrane status               # is it running? (exits 3 when it isn't)
papercrane closeall             # stop every panel service and workload (what panels started keeps running otherwise)
papercrane uninstall-service    # remove the service; your data stays
```
- No binary yet? `npx @mileniumhq/paperboard serve` downloads the signed release for your computer, checks it against the release key, and runs it (see [packages/npx](../../packages/npx/README.md)). Any command above works the same way.
- `papercrane --port 45465` listens somewhere else. `--headless` still works, and does nothing: it never has a screen of its own.
- `install-service` writes a systemd unit on Linux (`~/.config/systemd/user/papercrane.service`, or `/etc/systemd/system/` with `--system`) and a launchd job on macOS (`~/Library/LaunchAgents/dev.paperboard.papercrane.plist`, or `/Library/LaunchDaemons/` with `--system`), or a Task Scheduler task on Windows (`%LOCALAPPDATA%\Paperboard\services\papercrane.xml` as `\Paperboard\<you>\papercrane`, or `%ProgramData%` and `\Paperboard\papercrane` with `--system`, which also opens Windows Firewall), enables it and waits for the daemon to answer. `--dry-run` prints the file without touching anything.
- The service stops only the daemon process (`KillMode=process`, `AbandonProcessGroup`), so what panels started keeps running through a restart and the next daemon adopts it.
- A user service on Linux stops when your last session ends unless lingering is on (`sudo loginctl enable-linger $USER`); install-service tells you when it isn't. On a headless box, `--system` is the better fit.
- Logs: `journalctl --user -u papercrane -f` (Linux), or `~/.paperboard/logs/papercrane.log` (macOS and Windows). `install-service` says which.
- `--data-dir` (or `PAPERBOARD_DIR`) moves the data directory. `PAPERCRANE_PORT` and `PAPERCRANE_HOST` set the listen address when the flags aren't given.
- A wrong flag prints the error and usage and exits 2. Nothing starts.
