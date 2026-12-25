# Rewrite findings

Design problems found while reading Paperboard v0.5 for the rewrite, most important first. `D/` is `apps/daemon/src/`, `S/` is `apps/daemon/supervisor/`, `P/` is `packages/paperapi/src/`. Line numbers are from commit `046f7b07e`. Everything here was checked by reading the code; nothing was run unless it says so.

Fixed for v0.5's code on the local branch `fix/rewrite-findings`, which isn't merged: 2–4, 13, 14, 17, 19, 24–29, 31, 32, 34, 35, 39, 42, 44, 45, 50, 51, 60, 71, 81 and 101. The others need a decision, or a rewrite of their own.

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

### 4. One damaged backup record stops every backup beside it
`D/backups/catalog.ts:100-121`, `D/backups/service.ts:252-254`

Listing backups fails as a whole when one record can't be read. Making a backup lists them first, twice, and removing one finds it through the same listing.

- **Causes:** one bad file, from a disk fault or a later Paperboard's format, and that server can't be backed up, restored or cleaned up from the app. The person has to find the file and delete it by hand.
- **Rewrite:** list what can be read, and show the damaged one as a row that says so and can be removed. Making a new backup needs only the newest good record.
- **Fix on `main`:** yes, and soon: it is also what lets a later version share a location with v0.5.

### 5. A server update that starts badly has no way back
`D/packages/craneUpdate.ts:60-75`, `D/packages/craneUpdate.ts:145-181`

The old program is parked as `previous`, but it goes back only when the install itself fails. The new one is tried with `--version` and nothing more. If it then fails to serve, the service manager starts it again and again.

- **Causes:** a release that fails on some computers takes their servers down until someone signs in and swaps the file by hand.
- **Rewrite:** the new program counts its starts in `state.json`; after three without reaching "listening", it puts `previous` back and exits.
- **Fix on `main`:** yes, before a rewrite in another language is sent down this path.

### 6. Nothing locks the data directory
`D/server/server.ts:131-154`

"One daemon per folder" is a check followed by an act, backed only by the port. Two daemons started together on different ports both pass the check and both write.

- **Causes:** last writer wins across every JSON file, two sets of panel services, and a `crane.json` that names one of them.
- **Rewrite:** take an exclusive OS lock on a file in the data directory before reading anything, and hold it for life.
- **Fix on `main`:** yes. A few lines, and it replaces much of the PID file logic.

### 7. One class owns everything about other computers
`D/peers/peers.ts` (1,345 lines; it was about 930 when first noted)

Pairing, membership, vouching, syncing, panels, places, Home, Cloud facts and the network port live in one class with some eight maps and timers. `isDown()` (348-356) reads like a question and starts a network call.

- **Causes:** no part can be changed or tested without the rest, and the class keeps growing.
- **Rewrite:** three parts. A replicated list that knows nothing about computers; a membership module that judges lines; a connection per computer that knows whether it is up. Home, places and panels are readers of the list.
- **Fix on `main`:** no. The rewrite replaces it.

### 8. The WebSocket client is a state machine nobody wrote down
`P/ws.ts` (926 lines)

About a dozen flags together decide whether it is connecting, signed in, tunnelled, replaced or closed. When a tunnel closes, every waiting call is rejected (563-574), including those that were for the local daemon.

- **Causes:** races at reconnect that each get their own flag.
- **Rewrite:** one state value with named states, and calls that belong to the channel they were sent on.
- **Fix on `main`:** no, too central for a patch.

### 9. A service that fails to start stays down in silence
`D/panels/panelServices.ts:237-244, 293-308`

A service that takes over 20 s to get ready is killed and never tried again. One that crashes more than five times in a row is given up on with a log line.

- **Causes:** a bot or a schedule stops overnight on a slow boot, and nothing tells the person.
- **Rewrite:** keep trying at a slow pace (every few minutes), and show a standing problem on the panel until it runs.
- **Fix on `main`:** yes. The problems API already exists.

### 10. Reconnecting replays raw bytes, not the screen
`S/buffers.go:12-39`

History is a 64 KiB ring that drops whole chunks, so a replay can begin in the middle of an escape sequence or a UTF-8 character, and full-screen programs come back wrong until they redraw.

- **Rewrite:** keep a terminal model (grid, modes, scrollback) beside the PTY and send its state on attach.
- **Fix on `main`:** no. It needs a terminal parser in the supervisor.

### 11. Remote traffic is JSON inside JSON, over a new connection each time
`D/server/wsTunnels.ts:223`, `P/ws.ts:915-921`, `D/peers/askPeer.ts`

Tunnel frames carry a frame as a string, so it is escaped and parsed twice on each hop. Daemon-to-daemon calls each make a new TCP, TLS and WebSocket connection for one question, one per differing panel in a sync round.

- **Causes:** slow terminals over a tunnel, and a TLS handshake every minute per computer for nothing.
- **Rewrite:** one lasting connection per computer, with numbered channels and opaque payloads.
- **Fix on `main`:** no, it changes the protocol.

### 12. Every small change rewrites a whole file, on the event loop
`D/peers/sharedList.ts`, `D/engine/workloads.ts:211-227`, `D/core/logger.ts:97-103`

The shared list and the workload owners are JSON files rewritten and synced to disk in full at each edit. Each log line does a stat and an append, synchronously.

