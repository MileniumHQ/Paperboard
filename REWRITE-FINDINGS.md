# Rewrite findings

Design problems found while reading Paperboard v0.5 for the rewrite, most important first. `D/` is `apps/daemon/src/`, `S/` is `apps/daemon/supervisor/`, `P/` is `packages/paperapi/src/`. Line numbers are from commit `046f7b07e`. Everything here was checked by reading the code; nothing was run unless it says so.

## Design problems

### 1. The shared list can fill up and then stop syncing
`D/peers/sharedList.ts:103-118`

The list holds at most 2,000 lines, and lines marked gone are never removed. Taking in a batch that would pass the limit throws for the whole batch.

- **Causes:** on a group that lives long enough, every sync fails, on every computer, with no way back but resetting it. Renames, removals, Home and panel installs all stop travelling together.
- **Rewrite:** forget gone lines once every listed computer has confirmed them (or after a fixed age), and refuse single lines, never the batch.
- **Fix on `main`:** yes. It is a slow failure that people can't repair.

### 2. A stopped workload is out of sight while it still runs
`S/supervisor.go:568-609`

On SIGTERM the supervisor deletes its socket and record and announces `exit` first, then stops the workload, which gets up to 30 s. It reports code 0 whatever happens.

- **Causes:** the daemon believes a game server has ended while it still holds its port and is saving its world. A quick restart runs two copies on one folder.
- **Rewrite:** announce the end only after the process group is gone, with the real code. Delete the record last.
- **Fix on `main`:** yes. Two servers on one world is data loss.

### 3. A killed supervisor leaves an orphan nobody looks for
`D/engine/workloads.ts:580-591`

If a supervisor dies outright, its workload keeps running and its `.json` and `.sock` stay. At start, the daemon cleans up only records with a `mountHolderPid`; the recorded `childPid` is never checked.

- **Causes:** a program that holds ports and files, that the UI says is stopped. The next start of it fails for no visible reason.
- **Rewrite:** record the child's PID with its start time. When a supervisor doesn't answer, compare both, then end or report the orphan. On Linux, have the child die with its supervisor.
- **Fix on `main`:** yes, the check is small.

### 4. Nothing locks the data directory
`D/server/server.ts:131-154`

"One daemon per folder" is a check followed by an act, backed only by the port. Two daemons started together on different ports both pass the check and both write.

- **Causes:** last writer wins across every JSON file, two sets of panel services, and a `crane.json` that names one of them.
- **Rewrite:** take an exclusive OS lock on a file in the data directory before reading anything, and hold it for life.
- **Fix on `main`:** yes. A few lines, and it replaces much of the PID file logic.

### 5. One class owns everything about other computers
`D/peers/peers.ts` (1,345 lines; it was about 930 when first noted)

Pairing, membership, vouching, syncing, panels, places, Home, Cloud facts and the network port live in one class with some eight maps and timers. `isDown()` (348-356) reads like a question and starts a network call.

- **Causes:** no part can be changed or tested without the rest, and the class keeps growing.
- **Rewrite:** three parts. A replicated list that knows nothing about computers; a membership module that judges lines; a connection per computer that knows whether it is up. Home, places and panels are readers of the list.
- **Fix on `main`:** no. The rewrite replaces it.

### 6. The WebSocket client is a state machine nobody wrote down
`P/ws.ts` (926 lines)

About a dozen flags together decide whether it is connecting, signed in, tunnelled, replaced or closed. When a tunnel closes, every waiting call is rejected (563-574), including those that were for the local daemon.

- **Causes:** races at reconnect that each get their own flag.
- **Rewrite:** one state value with named states, and calls that belong to the channel they were sent on.
- **Fix on `main`:** no, too central for a patch.

### 7. A service that fails to start stays down in silence
`D/panels/panelServices.ts:237-244, 293-308`

A service that takes over 20 s to get ready is killed and never tried again. One that crashes more than five times in a row is given up on with a log line.

- **Causes:** a bot or a schedule stops overnight on a slow boot, and nothing tells the person.
- **Rewrite:** keep trying at a slow pace (every few minutes), and show a standing problem on the panel until it runs.
- **Fix on `main`:** yes. The problems API already exists.

### 8. Reconnecting replays raw bytes, not the screen
`S/buffers.go:12-39`

History is a 64 KiB ring that drops whole chunks, so a replay can begin in the middle of an escape sequence or a UTF-8 character, and full-screen programs come back wrong until they redraw.

- **Rewrite:** keep a terminal model (grid, modes, scrollback) beside the PTY and send its state on attach.
- **Fix on `main`:** no. It needs a terminal parser in the supervisor.

### 9. Remote traffic is JSON inside JSON, over a new connection each time
`D/server/wsTunnels.ts:223`, `P/ws.ts:915-921`, `D/peers/askPeer.ts`

