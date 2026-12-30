# Status of the Rust rewrite

v0.6-exp, unreleased. Last checked 2026-12-26, on Linux and on a Mac with Apple silicon. How it's built is in
[design.md](design.md).

**In short:** Home, the Terminal and pairing computers work from end to end, in a native window and in
a browser. Game Server sets up and runs servers of all nine games with most of v0.5's pages, Drive has the files of every computer, and
Bot Creator has all of its pages. The Blocks panel isn't started, but every panel does what v0.5's blocks did with it.

## Try it

```sh
bun run app   # the app
bun run web   # prints an address for a browser on this computer
```

It keeps its data in `target/try`, or in `PAPERBOARD_DIR`. An installed Paperboard isn't touched.

Checks: `bun run gate rust web`, from the repository's folder.

## Works

Tried by hand with real clicks and keys, in the app and in Chrome.

- **Daemon** (`papercrane`): starts panels when they're opened, passes messages on, starts a panel
  that crashed again when asked. A browser needs a pass, and a dropped connection goes on where it
  was.
- **Shells outlive what shows them**: they go on when the Terminal panel or the daemon crashes or
  restarts, with what they printed meanwhile. When the app started the daemon, they end 30 seconds
  after it's gone, so quitting and opening again right away loses nothing. Shells and game servers that v0.5 left running
  when it was updated go on too, under a keeper that speaks with v0.5's supervisor. Tried with the real supervisor on Linux
- **Servers for Linux on a Mac**: those of all games but Minecraft are only made for Linux on Intel. On a Mac each has a small
  Linux of its own, which is there in about a second and looks like the server from outside (`packages/linux`). Factorio and Terraria were
  set up, started, typed to and stopped in the window on Apple silicon. Valheim ran and saved there and on an Intel Mac, started by hand.
  Palworld, Rust, Garry's Mod and Team Fortress 2 ran on an Intel Mac, started by hand. Counter-Strike 2 ran in the same Debian on Linux.
- **Valheim and Counter-Strike 2 on Windows**: their servers ran in Wine, started by hand. Valheim saved its world when it was ended as a
  keeper does it.
- **Beside v0.5**: it won't start while v0.5 runs on the same data folder, and says so. v0.5 doesn't
  notice v0.6 the same way.