- **Causes:** pauses for every connected client when a disk is slow, such as an SD card or a disk busy with a game.
- **Rewrite:** one embedded store with transactions, written off the main loop; a buffered logger.
- **Fix on `main`:** the logger only. The rest goes with the rewrite.

### 13. Some writes aren't atomic
`D/engine/index.ts:299-311`, `D/system/discovery.ts:45-61`

`file:write` truncates the file in place, and `machine-id.json` is written directly. Everything else writes beside and renames.

- **Causes:** a crash or a full disk during `file:write` leaves a panel's file empty.
- **Rewrite:** one write function, atomic, and no other way in.
- **Fix on `main`:** yes, `file:write` should use the helper that is already there.

### 14. Limits are checked where a line is read, not where it is written
`D/peers/sharedList.ts:83-95`

`set` and `start` don't check the 16 KiB value limit that other computers enforce when they take the line; `setHome` checks it for itself (`D/peers/peers.ts:731`).

- **Causes:** a line that saves here can be refused by every other computer, which then refuses the batch it came in.
- **Rewrite:** one constructor for a line, with its limits.
- **Fix on `main`:** yes, two lines.

### 15. Hidden globals behind a facade
`D/engine/index.ts`

`Engine` mostly passes calls through, while the real services are found through maps keyed by engine (`backupServiceFor`, `problemsFor`, `portRegistryFor`, `blockFilesFor`, `blockSecretsFor`) or are module-level singletons (`panelServices`, `blocksRegistry`).

- **Causes:** no one place says what a daemon is made of, or in what order it starts and stops.
- **Rewrite:** build every service once in `main`, hand each what it needs, and stop them in reverse order.
- **Fix on `main`:** no.

### 16. The same socket handling exists twice
`D/server/ws.ts:521-693` and `D/server/ws.ts:143` with `D/server/wsAuth.ts:29`

The remote channel repeats about 170 lines of the ordinary socket handler, and the computer's facts are built in two places.

- **Causes:** a rule added to one is forgotten in the other.
- **Rewrite:** a session takes frames from any transport.
- **Fix on `main`:** no.

### 17. Lenient numbers
`P/protocol/fields.ts:59-65`

`true` is read as 1 and `""` as 0.

- **Causes:** a caller's bug becomes a zero-width terminal instead of an error.
- **Rewrite:** accept numbers, and numeric strings only on the v0.5 protocol.
- **Fix on `main`:** yes, refuse booleans and empty strings.

### 18. The registry record is fetched twice to check itself
`D/packages/packageChecksum.ts:1-15`

One request reads the checksum from the registry, then the installer reads the same record again.

- **Causes:** a slower install and a second way to fail; it proves nothing, because both come from one source and the signature is what counts.
- **Rewrite:** fetch once, check the signature.
- **Fix on `main`:** yes, delete it.

### 19. The Terminal keeps history three times, and saves it only when a shell goes quiet
`panels/dev.paperboard.terminal/src/service.ts:97-126`, `S/buffers.go`, and the page's own screen

The supervisor holds 64 KiB, the service holds 200,000 characters and writes them as one JSON file, and the page holds its scrollback. The service's save waits for 500 ms without output and starts the wait again at each chunk, with no upper limit.

- **Causes:** a tab that never stops printing, such as a server log, is never saved while it runs; if the service crashes, its history is what the file last had. A tab that prints every second or so rewrites a file of up to 200 KB each time.
- **Rewrite:** one owner, the session's own supervisor, which appends to a capped file and serves it.
- **Fix on `main`:** yes, one line: don't move a deadline that is already set.

### 20. Moving between folders rewrites the tab list
`panels/dev.paperboard.terminal/src/service.ts:210-225`

Every `cd` in any tab saves `tabs.json` in full through the daemon, in the same queue as opening and closing tabs.

- **Causes:** a script that changes folders in a loop makes one file write per step, and new tabs wait behind them.
- **Rewrite:** session facts belong to the session; the tab list holds only tabs.
- **Fix on `main`:** no.

### 21. Three platforms, three copies of a bot's life
`panels/dev.paperboard.botcreator/src/discordSession.ts` (735 lines), `slack/session.ts` (843), `telegram/session.ts` (713)

Each has its own connection status, sequence counter against late answers, recent messages, pending interactions, start, stop, release and error notes. Only the calls to the platform differ.

- **Causes:** a fix to reconnecting is made three times, or once.
- **Rewrite:** one session that owns connecting and state, and a small adapter per platform.
- **Fix on `main`:** no, unless a fourth platform is added first.

### 22. The app asks "am I in a browser?" in many places
`apps/paperboard/src/renderer/src/lib/shell.ts:60`, `apps/paperboard/src/main/browserHost.ts:406-468`

`isBrowserShell()` is read in ten other files of the page. On the other side, browser mode's routes are one chain of `if`s, each with its own check.

- **Causes:** each new feature has to remember the browser, and a new route has to remember its check.
- **Rewrite:** the host tells the page what it can do (`opensFolders`, `updatesItself`), and a table names each route with who may call it.
- **Fix on `main`:** the route table, yes: it is small. The rest goes with the rewrite.

### 23. Two ways to describe a package
`D/engine/archives.ts:77-131`, `D/engine/packages.ts:590-596`