Tunnel frames carry a frame as a string, so it is escaped and parsed twice on each hop. Daemon-to-daemon calls each make a new TCP, TLS and WebSocket connection for one question, one per differing panel in a sync round.

- **Causes:** slow terminals over a tunnel, and a TLS handshake every minute per computer for nothing.
- **Rewrite:** one lasting connection per computer, with numbered channels and opaque payloads.
- **Fix on `main`:** no, it changes the protocol.

### 10. Every small change rewrites a whole file, on the event loop
`D/peers/sharedList.ts`, `D/engine/workloads.ts:211-227`, `D/core/logger.ts:97-103`

The shared list and the workload owners are JSON files rewritten and synced to disk in full at each edit. Each log line does a stat and an append, synchronously.

- **Causes:** pauses for every connected client when a disk is slow, such as an SD card or a disk busy with a game.
- **Rewrite:** one embedded store with transactions, written off the main loop; a buffered logger.
- **Fix on `main`:** the logger only. The rest goes with the rewrite.

### 11. Some writes aren't atomic
`D/engine/index.ts:299-311`, `D/system/discovery.ts:45-61`

`file:write` truncates the file in place, and `machine-id.json` is written directly. Everything else writes beside and renames.

- **Causes:** a crash or a full disk during `file:write` leaves a panel's file empty.
- **Rewrite:** one write function, atomic, and no other way in.
- **Fix on `main`:** yes, `file:write` should use the helper that is already there.

### 12. Limits are checked where a line is read, not where it is written
`D/peers/sharedList.ts:83-95`

`set` and `start` don't check the 16 KiB value limit that other computers enforce when they take the line; `setHome` checks it for itself (`D/peers/peers.ts:731`).

- **Causes:** a line that saves here can be refused by every other computer, which then refuses the batch it came in.
- **Rewrite:** one constructor for a line, with its limits.
- **Fix on `main`:** yes, two lines.

### 13. Hidden globals behind a facade
`D/engine/index.ts`

`Engine` mostly passes calls through, while the real services are found through maps keyed by engine (`backupServiceFor`, `problemsFor`, `portRegistryFor`, `blockFilesFor`, `blockSecretsFor`) or are module-level singletons (`panelServices`, `blocksRegistry`).

- **Causes:** no one place says what a daemon is made of, or in what order it starts and stops.
- **Rewrite:** build every service once in `main`, hand each what it needs, and stop them in reverse order.
- **Fix on `main`:** no.

### 14. The same socket handling exists twice
`D/server/ws.ts:521-693` and `D/server/ws.ts:143` with `D/server/wsAuth.ts:29`

The remote channel repeats about 170 lines of the ordinary socket handler, and the computer's facts are built in two places.

- **Causes:** a rule added to one is forgotten in the other.
- **Rewrite:** a session takes frames from any transport.
- **Fix on `main`:** no.

### 15. Lenient numbers
`P/protocol/fields.ts:59-65`

`true` is read as 1 and `""` as 0.

- **Causes:** a caller's bug becomes a zero-width terminal instead of an error.
- **Rewrite:** accept numbers, and numeric strings only on the v0.5 protocol.
- **Fix on `main`:** yes, refuse booleans and empty strings.

### 16. The registry record is fetched twice to check itself
`D/packages/packageChecksum.ts:1-15`

One request reads the checksum from the registry, then the installer reads the same record again.

- **Causes:** a slower install and a second way to fail; it proves nothing, because both come from one source and the signature is what counts.
- **Rewrite:** fetch once, check the signature.
- **Fix on `main`:** yes, delete it.

### 17. The Terminal keeps history three times, and saves it only when a shell goes quiet
`panels/dev.paperboard.terminal/src/service.ts:97-126`, `S/buffers.go`, and the page's own screen

The supervisor holds 64 KiB, the service holds 200,000 characters and writes them as one JSON file, and the page holds its scrollback. The service's save waits for 500 ms without output and starts the wait again at each chunk, with no upper limit.

- **Causes:** a tab that never stops printing, such as a server log, is never saved while it runs; if the service crashes, its history is what the file last had. A tab that prints every second or so rewrites a file of up to 200 KB each time.
- **Rewrite:** one owner, the session's own supervisor, which appends to a capped file and serves it.
- **Fix on `main`:** yes, one line: don't move a deadline that is already set.

### 18. Moving between folders rewrites the tab list
`panels/dev.paperboard.terminal/src/service.ts:210-225`

Every `cd` in any tab saves `tabs.json` in full through the daemon, in the same queue as opening and closing tabs.

- **Causes:** a script that changes folders in a loop makes one file write per step, and new tabs wait behind them.
- **Rewrite:** session facts belong to the session; the tab list holds only tabs.
- **Fix on `main`:** no.