- **Without a window**: `papercrane` shows a code to pair another computer (`pair`, with `--json` as v0.5's), says what the computer is
  (`identify`), whether it runs and what it's paired
  with, ends everything, and installs itself as a service of systemd, launchd or Windows' Task Scheduler. It takes the
  flags that v0.5's services start it with. Tried for real with systemd and launchd for one's own account, also after a
  crash. `--system` and Windows' tasks were only checked as text.
- **Home**: the panels, with their icons, and how many things went wrong in each while nobody looked, on any computer.
  Paperboard's own widgets rise over that, as in v0.5: a clock, usage, storage, computers, panels and problems, of every
  computer. They're picked from a gallery, dragged, moved with keys and removed, and arranged the same on all computers.
  In the window and in a browser, where a phone has pages of them and an arrangement of its own.
- **Widgets of panels**: Game Server, Bot Creator, Drive and the Terminal have v0.5's, for what they have on any computer. Tried for real
  in the window: a server started from its widget (with a stand-in for Java), a saved command run from its own, and files dragged onto Drive's, which
  asks where they go. Bots were only tried with stand-ins.
- **The window**: its own title bar, an icon beside the clock that opens it, only one of it at a time, and closing hides it while
  things go on. Quitting asks when text would be lost. Tried in a virtual KDE desktop on Linux, looked at once on macOS.
- **Releases**: one script builds the app, Papercrane and the panels for the system it runs on, packed and named as v0.5's
  ([releases.md](releases.md)). Nothing was published. Done for real on Linux, and on an Intel Mac with v0.5's icon and signature.
  Windows' installer was made here and run in Wine: it installs, waits for the server's end, updates and removes the app.
- **Updating the app itself**, with v0.5's button, dialogs and words. An AppImage did it from a stand-in feed, both on asking
  and while quitting, and the published v0.5.0 became this one through its own updater, on the same data. An Intel Mac's app
  did it as it was quit from outside, like from the Dock. A feed signed with another key is refused, and a version that doesn't start leaves the old one in place.
- **Terminal**: tabs on top or at the side, reordering, renaming, splits, find, jumping between prompts, Copy Last Output, menus, copy and
  paste with a question before several lines, links, mouse reporting, a question before closing a
  shell that's busy, and v0.5's tabs and settings read from where they are. Saved commands run in the background, from the
  panel, Home and flows, show how they went and what they printed last, go on when the panel or the daemon ends, and v0.5's are used as they are.
- **Other computers**: adding one that's nearby, or by its address, with a code, giving it a name and an icon, seeing what it is and
  which ports its panels use, and removing it, all in Settings, and
  one Terminal with the tabs of all of them. It pairs with v0.5 computers, but their panels can't be
  used from here.
- **Setting up another computer over SSH**, in v0.5's four steps, with the computer's own `ssh`: hosts of the SSH config, jumps, keys and
  agents work as they do in a shell. A host key that's new is shown and agreed to, and a changed one is refused. Tried with a real `sshd`
  and OpenSSH 10.6 on this computer, with keys, passwords, a jump and a changed key. Installing was only tried with a stand-in release in
  the tests, as there's no published build. The other computer then gets its panels from the registry.
- **Scripts**: programs of someone's own that Paperboard keeps running on any of their computers, written by an agent over MCP or added as
  a file. A tab in Settings has them all, each with its title, what it does, who made it and how it's doing. Tried on Linux only, with Bun, Node.js,
  Deno, Python and a shell.
- **Game Server, for Minecraft**: one list with the servers of all computers, new ones on any of them
  with Paper, Vanilla, Fabric, NeoForge or Forge, and for each its address, start, stop, restart,
  save, console, players and uptime. It asks before players are disconnected, takes the next free port
  when its own is taken, starts again after a crash, offers to end an old copy that keeps its world locked, and goes on when the panel or the daemon ends.
  Tried with real servers: all five kinds were downloaded, installed with their Java, and ran at once
  (Paper and NeoForge 26.3, the others 26.4.1).
- **Factorio**: set up with one press, with its maps, options, players, chat, console, backups while it runs, and
  releases that it installs by itself. Tried with the real server 2.1.25, but no player joined it and it wasn't listed publicly.
- **Valheim**, and what any game from Steam needs: SteamCMD, a server's download and updates with how far they are,
  and the page for them. Valheim has its options, join code, players with their Steam pictures, admins, permitted and banned players, backups
  (it stops for one, as it takes no commands), automation and blocks. Tried with the real Steam and server 1.0.32: setting one up, an update from an older build, removing one
  while it downloads, crossplay, a backup and its restore, and going on after the daemon was restarted. No player joined it and it wasn't
  listed publicly: players were only tried with a stand-in that prints what the real one does.
- **Terraria**: vanilla and tModLoader, with worlds, players, options, chat, backups while it runs, and tModLoader's mods from the
  Workshop or a file. Tried with the real servers 1.4.6.2 and tModLoader 2026.10.3.1, a tiny client that joined, was kicked and banned, and
  three real mods. No real game joined, and it never ran on a real Windows computer.
- **Palworld**: its 44 options, broadcasts, chat, players with their level, ping and bans, server FPS and in-game days, backups while it
  runs, automation and blocks. Its passwords are only in the settings file while it starts. Tried with the real server 1.1.1.106792 on Linux.
- **Rust**: its options, of which some apply while it runs, commands with their answers, chat, players with their ping and bans, server FPS and entities, backups while
  it runs, automation and blocks. The Map page has the picture that the server draws, and wipes. Tried with the real server
  2638.291.1 on Linux. No player joined either of the two: who's on and what they say was only tried with stand-ins, and so was an update.
- **Garry's Mod**: its map, game mode, Workshop collection, options, players with what they did, bots, bans, chat, backups while it runs, updates and blocks.
  Tried with the real Steam and server 2026.04.29: a start, a map change, chat, bots, a kick, a ban, a collection of five
  add-ons, a backup and its restore, an update, and going on after the daemon was restarted. No player joined it and it wasn't
  listed publicly: people were only tried with a stand-in that prints what the real one does. Content of other games, which
  some add-ons want, has to be added by hand, as in v0.5.
- **Team Fortress 2**: all that Garry's Mod has except for collections, and its map rotation, the Steam Workshop's maps, and
  SourceMod with its plugins and admins. Tried with the real Steam and server 11365273: setup, starts, a map change, maps from the
  Workshop, bots and a kick, a backup while it ran, an update, and SourceMod with the plugins it comes with, two uploaded ones and
  one that can't load. No player joined it and it wasn't listed publicly.
- **Counter-Strike 2**: its map, options with the way it's played, players with their teams, bots, bans, chat, backups while it runs,
  updates and blocks. It keeps no bans of its own, so the panel puts banned people out as they join. Tried with the real Steam and
  server 1.42.0.2: setup, starts, a map change, two ways to play, chat, bots and a kick, options and a password while it ran, a backup, and
  going on after the daemon was restarted. No player joined it, so putting someone out was only tried with a stand-in, and it wasn't
  listed publicly.
- **Minecraft's players**: who's on, who was, and what they did, with their faces. Whitelist, operators, kick,
  ban, pardon, kill, and deleting someone's data, on a server that runs or is stopped, on any computer.
  A new Minecraft 26.3 server lets nobody in until someone is on its whitelist, and its page says so.
  Tried with bots that joined a real Fabric 1.21.10 server, and with Mojang's real accounts and skins.
- **How it looks in the game's list**: its icon, made from any picture, and its message with its colors, both
  changed from its page. The console has the server's colors too, tried with a real Paper server.
- **Its options**: the Options and Advanced pages, with what the server's version has. Difficulty, game mode
  and the whitelist reach a running server at once. The rest is kept until it has stopped, because a
  running server writes over its own file. Tried with real Vanilla, Fabric and Paper servers.
- **What it does by itself**: starts again after a crash, or with its computer when it ran until that shut down, and restarts once a day at
  an hour, after telling players.
- **Its backups**: made by hand or by themselves, every hour to every week, on any computer. A running server goes
  on; it only stops writing its world while its files are copied. One is put back whole, or made into a new server on any
  computer. A restore that's interrupted is finished at the next start, and one that v0.5 left halfway is undone. Tried
  with a real Paper 1.21.10 server that ran, slept and was restored; v0.5's backups of servers only in tests of the format.
- **Game rules**: every rule the world has, also those of mods, with the game's own names in the app's language. One that's set
  goes to all dimensions, and waits for the start when the server is stopped. Tried for real on Paper 1.21.10 and Vanilla 26.4.1.
- **Worlds**: switched and made while the server runs (it starts again for that), uploaded as a zip or a folder and downloaded
  from any computer, deleted and put back. Each shows its size, seed, version and when it was last played, and warns when it's
  newer than the server. Tried for real on Paper 1.21.10 and 26.3, on the web and natively, but not yet with the system's own file dialog.
- **Add-ons**: one page with the plugins, mods and datapacks of a server on any computer. They're found in Modrinth and come
  with what they need, or are uploaded. Every file is recognized, however it got there, and says when there's something newer or
  that it's for another version. Tried for real: Paper 1.21.10 with four plugins and a datapack, and Fabric with a mod. NeoForge and
  Forge take the same path, but weren't tried.
- **Resource packs**: another kind on the Add-ons page. Players download one from Modrinth or any link, which is checked first.
  Tried for real on Paper 1.21.10, without a player who joins.
- **Pumpkin**: a server for Minecraft in Rust, which is chosen below Paper. Its players, bans, options, chat, map, backups and its own
  settings are where the others have them. Tried for real with 0.3.1: setup, starts, all pages, a backup while it ran, and changing from Paper
  and back. No player joined it. It opens Minecraft's worlds, but Minecraft reads what Pumpkin saved as empty, so each has its own world.
  It sends its makers usage data unless that's turned off on the Loader page. Before a release, the store listing's services
  should name it.
- **Modpacks**: one from Modrinth is chosen like any other server software, for a new server or one that's there. It brings the
  software it needs, is updated with one button, and goes away again when something else is chosen. Mods someone added stay when
  it's updated. Tried for real: Vanilla Perfected and Prominence II (460 MB, 370 mods) on Fabric, and Cobblemon on NeoForge, updated
  from 1.8.3 to 1.8.4. All three started. One can also come from a `.mrpack` file, which was tried with a made-up one on Fabric 1.21.4.
- **Its files and logs**: files are browsed, edited, moved, uploaded and downloaded as in Drive. Saving says when someone else, or
  the server, changed the file meanwhile. Every session's log is read and searched, and the current one goes on as it's written.
  Tried on Paper 1.21.10, in both windows.
- **Its software and version**: the Versions page. The new software is made beside the server's files and
  swapped in at once, so a failed or interrupted change leaves the server as it was. Tried for real: one
  world went from Fabric to NeoForge to Paper 1.21.10, and the panel was killed in the middle of an install.
- **Drive**: the files of all computers, as icons or a list, with the same menus, keys, dragging and undo
  in the app and in a browser. New folders, renaming, moving and copying (also to another
  computer), duplicating, uploading files and folders by drop, paste or picker, saving files, and folders as a zip.
  What's deleted waits in one trash for 30 days and can be put back. Transfers go on when the page is left
  or a connection breaks. Tried between two computers and at a phone's width with touch.
- **Linked folders and disks in Drive**: any folder of any computer can be linked where it is, and disks show up
  by themselves, with a way to eject them and a warning when one is pulled out before. Disks are Linux only
  so far. Tried with folders mounted as disks and a stand-in for `udisksctl`, not with a real stick.
- **Search, Recents and Starred in Drive**: each is one list of the files of every computer. A search looks in
  the names of everything, or in one folder, and shows what it finds as it goes. A star stays with its file when
  that's renamed, moved, or deleted and put back. v0.5's stars and recent files are used as they are.
- **Backups in Drive**: any folder of any computer can be backed up by itself, every hour to every week, to a USB drive,
  another computer or the same one. The window shows a folder as it was at each backup, marks what was deleted or changed since,
  and puts back a file or everything. Backups go on without a window. v0.5's are read and gone on with, and it can read these, also between a v0.6
  and a v0.5 computer, both ways. Tried
  with folders mounted as disks, also with one gone when a backup was due, not with a real drive.
- **Backups online**: Settings adds an S3 bucket, Google Drive or Dropbox for all computers, and shows how much is at
  every place. Tried with stand-ins for all three, never with the real services.
- **Looking at files**: photos, drawings, PDFs, Markdown, tables, text and code open over the page, with arrows
  to the next, zoom and details, and folders show small pictures of them. Text can be edited in a game server's files, not yet in Drive. The browser also plays video and audio.
- **Photos in Drive**: the photos and videos of every computer as one timeline by day, with what's in a month, albums, trips,
  places, cameras, screenshots and copies as collections. An album can hold photos of several computers, and a photo stays
  in it when it's moved or renamed. A search reads dates, places, kinds and names in all three languages ("Paris last
  year"). v0.5's albums are used as they are. Tried with drawn photos on two computers, not with a library of thousands.
- **People, pets and things in photos**: when it's turned on, each computer gets the models from Paperboard's registry and looks
  through its photos. People and pets can be named, put together and hidden, and a search finds what a photo shows ("dog on a
  beach"). What v0.5 recognized and every name go on being used. A photo takes about 0.65 seconds, where v0.5 took 1.85 on the
  same computer. Tried with 21 drawn pictures and the real models on one computer, and with stand-ins on two. Not tried: photos of
  real people or pets, a library of thousands, and macOS, Windows and ARM computers.
- **Packages**: Java comes from Paperboard's registry when a server needs it, and only when it's signed.
- **Secrets for panels**: kept by the daemon, in v0.5's file.
- **Blocks, underneath**: a panel says what flows and agents can do with it, in any language that can read and write JSON, and
  Paperboard checks what it's given. The Terminal, Bot Creator, Drive and Game Server have theirs, with v0.5's names, so that
  saved flows can go on. Drive tells flows of disks and files that come and go, Game Server of servers, players, chat and backups.
  Tried for real through `papercrane mcp`: a script made a Paper 1.21.4 server from nothing, started it, set its options and
  rules, let a player in, backed it up, gave it a plugin and exported its world. Flows themselves can't run yet.
- **Paperboard's folder**: Settings moves it, or has Paperboard use another one, as in v0.5. The window goes on without a
  restart. Tried on Linux, also from one disk to another; never on Windows or macOS
- **How Paperboard looks here**: Settings has v0.5's General, Appearance, Endpoints and Help pages, in the window and in browsers: the
  language, the theme, animations, blur, running at startup, other addresses for online services, and reports of issues with the scrubbed
  ends of the logs. v0.5's own files keep them. Reports were only sent to a stand-in, and running at startup was only tried on Linux.
- **Bot Creator**: bots of every computer in one list, added with v0.5's steps for each platform, with their overview, commands,
  servers, invite and configuration. Its pages were laid over v0.5's in the browser and in the window, light and dark, and at a
  phone's width in the browser: they're the same but for a pixel here and there, and what's behind a dialog isn't blurred in the window.
- **Bots, underneath**: bots for Discord, Telegram and Slack log in, come back after a dropped connection or a restart, have
  their slash commands, and do all that v0.5's blocks did with them. v0.5's bots and tokens are used as they are. Only
  tried with stand-ins for the three, never with a real token.
- **PaperUI** in Rust, as far as these need it, in light and dark. The web page uses
  `packages/paperui`.
- English, Spanish and French.
- **The library**: panels are found, added, updated, disabled and removed, on every computer, from the launcher, Settings and
  blocks. Tried with a stand-in registry (`scripts/dev/registry.ts`). Only tests had several computers.

- **Paperboard Cloud**: signing in from the launcher, and v0.5's Account menu with plans, billing, computers, devices, passkeys and
  connected apps. A first plan opens the page to pay on, and a bigger one asks with the amount that the saved card is charged. Once linked, a browser anywhere reaches every computer of the group with a passkey, and AI apps what they're allowed.
  `papercrane cloud link` does it without a window. Tried against a stand-in that runs v0.5's own code for the browser's side, never against
  the real Cloud. Its site has to show the new page before anyone can use it from there.

## Partly

- **Terminal**: dashed and diagonal lines come from the font, so they can have gaps.
- **Game Server**: Factorio's server only exists for Linux with an x86 processor, and those of every game from Steam for x86 too. Those from Steam were only tried on Linux, and never with a real player on. Of Steam, signing in with an account is missing. A change of software
  warns that plugins and mods may not survive, but only the Add-ons page says which, afterwards. A plugin that needs a newer
  Java isn't noticed before the server says so. After a restart
  of the panel, the console and the chat have what the server printed, but not the panel's own lines. The chat keeps the last 300 lines, where v0.5 keeps 1000. Players from
  Bedrock Edition join through Crossplay and are whitelisted by their gamertag, which no real server was tried with. Floodgate for Paper isn't updated from the Plugins page. Players of a world from before 1.13 have no stats.
  The map is there from 1.18 on, and follows players whose server answers `data get`, which no real server was tried with.
- **Looking at files in the app**: only settings files and JSON have colors, no selecting text in PDFs and Markdown, and video, audio,
  fonts, 3D models and archives open with the computer's own programs instead. What's behind isn't blurred.
- **Drive**: missing are disks on Windows. New photos are only looked for, and so recognized, while someone looks at photos. Emptying the trash is offered when it's empty too. Closing the app during a transfer
  ends it without a question, which a browser asks.
- **Packages**: v0.5 made some of them on the computer, from a recipe. Of those, only what's put together from `.tar.gz` and `.zip` files
  can be got, such as SteamCMD, or a single file. They update when nothing of the panels that use them runs. Zip files, which Windows gets, were only tried in tests.
- **Settings**: Disable blur only changes browsers, since the window has none, and
  both of those switches start off on a computer without a graphics card, where v0.5 turned them on.
- **Bot Creator**: missing is what it says about Blocks when that isn't there or a bot is deleted: this
  waits for the Blocks panel.
- **Agents** (`papercrane mcp`): works with all panels that have blocks, also on other computers. Against v0.5, missing are
  its web address (over SSH, `ssh <host> papercrane mcp` does the same). Only tests and scripts have used it so far, no AI app.
- **Motion**: the window moves by the times and eases in PaperUI's `motion.css`, but can't make a part of it larger or smaller, so
  what grows as it comes in only fades and rises. The logo doesn't turn at launch, and the system's own switch for less
  motion isn't read, only the one in Settings. Opening and closing a panel has no motion, as Pxl decided on 2026-12-25.
- **The window**: its round corners and shadow are its own on Linux, tried on Wayland and X11. The Mac's menu bar was tried on an Intel Mac when it had less in it: Hide, Minimize, Full Screen, Close, Cut and Select All came later and weren't clicked.
- **PaperUI in Rust**: only the components in `packages/paper/src/component.rs`.

## Missing

- The Blocks panel: its canvas, and what runs flows
- Offering this computer's panels to v0.5 ones is left out on purpose: they know from the shared list which there are, and
  couldn't open the pages
- From the CLI: the screen it opened in a terminal, `--start-pairing`, `--no-auth` and `status --json` are left out on purpose
- Panels in the real registry, which the first release puts there

## Not tested

- Backups in a real bucket, Google Drive or Dropbox
- macOS with someone in front of it. On Apple silicon (macOS 27.3), all tests pass, and the window was driven from within, with its
  screen locked: Home, Settings, Drive with a disk that's plugged in, the Terminal, and Minecraft, Factorio and Terraria servers.
  What the system draws or asks wasn't seen: its menu bar, the Dock, notices, file dialogs, and its question about the local network
- On a Mac, the servers that are for Linux with a player on them, and Valheim from Paperboard's own setup on Apple silicon. SteamCMD needs
  Rosetta there, and the registry doesn't have it for that yet (`services/origami/scripts/update-steamcmd.ts` does, and
  `update-sourcemod.ts` has SourceMod for Macs). Palworld, Rust, Team Fortress 2, Garry's Mod and Counter-Strike 2 were never tried on
  Apple silicon, nor from Paperboard's own setup on any Mac
- Typing to Counter-Strike 2 on Windows
- The gate and the release workflow on real runners, so also releases for arm64 and with Microsoft's compiler, and the MSI
- Installing a deb or rpm with a system's own tool, and updating from one. They were unpacked and run from a folder
- Setting up a Windows computer or a Mac over SSH, or from one of them. The PowerShell that Windows gets was only read
- The window and its tray icon on GNOME, X11 and Windows, and closing to and coming back from the Dock on macOS
- Windows itself. It's built on Linux, and the tests of the daemon, Drive, Settings and Bot Creator pass
  under Wine. The Terminal's shells, Game Server and the native window weren't tried
- Browsers other than Chrome, and real phones. Saving a file in Safari depends on its service workers
- Dropping files from another program on the native window, and the system's real file dialogs. A stand-in
  answered for those
- Shells other than bash and zsh
- A person joining one of the servers with the real game, and downloads through a proxy
- Input methods for Chinese, Japanese and Korean, and screen readers
- Networks with IPv6 only. A Mac and a Linux computer were paired by address and used each other's Drive in one direction, as macOS
  kept the Mac's own connections from the network. Finding each other was tried with a small program there
- Opening a link from the native terminal, and the app and a browser on one shell at once

## Measured

On 2026-12-25, release builds on Linux x64 in a virtual 1440×900 desktop, with a new data folder, the default Home and the real Game Server,
Drive, Bot Creator and Terminal. Memory is PSS, which counts shared pages once. [The baseline](baseline.md) says how v0.5 was measured.

| | v0.6-exp | v0.5.0 |
|---|---|---|
| Launch to the first frame / window | 107 ms (104–117, 10 runs) | 451 ms (429–572, 12 runs) |
| Launch to Home with its panels | about 170 ms, by when it's last drawn | 570 ms (539–688, 12 runs) |
| Starting the server | under 2 ms (15 runs) | 105 ms (93–108, 15 runs) |
| Memory at Home, everything | 86 MB | 475 MB |
| Memory with a terminal open, everything | 95 MB | 514 MB |
| Memory with every panel opened once, after printing 250 MB | 170 MB | |
| Memory of the server, no panel used | 12 MB | 212 MB, with its panels |
| CPU while idle, Home / terminal / server | 0.7% / 0.2% / 0.1% | 3.3% / 0.15% / 0.2% |
| Printing 50 MB with `cat` | 0.66 s (0.61–0.99, 5 runs) | 1.77 s (1.60–1.95), and 13 of 20 runs lost the end |
| App and daemon on disk | 86 MB | 338 MB |
| Download: AppImage, deb, rpm | 33, 27, 21 MB | 138, 112, 97 MB |
| Download: server alone | 15 MB | 52 MB |
| Download: Game Server, Drive, Bot Creator, Terminal | **12.5**, **13.8**, **6.5**, 2.6 MB | 6.4, 11.7, 6.4, 4.3 MB |

Bold is where v0.6 is worse: Game Server's download is twice as large, since each panel is a program of its own with everything in it.
The AppImage takes 176 ms to its first frame (172–197, 8 runs), as it unpacks itself.

Read these with care:

- v0.6 only runs a panel once it's used, while v0.5 always runs all five. So the memory with every panel opened is the fairer one,
  and Blocks isn't in it.
- A terminal keeps what it printed: the window grew from 71 to 115 MB with 250 MB of it. v0.5 wasn't measured that way.
- The two were timed by different scripts. v0.6 is timed to its first frame, v0.5 to its window being there. `cat` is timed in
  the shell for v0.6, which is at most 1 MB ahead of the screen, and on the screen for v0.5.
- v0.6's memory and CPU are from one run each, 10 seconds after opening instead of a minute.
- Not compared with v0.5: long lists, and files going to and from Drive.

On 2026-12-26, before and after a night of work on it, with builds that weren't as optimized, so only for comparing with each other:

| | Before | After |
|---|---|---|
| Launch until the first frame is on screen | 170 ms (8 runs) | 131 ms (8 runs) |
| CPU while idle at Home: window and server | 1.7% | 0.2% |
| 1 GB from one computer's Drive to another's, both on this machine | 3.5 s | 2.0 s |
| Scrolling a text of 1 MB | 73% of a core | 22% |

A folder with 10,000 files opens in about a quarter of a second, and scrolling it takes 14% of a core.