A registry entry has a `layout` or a `recipe`, never both. A recipe names each path, so it covers what the three layouts do.

- **Causes:** two paths to unpack, two sets of tests, and a check that they aren't mixed.
- **Rewrite:** recipes only.
- **Fix on `main`:** no, installed versions still read layouts.

### 24. A lot of output in the Terminal can lose its end
Found by running it: [the baseline](native/docs/baseline.md#bug-large-output-is-cut-off).

In 13 of 20 runs of `cat` on a 50 MiB file, the prompt came back but the file's last lines never reached the screen. All 12 runs at 20 MiB were whole. The cause wasn't traced; two places give up on a slow reader, the supervisor's 64 MiB queue (`S/buffers.go`) and the daemon's 32 MiB one (`D/server/wsFrames.ts:13-20`).

- **Causes:** someone reading a long build log or a test run doesn't see how it ended, and nothing says so.
- **Rewrite:** the program waits while its window is behind, so nothing has to be dropped. A window that still falls behind skips the middle and is shown the end.
- **Fix on `main`:** yes. It breaks the Terminal's one job.

### 25. A Minecraft server gets 15 seconds to save its world
`panels/dev.paperboard.gameserver/src/service/lifecycle.ts:69-77`, `src/games/minecraft/service.ts`

Stopping a server ends it by force after `stopTimeoutMs`, or 15 seconds when a game doesn't say. Every other game says 30 to 120 seconds. Minecraft doesn't, and the error line for a forced end is only written for games that do.

- **Causes:** a large or modded world that takes longer to save is cut off in the middle of writing, and nothing says so.
- **Rewrite:** 60 seconds, then asked to end with 10 more, and the console always says when it was forced.
- **Fix on `main`:** yes, it's one line. It can damage a world.

### 26. Paper's warnings and errors look like any other line
`panels/dev.paperboard.gameserver/src/lib/logs.ts:5-19`

The level is looked for as `/WARN` or `] WARN`. Paper, the default software, writes `[10:11:02 WARN]:`, which is neither. A player who types "exception" in the chat gets a red line, though.

- **Causes:** the one thing a console's colors are for doesn't work with the software most servers run.
- **Rewrite:** the level is read from the brackets a line begins with, so what players write doesn't count.
- **Fix on `main`:** yes, it's small.

### 27. An option set while a Minecraft server runs can be lost
`panels/dev.paperboard.gameserver/src/games/minecraft/gameOptions.ts:33-45`, `src/service/serverProperties.ts:15`

Options are written to `server.properties` at once, also while the server runs. Minecraft reads that file when it starts and writes all of it again from memory whenever it changes something itself, such as when the whitelist is turned on or off. Tried with Vanilla 26.4.1: `max-players=7`, written while it ran, was 20 again after `whitelist off`.

- **Causes:** the page says that a change applies at the next start, and then it's gone without a word.
- **Rewrite:** what's set while the server runs is kept in the panel's settings, and written once it has stopped.
- **Fix on `main`:** yes. The same small list as `pendingProperties` can hold them until the server has ended. The resource pack and the world pages write the file the same way.

### 28. "Accept Transfers" is explained the wrong way round
`panels/dev.paperboard.gameserver/lang/en.jsonc:2734`

It says "Allow the server to transfer players to other servers". The setting is about the opposite: whether players sent here by other servers may join.

- **Causes:** someone turns it off, or on, for the wrong reason.
- **Rewrite:** says what it does.
- **Fix on `main`:** yes, it's three lines of text, one for each language.

### 29. Undoing an interrupted install can delete a file it had saved
`panels/dev.paperboard.gameserver/src/service/activation.ts:174-200` (`rollbackStaging`)

To undo, the new files go back to the install's folder, the old ones return, and then the folder is deleted with its journal still in it. When that deletion is cut off after `server/x` is gone but the journal isn't, the next start undoes again. `x` isn't in the folder, so the `x` in the server's folder counts as new, is moved out and deleted. It was the old one. Found by reading, not tried.

- **Causes:** loses a file the server had before, such as a script of the user's. It takes a crash within a moment, so it's rare.
- **Rewrite:** the journal is deleted first. Without one, the folder is only leftovers.
- **Fix on `main`:** yes, it's one line. The same holds for finishing an install, where it does no harm.

### 30. A Paper server never gets a newer build of its version
`panels/dev.paperboard.gameserver/src/components/Versions.tsx:78`

The button is off when the version that's chosen is the one that's installed. Paper publishes many builds for each version of Minecraft, and the first ones are often marked as experimental.

- **Causes:** bug and security fixes for that version can only be had by switching to another version and back.
- **Rewrite:** the button says "Reinstall" then and gets the newest build, and the page shows which one is installed.
- **Fix on `main`:** yes, small.

### 31. A long copy into a shared folder can be swept away by another computer
`panels/dev.paperboard.drive/src/lib/drive.ts:396` (`removePart`)

Several computers may link one folder, such as a NAS. Each removes what an interrupted copy left there once nothing was written to it for a while, and asks the hidden folder's own date. That date only changes when something is added right in it, not while a large file or a deeper folder in it is written. Found by reading, not tried.

- **Causes:** a copy that takes long can lose its files halfway, and fails.
- **Rewrite:** the newest change anywhere inside counts.
- **Fix on `main`:** yes, small.

### 32. Google Drive added again starts with an empty folder
`apps/daemon/src/backups/locations.ts:423` (`createFolder` in `driveStore.ts:125`)

Adding it always makes a new "Paperboard Backups" folder, also when one is there. A second Dropbox account or bucket isn't compared with the ones there are either, while a storage device is.

- **Causes:** whoever removes Google Drive and adds it again doesn't see their backups anymore, though they are still in it. The same Dropbox or bucket can be in the list twice.
- **Rewrite:** the newest folder that Paperboard made is used, and adding a place again only renews its sign-in.
- **Fix on `main`:** yes, small.

### 33. An S3 bucket asks for things it can say itself
`apps/paperboard/src/renderer/src/components/backups/providers.tsx:114`

The form has to be told the region, and whether the bucket's name goes into the path. A wrong one fails with the service's own words, or with a name that can't be found.

- **Causes:** people with a server of their own (MinIO, Garage) have to know what "path style" means.
- **Rewrite:** both are tried. A service that wants another region names it in its answer.
- **Fix on `main`:** not needed for it to work.

### 34. Game rules only change the Overworld on Paper
`panels/dev.paperboard.gameserver/src/service/gamerules.ts`

Paper keeps the rules of each dimension apart, and a command in the console is for the Overworld. The page sends `gamerule keepInventory true` once.

- **Causes:** the switch says that players keep their things, and whoever dies in the Nether or the End still loses them. Tried on Paper 1.21.10.
- **Rewrite:** the same command also goes to every other dimension that has rules of its own (`execute in minecraft:the_nether run …`). The names and descriptions are the game's own, in the app's language.
- **Fix on `main`:** yes, small.

### 35. The Bonus Chest switch does nothing
`panels/dev.paperboard.gameserver/src/lib/worlds.ts:37`

It writes `bonus-chest` to `server.properties`. No server reads that: in the jars of Vanilla 26.4.1 and Paper 1.21.10 there's only the start argument `--bonusChest`.

- **Causes:** a new world has no chest, whatever the switch says.
- **Rewrite:** it's gone. A seed, the kind of world, structures and hardcore are what the game does read.
- **Fix on `main`:** yes, remove the switch.

### 36. Deleted worlds pile up where nobody can see them
`panels/dev.paperboard.gameserver/src/service/trash.ts:9`

A deleted world is moved to a hidden `.trash-…` folder beside the server's files, and stays there. No page shows it, puts it back or empties it, and backups take it along.

- **Causes:** the disk doesn't get any emptier, and whoever deleted the wrong world is told nothing about where it is.
- **Rewrite:** the Worlds page lists them under Recently Deleted, also those that v0.5 left, with a button to put one back and one to delete it for good.
- **Fix on `main`:** worth it, as it's about people's data.

### 37. What an add-on is gets written down, and the note can be wrong
`panels/dev.paperboard.gameserver/src/core/plugins.ts:38` (`pluginInstalls`), `src/core/datapacks.ts:10` (`datapackInstalls`), `src/service/plugins.ts`

Installing from Modrinth saves which project and version a file is. The page believes that note, not the file. A jar that was uploaded, copied in by hand, or came with a modpack has no note, so it gets no picture, no updates, and only the name in its own file.

- **Causes:** the same plugin is a different thing depending on how it got there, and a jar that's replaced by hand still shows the old version. Every way to install, move or delete one has to keep the notes right.
- **Rewrite:** nothing is written down. Modrinth knows a file by its checksum, so one question about all of them says what each is and which have something newer, however they got there.
- **Fix on `main`:** only with the next change to those pages.

### 38. Popular modpacks can't be installed, or crash at the first start
`panels/dev.paperboard.gameserver/src/core/modpack.ts:23-31, 52, 182`

Fixed limits decide which modpack is allowed: 256 MB for its zip, 5000 files and 512 MB of its own settings. Prominence II (460 MB, 8900 files, 636 MB) is refused for all three. And what a pack marks as "only for players" is skipped even when mods of the server need it: the same pack has four libraries like that. A pack's `server.properties` is ignored too, so one that's made for its own kind of world gets a normal one.

- **Causes:** one of the best known packs says "too big" with 90 GB free, and others would install and then crash with a list of missing mods.
- **Rewrite:** the free space on the disk is the limit. Mods say what they need, so a library that's missing is fetched with the pack. A new server takes what the pack says about its world and how it's played, never who gets in.
- **Fix on `main`:** worth it. The limits are one line each.

### 39. "Kill Process & Retry" can kill the server it's meant to help
`panels/dev.paperboard.gameserver/src/games/minecraft/observe.ts:112`, `src/core/diagnostics.ts:20`, `src/service/diagnostics.ts:39`

Every line a running server prints is searched for words like "Address already in use", also what plugins and players say. The dialog that comes then offers to end whatever listens on the server's port. When the server has been running all along, that's the server itself, and it's killed without saving. "World Already Locked" ends the same thing: whoever has the port, not whoever has the world.

- **Causes:** a plugin whose own port is taken, or a player who writes the words in the chat, puts a button on the page that can cost the world's last minutes. An old copy of the server on another port keeps the world locked, whatever is pressed.
- **Rewrite:** a server whose port is taken starts on a free one, so there is no such dialog. A locked world is only looked for while the server starts, and the button ends the Java that runs in that server's folder. It has 30 seconds to save first.
- **Fix on `main`:** worth it. Looking only while the server starts is one condition.

### 40. A Factorio server is stopped for every backup
`panels/dev.paperboard.gameserver/src/games/factorio/service.ts:479`, `:67-88`, `src/games/factorio/index.ts:76`

A backup stops the server, copies its files and starts it again, so everyone is thrown out. With hourly backups that's every hour. Commands go through a second port with a password of its own (RCON).

- **Causes:** players lose their connection for a copy that doesn't need it. The second port has to be free and its password kept.
- **Rewrite:** Factorio writes a new save beside the old one and then swaps them, so the server saves and the copy is made while it runs. Commands are typed into the program itself, which answers all of them. There is no second port and no password.
- **Fix on `main`:** worth it for the backups. The server has `/server-save` already.

### 41. A game's newest release waits for a release of the panel
`panels/dev.paperboard.gameserver/src/games/factorio/catalog.ts`, `src/games/terraria/catalog.ts`

The panel has a list of Factorio's and Terraria's releases with their checksums, and offers the newest of those. Someone has to add each new one and publish the panel.

- **Causes:** on 2026-12-24 it offered Factorio 2.1.25 (2.1.28 is out), Terraria 1.4.5.8 (1.4.6.2) and tModLoader 2026.08.3.0 (2026.10.3.1). Players keep their game up to date, and can't join an older server.
- **Rewrite:** it asks the maker which one is the newest, and checks the download with the maker's own checksum. terraria.org gives none, so Terraria's own server comes without a check but the encrypted connection.
- **Fix on `main`:** worth it.

### 42. A new Terraria world is Classic, whatever was chosen
`panels/dev.paperboard.gameserver/src/games/terraria/config.ts:18`

The settings go into the file in this order: `difficulty` first, `world` last. Up to 1.4.4.9, and in every tModLoader, reading `world` puts the difficulty of a new world back to Classic. Tried with the real 1.4.4.9, 1.4.6.2 and tModLoader 2026.10.3.1.

- **Causes:** someone who asks for an Expert, Master or Journey world gets a Classic one, and nothing says so. The Journey permissions then do nothing.
- **Rewrite:** `world` is written first.
- **Fix on `main`:** yes, it only has to move up.

### 43. A Terraria server is stopped for every backup, and can hang while it starts
`panels/dev.paperboard.gameserver/src/games/terraria/index.ts`, `src/games/terraria/service.ts`

As with Factorio (finding 40), a backup throws everyone out. A server counts as online at `Listening on port`, which it also prints when the port is taken. When it can't open its world, because a newer Terraria saved it, it asks in a menu which world to play and waits.

- **Causes:** players lose their connection for a copy. A server that nobody can join shows as online, or as starting for good.
- **Rewrite:** `save` and then `port` are typed, and the answer to the second only comes once the world is on the disk, so the copy is made while it runs. Online is `Server started`. The menu ends the start and says why.
- **Fix on `main`:** worth it.

### 44. One mod that left the Workshop blocks the updates of all the others
`panels/dev.paperboard.gameserver/src/games/terraria/modStore.ts` (`update`), `services/panelapis/src/modscan.ts`

"Update mods" asks for every installed mod at once. When one of them was removed or made private, the answer for the whole list is 404.

- **Causes:** no mod can be updated until that one is uninstalled, and nothing says which one it is. The message that a mod is no longer listed can never show.
- **Rewrite:** a refused list is halved until the missing one is found. The rest is updated, and the missing one is named.
- **Fix on `main`:** yes, best in the service: answer with the mods that exist.

### 45. Addresses on a Workshop mod's page have backslashes in them
`panels/dev.paperboard.gameserver/src/lib/addons/workshop.ts` (`escapeMarkdown`)

The text is escaped for Markdown with its addresses, so a page shows `https://github\.com/…`.

- **Causes:** links that look broken.
- **Rewrite:** addresses are left alone.
- **Fix on `main`:** yes, small.

### 50. A second Valheim player with the same name shifts everyone's account by one
`panels/dev.paperboard.gameserver/src/games/valheim/log.ts:69-76`

Valheim logs an account when someone connects, and a name once their character is there. v0.5 pairs a name with the oldest account that has none yet. A name that is on already is ignored, because someone who died logs theirs again. When it's another person with that name, their account stays in the queue, and the next player who joins gets it.

- **Causes:** Players then shows the next player with someone else's account, and so does everyone after. Ban, Admin and Permitted write down the wrong person.
- **Rewrite:** the number before the colon in the logged ZDOID is the same for a player's whole visit, so it tells a return from a second person. Two who share a name are shown with their account.
- **Fix on `main`:** yes. It's a small change, and it bans the wrong person.

### 51. A Steam update that changes nothing here is offered forever
`panels/dev.paperboard.gameserver/src/games/steam/steamcmd.ts:204-208`, `src/games/steam/installAction.ts:70`, `src/service/automation.ts:222`, `:259`

What's installed is the manifest's `buildid`. When a new build has the same files for this system, SteamCMD says "already up to date" and leaves `buildid` as it was; only `TargetBuildID` has the new one. Tried with SteamCMD and Valheim's server, whose manifest was given an older `buildid`.

- **Causes:** Updates goes on saying "Update available" after every update. With automatic updates, which are on by default, the server restarts for it at every hourly check, until Steam has a build that changes something.
- **Rewrite:** with everything installed and nothing newer known (`StateFlags` 4), the build is the one it aims at.
- **Fix on `main`:** yes, one line in `installedBuild`. It concerns every game from Steam.

### 60. A password changed while a server runs locks the panel out of it
`panels/dev.paperboard.gameserver/src/games/rust/service.ts:356`, `:404-409`, `src/games/palworld/service.ts:231`, `:263-269`

Rust and Palworld read the password that Paperboard speaks to them with only when they start. Options takes a new one at any time and overwrites the saved one. When the panel's service restarts, as it does for an update, it finds the server running and speaks to it "with the password it started with", but reads the saved one, which is the new one by now.

- **Causes:** after that, the running server turns everything away: no players, chat or numbers. Stop fails too and puts the server back to online, so it can only be ended from outside of Paperboard, without a save.
- **Rewrite:** the password of a run is kept as a secret of its own until that run is over.
- **Fix on `main`:** yes. It takes two ordinary steps, and nothing says what to do.

### 61. Palworld and Rust servers are stopped for every backup
`panels/dev.paperboard.gameserver/src/games/palworld/service.ts:381`, `src/games/rust/service.ts:525`

As with Factorio and Terraria (findings 40 and 43), a backup throws everyone out, also a routine one. Rust with the smallest maps took half a minute to be back.

- **Causes:** players lose their connection for a copy.
- **Rewrite:** the server is told to save, and is copied while it runs. When a file of the world was written to meanwhile, it's copied again. Tried with both real servers: what came back from a copy started, and Rust's databases were whole.
- **Fix on `main`:** worth it.

### 70. A Garry's Mod server is stopped for every backup
`panels/dev.paperboard.gameserver/src/games/gmod/index.ts:48`, `src/games/source/service.ts:164`

As with Factorio (finding 40). It's stopped because of `sv.db`, a database that a copy can catch half written.

- **Causes:** players lose their connection for a copy of a file that's mostly not being written.
- **Rewrite:** it copies while the server runs. When `sv.db`, its journal or something in `data` changed meanwhile, it copies again.
- **Fix on `main`:** worth it.

### 71. Maps from the Workshop are only found in English
`panels/dev.paperboard.gameserver/src/games/source/workshop.ts:70`, `src/games/source/mapPictures.ts`

Whether something in Team Fortress 2's Workshop is a map is decided by comparing its tags, such as "Control Point", with the names of the game modes in the panel's language. In Spanish and French those differ, so a map is refused as not one. Names of maps from the wiki keep their "(Payload)" for the same reason.

- **Causes:** no map can be found in or added from the Workshop in those languages.
- **Rewrite:** what another service says is compared with the English words, whatever the panel's language is.
- **Fix on `main`:** yes, it's small.

### 80. Computers that `ssh` reaches can't be set up when the way there isn't a plain one
`apps/paperboard/src/main/computerSetup/sshConfig.ts:1`, `ssh.ts:1`, `knownHosts.ts:93`

Paperboard has an SSH client of its own, made of the `ssh2` package and 800 lines that read the SSH config, the known hosts and the keys again. The wizard offers the hosts of that config, but skips what it has about jumps (`ProxyJump`, `ProxyCommand`), certificates and everything in a `Match` block.

- **Causes:** a home server behind another one is in the list and "can't be reached", though `ssh <host>` works in a terminal. Someone who has set that up is the one most likely to use this.
- **Rewrite:** the computer's own `ssh` does the connecting and reads all of that itself. Windows, macOS and nearly every Linux have it. Where it's missing, only this way of adding a computer is.
- **Fix on `main`:** not by itself. More of the config could be read, but it stays a copy that's behind.

### 81. A computer one version behind can't be paired with its code
`apps/paperboard/src/renderer/src/components/wizard/ComputerSetupWizard.tsx:107`, `:125`

Any Paperboard Server older than this Paperboard is turned away by the wizard, however small the difference, also when the two pair the same way.

- **Causes:** after each release, a server that hasn't updated yet can't be added without a terminal, unless it's reached over SSH.
- **Rewrite:** the oldest version that it can pair with is written down (`OLDEST` in `daemon/src/group/look.rs`), and only older ones are turned away.
- **Fix on `main`:** yes, with a version in place of its own in that check.

### 100. The app takes updates that nobody signed
`apps/paperboard/src/main/platformUpdater.ts:21`, `scripts/publish/publishLib.ts` (the feeds)

Panels, packages and the server are signed with the release key, and refused without it. The app only compares its download with a SHA-512 that comes from the same place. The security page says so.

- **Causes:** the largest program is the least protected one. Whoever can write to the download server decides what every app runs next.
- **Rewrite:** each file in the feed has a signature of the release key over its version, name and checksum. v0.5 doesn't look at that, so one feed is for both.
- **Fix on `main`:** the rewrite takes its place. Until then, v0.5 can't tell.

### 101. Being offline opens a dialog
`apps/paperboard/src/renderer/src/hooks/useAppUpdate.ts:18`, `apps/paperboard/src/main/appUpdateSession.ts:46`

The app looks for updates by itself every few hours. When that fails, a dialog opens over whatever someone is doing.

- **Causes:** a laptop without a network is interrupted by something that nobody asked for and nobody can do anything about.
- **Rewrite:** the button at the top right says it. The dialog opens on a click, or when someone had asked to look.
- **Fix on `main`:** yes, it's one condition.

### 102. A Mac's app can't update itself
`apps/paperboard/electron-builder.yml:58`

The app is signed ad hoc, as there's no Developer ID. macOS then knows it only by the hash of that very build, and Electron's updater refuses a new app that isn't what the old one's signature asks for. No other build can be. The published v0.5.0 on macOS 15 says "code failed to satisfy specified code requirement(s)" once it has downloaded the next one.

- **Causes:** each update on a Mac is downloaded and then fails, and people get it by hand. That holds for the update to the rewrite too.
- **Rewrite:** the release key says what's Paperboard's, not Apple's signature, so it works without a Developer ID.
- **Fix on `main`:** only with a Developer ID.

### 103. What's wrong with an endpoint's address is only said in English
`P/endpointManifest.ts:75-90`

Settings shows these sentences as they are, in every language.

- **Rewrite:** they are words like any other, in all three languages.
- **Fix on `main`:** yes, though it's small.

## PaperUI

The whole review, big and small, is in `native/docs/paperui-review.md`; its bigger points were read again in the code and hold. The three most worth fixing on `main`:

- **Shift selection takes disabled files along** (`packages/paperui/src/components/PaperFileView/index.tsx:221`): Delete then gets files nobody could pick. The range has to skip them, as Select All already does.
- **Rows that do something can't be reached with the keyboard** (`components/PaperList/index.tsx:763`): Drive's album, people and collection rows are a `div` with a click.
- **A theme picked by hand keeps the system's scrim** (`styles/colors.css:162` and `:200`): dark on a light system dims by 45% instead of 60%, and the other way round.

The rewrite takes the lesson, not the shape: typed values, one event per intent, and no prop that only means something in a browser.

## The known list, checked

The cleanup list from the 2026-12-06 audit, against commit `046f7b07e`.

| Item | Today |
|---|---|
| `peers.ts` holds too much | **Holds**, and grew from 930 to 1,345 lines (finding 7) |
| `P/ws.ts` is a hidden state machine | **Holds**, and grew from 803 to 926 lines (finding 8) |
| `panelServices.ts`: old and new service overlap while the old one is being killed | **Fixed**: starting is refused while the old process is still exiting |
| `panelServices.ts`: gives up in silence after crashes | **Holds** (finding 9) |
| `isBrowserShell()` instead of capabilities | **Holds** (finding 22) |
| `browserHost.ts` is an `if` chain | **Holds** (finding 22) |
| Files in browser mode go their own way | **Holds in part**: two `panelFileTransfer.ts` (394 lines in the main process, 314 in the page). Their behaviour was not compared |
| Every panel merges all computers' rows by hand | **Fixed**: `everywhere()` in PaperAPI does it, and all five panels use it |
| Contract files sit in different places in each panel | **Holds** |
| Bot Creator repeats the session three times | **Holds** (finding 21). Tests grew: each platform now has some |
| Game Server: the same file names in `core/`, `lib/` and `service/` | **Holds**: 20 names appear in more than one |
| Game Server: `PANEL_ID` declared twice | **Holds**: `src/servers.ts:6` and `src/service/contract.ts:14` |
| The Agent panel's contract | **Moot**: the panel is gone |
| Terminal's service is a singleton with old-version code | **Holds**: 13 `TODO(remove after v0.6)` left |
| Blocks: equality through `JSON.stringify` | **Fixed** for the equals block (`interpreter.ts:371`). Matching an event's inputs still does it (`runtime.ts:312`), so key order matters there |
| Blocks: `chain()` has no guard against a cycle | **Moot**: a saved flow is a JSON tree, which can't have one |
| Blocks: repeat is off by one at the limit | **Fixed** (`interpreter.ts:404-412`) |
| Blocks: length and letter count characters differently | **Fixed**: both count code points |
| Blocks: `isPrime` can run for seconds | **Fixed** (`library.ts:235`) |
| `test/hermetic.ts` copied into each panel | **Holds**: six different copies, and those of Blocks, Drive and the panel template don't stop network calls |
| No direct tests for `PdfDocument.tsx`, `browserBridge.ts`, `followDiscovered` | **Holds**: no app or package test names any of them |
| Numbers are read leniently | **Holds** (finding 17) |
| The shared list's limits | **Holds** (findings 1 and 14) |
| Docs: `identify --json`, `--version`, `--help`, the `q` key, the OneDrive kind | **Fixed** |
| Docs: `--name` and `--data-dir` of a service | The text looks right; it was not compared with a real install |

## Overbuilt

What each part is for, what it costs, and the smallest thing that does the same job. Lines are of source, without tests. "Could go" means nobody would notice.

| Part | Lines | Its job, in a sentence |
|---|---|---|
| Backups | 4,092 | Keep copies of a panel's files somewhere safe |
| Paperboard Cloud client | 3,338 + 3,181 in PaperAPI | Reach your computers from anywhere |
| Computers together | 2,502 | Several computers act as one |
| WebDAV | 943 | Move files between computers, and open one as a folder |
| MCP | 904 + 408 for grants | Let an AI app run blocks |
| `install-service` | 829 | Start the server with the computer |
| Terminal service and its libraries | 3,161 | Shells in tabs that outlive the page |
| Usage and graphics cards | 895 | Show how busy the computer is |
| Block files and secrets | 617 | Hand a file or secret from one block to the next |
| `identity.ts` | 536 | Show the right icon and name for a computer |
| Shell integration | 525 | Know when a command starts and ends |
| Finding computers nearby | 232 | Offer computers on the same network |
| MSI reader | 222 | Unpack one kind of Windows installer |
| The server's own screen | 203 | Show a pairing code in a terminal |
| Monitor | 155 + the PaperAPI side | Let a panel's developer watch calls |
| PID file | 141 | Not run two servers |
| Package checksum | 92 | Nothing (finding 18) |

### Backups
- **Could go:** Dropbox, OneDrive and Google Drive as three hand-written clients (523 lines and their sign-in code). Choosing archives to lean on by how much of them is used, sections inside archives, and parts are each sound, but together they are why making a backup lists the location three times.
- **Smallest design:** store each file once, under its SHA-256, compressed; a backup is one list of names and hashes. Unchanged files cost nothing, one file comes back alone, nothing leans on anything, and cleaning up is "delete hashes no list names". Two kinds of place: a folder (this computer, a drive, a paired computer) and S3. Large files need splitting, and many tiny files are slow in a bucket, so pack small ones together.
- **The rewrite** keeps format 3 all the same, and is 1,721 lines with its tests plus 645 in the daemon. A new format would split everyone's backups in two, and neither version could go on with the other's.
- **Keep:** reading formats 2 and 3, the restore journal, and the cloud drives until Pxl decides, because people use them now.

### Paperboard Cloud client
- **Could go:** carrying a whole v0.5 socket, HTTP and calls as three kinds of body in one session, and with it the second socket handler (finding 16).
- **Smallest design:** one encrypted pipe that carries the same frames as the local socket. The session code then knows nothing about what is inside.
- **Keep:** the cryptography as it is. It is where the lines earn their place.

### Computers together
- **Could go:** a second list of paired computers in the app (`paired_computers.json`) beside the shared one, and one connection per question (finding 11).
- **Smallest design:** one list, one connection per computer that stays open, and changes sent down it as they happen. No rounds, no fingerprints of the state, no per-panel polling.

### WebDAV
- **Could go:** sessions of its own with idle times (172 lines), and `COPY`, `MOVE`, `MKCOL` and `PROPFIND` for callers that aren't a file manager.
- **Smallest design:** `GET` and `PUT` of a path with the usual sign-in. Opening a remote folder in the file manager is the one feature that needs real WebDAV; if it stays, it is an add-on over the same two calls.

### MCP
- **Could go:** half of the six tools (`search_blocks`, `block_choices`, `block_field`, `read_block`, `run_block`, `run_dangerous_block`; 569 lines).
- **Smallest design:** four tools: find blocks, read a value, run a command, run a dangerous one. Finding one block answers with its choices, and reading a value's field is reading. The three ways to use one stay apart, so an AI app can allow reading and ask before the rest. It needs nothing in the daemon: it's one more program on its socket, and the HTTP address can go.

### `install-service`
- **Could go:** named services, `--run-as`, and system and user scope on every platform. Few people run two servers on one computer.
- **Smallest design:** three templates, each a file and the few commands around it, and one way to add and to remove them. The rewrite kept names and `--run-as`, which cost little that way, in 560 lines instead of 830. On Windows most of the rest went once the daemon could be asked to end over its own socket: v0.5 asks Task Scheduler for its process through PowerShell instead.

### Terminal
- **Could go:** the copies of saved commands kept in files for older versions, with 13 pieces of old-version code, and one of the three histories (finding 19).
- **Smallest design:** the supervisor owns the session and its history; the service keeps a list of tabs and the shared commands. The page does the rest.

### Usage and graphics cards
- **Could go:** listing graphics cards (`D/system/gpu.ts`, 318 lines): it is in PaperAPI and its docs, but no panel or page in this repo asks for it.
- **Smallest design:** CPU, memory, disk and network from the system's own counters, on one timer, only while someone looks.

### Block files and secrets
- **Could go:** two mechanisms with the same life: made, lent to another computer, released.
- **Smallest design:** one handle type with an owner and an end, whose contents are a file or a secret.

### Small parts
- **PID file:** a lock on the data directory does the job, and also fixes finding 6.
- **Package checksum:** delete it.
- **Monitor:** a debug log of calls does the same for a developer.
- **MSI reader:** publish those packages again as a `.zip` and drop the format.
- **The server's screen:** `papercrane pair` prints the same code. Keep the plain log.
- **Identity:** the system's name and one icon per system, with a short table for the special ones. A wrong guess costs an icon.
- **Finding computers:** worth keeping as it is.

### Not overbuilt, though large
Shell integration (525 lines) covers four kinds of shell and is what tells a tab its command ended. The supervisor (one process per workload is what lets a game survive an update), pinned TLS and pairing, and the checks on archives. Fewer lines there would be paid for in lost worlds.
