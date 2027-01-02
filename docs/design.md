# Paperboard, rewritten in Rust: design

Version: **v0.6-exp**, unreleased. v0.5 is in this repository's history, up to `28d9b840d`.

The rule for every part: keep what people see and rely on, and drop the machinery around it. Fewer
lines means fewer places for problems. If a part can't say its user-facing job in one sentence, it
doesn't get rewritten.

## Processes

```
 app ──────┐                       ┌── panel: terminal
 web page ─┼── daemon (per computer) ── panel: drive
 app ──────┘        │              └── panel: ...
                    └── daemon on another computer
```

- **daemon**: owns the socket, starts panels, passes frames along. It never looks inside a view.
- **panel**: one program per panel per computer. It holds its state *and* describes its UI.
- **app**: draws what panels describe. It holds only what belongs to a window: focus, scroll
  position, text being typed, animation.

Today every panel is a web page *and* a service, with a contract, a client, a cache and
reconnection between them. Here a panel's state and its UI are in one process, so that whole layer
is gone. A view on another computer or on a phone is the same messages over a longer wire.

## What outlives a panel

A shell or a game server has to go on when its panel crashes, when the daemon restarts, and when
Paperboard updates. So neither of them holds it. Each such program has a **keeper**, a process of
its own that does nothing else: `papercrane keep`. It holds the program's terminal, or its plain input and output, and the last
200 KB it printed, in 1.3 to 2.7 MB of memory. It replaces the Go supervisor.

- **The panel talks to its keepers itself** (`packages/paper/src/keep.rs`), over the frames below. The daemon
  has no part in it, so there's no list of workloads to keep in step.
- **The keeper's folder is the record**: `keep/<panel>/<name>/` is there for as long as there's
  something to come back to. A program that ended while its panel was away is kept until the panel
  has heard so.
- **A program that the computer ended leaves its folder**, whether it shut down or lost power, with the last thing that its
  panel noted. The panel's next start finds that (`Found::Lost`), and Game Server starts such a server again.
- **It's gone before anyone hears that it ended**, so a restart never runs two at once.
- **An update leaves keepers alone.** They run the version they were started with until their program
  ends. A service manager must not end them with the daemon (systemd: `KillMode=process`).
- **A keeper whose daemon was started by an app** ends its program 30 seconds after that daemon is
  gone, unless another one started.
- **What v0.5 left running is taken over** when the daemon starts (`apps/daemon/src/older/programs.rs`): a keeper stands
  before v0.5's supervisor instead of starting a program, under the name v0.5 gave it. Terminal's names are the same.
  Game Server knows the older ones (`older.rs`), so a world never runs twice.

## Servers for Linux on a Mac

Some game servers are only made for Linux on Intel. On a Mac, each runs in a small Linux of its own (`packages/linux`):

- **It's a program like any other.** Game Server starts itself with `linux` and the server's command, and that process has the server's
  input, output, signals and end. So keepers, consoles and everything else know nothing of it.
- **macOS does the hard parts**: its Virtualization framework runs the Linux, and on Apple silicon it translates what's for Intel. That's
  part of macOS 27. Before that it comes with Rosetta.
- **The Mac's folder of the server is at the same path in there**, so what a game writes down holds on both sides. Its ports are the
  Mac's: what comes in there is passed on. To the server, all players come from one address.
- **It's put together from Alpine's kernel and Debian's programs**, 68 MB that come from their makers and are checked against the sums in
  `src/lib.rs`. What changes in that Linux itself is only in memory.
- **`low/low.rs` is for Mono**, which Unity's games and Terraria have. It wants memory in the lowest 2 GB, and macOS's translation passes over
  that wish.
- **`low/curl.rs` is for Team Fortress 2**, which only turns that library on and off, but doesn't start without it.
- **A game that's in a terminal on Linux is in one there too**: Source's print late and read nothing without. The Mac's own then passes
  everything on as it is.
- **What only the panel uses stays private**: such a port, as Rust's for commands, is open at `127.0.0.1` alone.
- **The program has to be signed for it**: a panel with an `entitlements.plist` is signed with that on a Mac, also ad hoc.

## What comes from the web

- **Everything goes through `fetch/`**: small records, and files that are checked against the checksum
  their maker publishes before anything uses them. Only over https, wherever a redirect leads. What
  goes wrong is data, and is said in the language of whoever reads it.
- **A panel names the services it uses** in its manifest, and is told where each is, since a person can
  have chosen another address.
- **Packages** are what several panels run, such as Java. A panel asks for one by name, and the daemon
  gets it once, however many ask (`apps/daemon/src/packages.rs`). It has to be signed for its name, version
  and system by Paperboard's key, and nothing in it may lead out of its folder. One that only its maker may
  hand out, such as SteamCMD, comes from there. The signature then also covers which of its files go where.
- **What isn't finished isn't there.** A package or a server is made in a folder of its own and moved in
  at the end, so stopping it, or losing power, leaves nothing that looks ready.

## A panel is any program

Ours are written in Rust, but that isn't what makes something a panel. Only this is the contract,
and nothing in it may depend on Rust:

- how it's started: an executable in the panel's folder, with the socket's address and a one-time
  token in its environment
- the frames below, and the JSON in them
- PaperUI: its component names, props and token names

Panels are separate processes, not libraries in the app: one that crashes restarts alone, and one
built with another version still works. The cost is one hop per event.

v0.5's panel API isn't kept: it was for panels that were web pages.

## PaperUI is the spec

A panel sends a tree of PaperUI components whenever its state changes. `packages/paperui` stays the
source of PaperUI, and there are two ways to draw that tree:

- **The app** draws it natively with GPUI, in `packages/paperui-native`.
- **The web client** draws it with `packages/paperui` itself. Text input, screen readers and phone
  keyboards are the browser's own, which a canvas would have to imitate.

What keeps the two together:

- `packages/paper/src/component.rs`: the components and props, by PaperUI's names. A handler prop holds any
  JSON, which comes back unchanged when the component is used.
- `packages/paper/src/names.rs` and `packages/paperui-native/src/tokens.rs`: the values props accept, and the tokens for
  light and dark. `scripts/dev/paperui.ts` writes both from PaperUI's own source.
- `scripts/dev/fonts.py`: PaperUI's fonts, cut into the weights the app uses.

A component gets here when something in the app needs it.

**Words with looks** are one string with a terminal's own color codes, which every language can write:
`PaperText`, a console's lines and `PaperStyledInput` take them. `packages/paper/src/styled.rs` and PaperUI's `utils/ansi.ts`
read and write them. A color that can't be read on the theme is drawn as light or dark as it has to be.

**What stays in the window** because it needs every frame: scrolling, text editing, animation, and
terminals. A field says what's typed with each change, and doesn't take back what a panel sends about an
earlier letter, or a slow line would undo what's typed since. A panel sends a terminal's bytes as a stream, and the window
emulates and draws it. A console reads its lines from a file, a line of JSON each, which goes on for as long as it's shown.
Custom drawing (the Blocks canvas) sends shapes, and drags are answered in the window.

## Why GPUI

Tested with 0.3.0 on Linux, 2026-12-23: PaperUI's fonts and icons draw right, a window uses 34 MB of
its own memory, and jumping through a list of 100,000 rows takes about 4% of one core.

- It draws natively on Linux, macOS and Windows, with a web and an experimental iOS backend.
- It has flexbox, which is what PaperUI's styles are written in, and AccessKit for screen readers.
- It's before 1.0 and its API still changes, so it's used in `packages/paperui-native` and `apps/paperboard` only.

Known gap: it doesn't set the axes of variable fonts, hence `scripts/dev/fonts.py`.

## Wire

One frame, over anything that carries bytes in order:

| bytes | |
|---|---|
| 4 | length of what follows, little endian |
| 1 | kind: 0 control, 1 view, 2 stream |
| 8 | view ID, 0 for control |
| rest | JSON for control and view, raw bytes for stream (first 4 bytes: stream number) |

- The daemon reads control frames. It routes the others by view ID without decoding them, so what a
  view can say changes without changing the daemon.
- JSON fields have defaults, and unknown ones are skipped: old and new sides can talk.
- What's said is in `packages/paper/src/message.rs`: `Control` with the daemon, `ViewMessage` between a panel
  and a window.
- **Streams** have a window: the receiver confirms what it has drawn, and the sender stops at 1 MB
  unconfirmed. A program flooding its output can't fill memory or freeze anything. When several
  windows show one terminal, a slow one is skipped and later shown the end of the history. The shell
  waits only when all are behind, and 2 seconds at most.

On the same computer the bytes go over a Unix socket in the data folder: `sockets/daemon-v1.sock`,
or one in the runtime folder when that path is too long for a socket. On Windows it's a named pipe,
and that file holds its name, which is new each time. Only its owner can open it, so it needs no
pass. The program that connects to a pipe checks that it's its owner's too, since anyone can take
the name of one that's gone. A side that's done says so with a length of 0, because a pipe can't
close in one direction. An app that finds no daemon starts one, and that one ends 5 seconds after the last
app has left.

## Far away: a browser, another computer, Cloud

Paperboard v0.5 grew from one computer outwards, and Cloud came last. Here a window that is far away
is the normal case, and the one on the same computer is a fast version of it.

- **Nothing of this computer's in a view.** A view never holds a path, a port or an address for the
  window to open. What it needs is sent: an icon is named by its hash and asked for once.
- **Small and in one direction.** A window needs no answers to draw. The panel says the whole
  tree when its state changes, and the `paper` crate sends the smallest part that has everything
  that's different (`Change`, with a JSON pointer). A panel without that can send all of it (`Show`).
  Typing, scrolling and dragging happen in the window.
- **A connection may break at any time.** The daemon keeps the views of a window that dropped for 60
  seconds. Coming back with the `key` from `Welcome` goes on with them, and each is shown again as
  it is now. An open dialog is still open, and nothing is replayed.
- **Silence is noticed.** Windows ping every 15 seconds; one that says nothing for 45 is gone.
- **Who's there is settled first.** Any connection but the daemon's own socket has to prove itself
  before it's told anything.
- **What carries the bytes doesn't matter.** A WebSocket is used as a plain pipe, whose message
  borders mean nothing. The Cloud relay carries the same bytes, encrypted from end to end, so it
  never knows what a view is. Trust stays with the two computers, as in v0.5.

**Commands** such as `papercrane status`, `pair` and `closeall` are apps too: they connect to the daemon's socket, and say
and hear what the window does (`apps/daemon/src/running.rs`). `Control::End` ends the daemon in the same way on every system,
since on Windows a program that has no window can't be asked to.

**The browser on this computer** works today. `papercrane web` prints an address with a pass that's
new each time the daemon starts. Nothing listens until someone asks for it. The page drops the pass
from the address bar, and the server refuses requests that name another host or come from another
site.

**Paperboard Cloud** (`apps/daemon/src/cloud/`) speaks v0.5's protocol, so its relay and its site stay as they are. A session that a passkey
began comes into the hub as a connection like any other (`Place::Cloud`). It may use every panel, but not change the group or the account.

- **The computers decide by themselves.** What Cloud says is `Untrusted` until `codec.rs` read it, and proves nothing until `door.rs`,
  the only file that signs or checks a signature, gives back a `Verified`. Only `trust.rs` keeps what's trusted, in `local/cloud.json` and the
  shared list. A 401, a missing row or an unlink that Cloud talks about changes none of it. `packages/testkit/tests/door.rs` holds the code to that.
- **Linking** is for the whole group, with one touch of a passkey on Cloud's page. The computer checks that touch against a secret that Cloud
  never sees. An unlink holds at once and reaches every computer, whether Cloud answers or not.
- **An AI app** that someone allowed there gets `apps/daemon/src/mcp.rs`, and each call is held against the grant that the passkey signed.
  It passes on only files that blocks gave it, since a path of its own choosing would read anything on the disk, and a block that
  opens a folder to it is dangerous.
- **The account** is Settings' to draw (`panels/settings/src/account.rs`, the place `account`), and the daemon's to ask for: only
  `account.rs` there has the session, which is a secret. What needs a passkey is done on Cloud's site, in the browser.
- **The page in a browser** (`apps/web/src/shell.tsx`) takes any `Line`, so Cloud's site shows the same one over its relay with `show(way, root)`.
- **Which Cloud** is built in with `PAPERBOARD_CLOUD_URL` and `PAPERBOARD_CLOUD_APP_URL`. Without them there's nothing of it to see.

The tests run it against `apps/daemon/tests/cloud.ts`, which has v0.5's own code for the browser's side, and lies when told to.

## Several computers

Paired computers act as one. The group and its trust are v0.5's own: the same list
(`local/shared.json`), certificates, pairing code and protocol, so the two versions pair with each
other. The code is in `apps/daemon/src/group/`.

**One panel, many computers.** A window only ever talks to the panel on its own computer. That panel
calls itself on the others and shows everything together, as the Terminal does with its tabs.

- **A line** is a view between a panel and its copy on another computer. It carries JSON and streams
  of the panel's own making. The daemon doesn't read either.
- **The daemon keeps lines up.** Both ends hear when one is there. When it breaks they hear why, and
  the daemon tries again by itself, 30 seconds apart at most, until the panel hangs up. Nothing said
  before counts on the new line, so there's nothing to replay.
- **Flow control goes from end to end**: what was drawn is confirmed all the way back to the shell.
- **Shared values** are the few things a panel has in common everywhere, such as the order of its
  tabs. They're in v0.5's files and merge by its rules (`apps/daemon/src/group/shared.rs`).
- **It's the same for every panel** (`packages/paper/src/everywhere.rs`). A panel says what its state, its
  changes and its streams are. `Everywhere` holds every computer's state, sends a change to the
  computer it's for, passes that one's streams to the windows here, and tells the window when it
  didn't work. The panel does a change that's for itself in the same way, whoever asked. A new panel
  is therefore on every computer from its first line, and Terminal and Game Server have no code for it.
- **What takes looking up goes only to who looks.** Every computer knows a panel's `State`, so that
  stays small: a server and how many are on it, but not everyone who ever joined. A panel names what
  else there is to know (`State::Look`, such as a server's players) and what that's like (`State::Seen`).
  A window says what it looks at, on which computer. That computer finds it out and sends it while
  someone looks, also when a line comes back. A folder in Drive would be one too.
- **What didn't work is taken back.** A window shows a change before it's done. When it fails,
  `Everywhere::undone` names that change, so only what it showed goes back.
- **Pictures go by what's in them.** A panel puts a hash in the tree, and a window that doesn't have
  that picture asks for it, wherever it is.
- **What went wrong travels as data** (`Trouble`, `Loss`), and is put in words in the language of
  whoever reads it.

Between computers it's TLS 1.3 on port 45464, which is open only while there are other computers, a
code shows, or one is being added. A computer that offers `paperboard-frames/1` gets the frames above.
Anything else is v0.5's JSON, which is also what the group itself always speaks. A v0.5 computer can
be in the group, but its panels can't be used from here.

**A program's own settings files** may be written by the program too, so a panel doesn't write them
while it runs. Game Server keeps what's set for later in its own settings (`pendingOptions`), shows that
as the value, and writes the file once the program has ended or before it starts.

**Setting one up over SSH** (`apps/daemon/src/group/setup.rs`) is the daemon's, so that a browser can have it done too. `ssh.rs` runs the
computer's own `ssh`, which reads the person's SSH config, keys, agents and known hosts better than any copy of it would. One
connection stays open for all steps. What `ssh` asks, it asks a helper (`SSH_ASKPASS`), which is `papercrane` itself and passes the
question on to the daemon through a socket that only this account can open. So a password is never in an argument, a file or the
environment, and a new host key is a question to the person. `remote.rs` has the few commands that run there, for a shell and for
PowerShell, and `release.rs` says what's to be installed for which system. What's said by the other computer is never a command here:
its certificate, which it says over SSH, is what pairing holds it to before anything about the code is sent.

**Ports** that panels use are kept in v0.5's `ports.json` (`apps/daemon/src/ports.rs`), so a panel gets the same ones back, stays off those
of others, and a computer's page can list them.

**Finding each other** is v0.5's multicast DNS (`apps/daemon/src/group/nearby.rs`). A computer announces
itself only while it shows a code, and looks only while someone is choosing which one to add. What's
found is never trusted: it saves typing an address, and the code proves who is there. `"nearby":
false` in `local/network.json` turns both off.

**After a start**, a computer lets another in once the rest had the chance to say that it was removed.
Each is waited for 15 seconds at most.

**Settings is a panel**, with the ID `settings`. It's the only one that may change the group, and it
opens from Home's corner instead of its grid. A browser with the pass can use it, as it can a shell.

**How Paperboard looks** belongs to the daemon, in v0.5's `local/app-settings.json`: `Preferences` tells it to every window
after `Welcome` and whenever it changes, and only Settings may ask for another (`Prefer`). A page for a browser is stamped with it
before it's sent, so that it never shows in the wrong theme first. A language that someone chose replaces the one that a window asks
for, and when it changes, each open view is opened again in place: `Opened` for a view that a panel already has only means a
new language. Where online services are (`local/endpoints.json`) goes the same way, with `Installed` and `ChooseEndpoint`. A file
that can't be read is said, never replaced by the defaults.

## Files

Everything that's a file or a list of them goes one way: downloads, uploads, copies between computers
and what's in a folder. The code is in `packages/paper/src/files.rs` and, for browsers, `apps/web/src/files.ts`.

- **Whoever wants a file fetches it.** `Fetch` names it and a stream. The answer is `File`, then its
  bytes on that stream, and nothing at all once there are no more. `NoFile` says why it can't be, also
  halfway. It works from a window to its panel, from a panel to a window, and between computers.
- **So an upload is a download.** Files dropped on a window are only offered: their names go to the panel,
  which fetches each. When they're for another computer, that one's panel fetches them from this one's,
  which passes them on without keeping any. `Taken` says that an offer isn't needed anymore.
- **Names start with the computer**: `<computer>/<name>`. What a window offers is
  `<computer>/@<view>/<name>`.
- **A connection may break.** Once it's back, a fetch goes on from where it was. If the file has changed
  meanwhile, it fails rather than being half of each.
- **No faster than it gets there.** How much may be under way starts at 256 KB and follows the
  connection, up to 8 MB, so that what's sent is there in a quarter of a second.
- **A folder's list is a file that goes on**: lines of what's new and what's gone, for as long as someone
  looks. `PaperFileView` holds the names of its lists, and the window sorts them, keeps what's chosen and
  opens folders by itself. Several lists can be shown as one, as the trash of all computers is.
- **A console and a log are files that go on as well**, so one of another computer's needs nothing of its own. What's searched
  for is in the file's name, and the computer that has the log looks for it.
- **A window that's left stays open behind** until what it saves or offers is where it should be. `Left` tells the panel
  that nobody sees it.
- **What arrives is only there once it's whole.** It's written in a hidden place beside where it goes and
  gets its name at the end.
- **Moving or copying** is decided by the window while something is dragged, since only it knows the keys
  that are held.
- **Keys are the menus'.** A file view does what its menus say, by the `keybind` on each item.

**Saving** is up to the window: the app asks where with the system's own dialog, and a browser gets it as a
download, through a service worker (`apps/web/public/files.js`), so it's never whole in memory. A video plays the
same way, by the parts that the player asks for.

**Looking at a file** is up to the window as well, so a panel with files gets it for nothing. It says where the
files of a list are had (`PaperFileView.sources`) and which of its buttons stand beside one (`file_tools`).
The window has the arrows, zoom, pages and details. What it can't show, the app opens with whatever the
computer has for it, on a copy that can't be written to and is gone when the app next starts.

**Text can be edited** where it's shown, if the panel asks for what's saved (`on_save`). The window sends the new text along
with what it had read, and the panel refuses when the file isn't that anymore, so nobody writes over someone else's work.
A panel that can take a change back says so with `Taken`.

**A panel with a folder** has all of this from the `folders` crate: the list that goes on, new folders, names, moves, copies,
what's brought from elsewhere, and the question about names that are taken. Drive's places and a game server's files are both a
`Folder`; a panel only says which.

**Small pictures are made by the computer that has the files** and fetched when they come into view
(`FileRow.picture`), so a folder of photos far away isn't sent for its icons. The `pictures` crate reads photos,
drawings and PDFs for that and for the app.

**Files from many folders** are lists like any other: Drive's search, Recents and Starred. Each computer lists its
own, with the place before each path (`recent`, `starred`, `search/<JSON>`), and says where a file is in
`FileRow.place`. The window shows the lists of all computers as one. What's done with a file there is done where
it is, so nothing else in Drive knows of such lists. A list that takes long says so in a `note`, and is shown
before it's whole. A row's `tags` choose between menu items that are only for some files (`tag`, `untagged`), such as
adding a star and removing it.

**Photos** are lists of files as well, so they have the same menus, keys and preview. Which ones a list holds is a `Which`,
in the list's name: all of them, an album, a day, a city, what a search asks for. Each computer answers it for its own photos,
and the window shows the answers as one, under a heading per day. A collection's card is a `Sum`: how many, from when to when,
and a few of its photos, added up over the computers. The rows only say how wide a photo is, so the page has its shape before
any picture is there.

**A search of photos is read once**, by the panel of the window it's typed in, since only that one knows the language and the
names of all albums. What it means goes to the others as a `Which`, not as text. So two computers can't read it differently.

**An album** is kept by every computer that has photos in it, under the same ID, with only its own photos. Nothing has to be
in step when one is away. Of its name, or that it's deleted, the latest change counts.

**Choosing a folder** is a `PaperFileView` in a `PaperModal` that it fills, since another computer's folders are
in no system dialog. What someone chooses in a view is sent to a panel that asks for it (`on_choose`).

**Disks** are found by the `disks` crate, among what's mounted in `/media`, `/run/media` and `/mnt`. The IDs are
v0.5's, so that what was starred or shared on one stays. `PAPERBOARD_DISKS` names other folders to look in, for
tests: one that empties the trash mustn't reach the disks of whoever runs it.

**Moving between two computers** is a copy, and then the computer that had the originals deletes them, but only if
they're still exactly what was copied (it's asked with a digest of their names, sizes and dates). Whatever goes wrong
in between, both stay. The panel on the computer where someone asked for it sees to that, also when its window is closed
meanwhile. Taking it back is a move the other way.

## Blocks: what panels do for whoever isn't at a window

Agents, scripts, Home and the apps use panels through blocks. It's in `packages/paper/src/blocks.rs`, all plain JSON, so
a panel or a user of blocks can be in any language.

- **A line to a panel.** Whoever uses blocks opens one with `OpenView` and a `by`, to any panel on any
  computer. It's a view like the others: the daemon starts the panel for it, brings the line back after
  either end broke, and doesn't look at what's said. There's no registry that every panel has to fill
  when it starts: nothing runs, and nothing is listed, until someone asks.
- **One question each time**: `BlockAsk` has a number, a language and what's wanted: `list`, `run`, `read`,
  `choices`, `values`, `field`, `listen` or `stop`. The answers have the same number: `progress`, then `done`
  or `failed`, and `happened` each time for what goes on. When a line breaks, what was asked on it is over, and
  whoever listens asks again.
- **What there is.** `list` gives the `Offer`, and again whenever it changed. Names and descriptions of blocks are in English, in the
  code beside what they do, since agents and scripts read them. Errors and the words of widgets are in every language, in `lang`.
- **Whole things.** A value gives all of something, such as a server with who's on it, so it takes one call and not one for each
  field. A type says how it's found: an input takes its ID, its name when only one has that, or the whole thing. When it's none of
  those, the error lists what there is. So a server is an input like others, and which servers can't use a block is in its `group`.
- **IDs are short**: `gameserver:start-server`. A panel has no two commands, values or events with one ID, and types have a
  namespace of their own. People's scripts name them, so once v0.6 is out they stay.
- **Checked once, by the panel's side.** `Blocks::hear` fills in defaults, checks what's given against the
  definition and what's answered as well, and hands the panel only what's left: a `Call`. Dropping a `Reply`
  says that it stopped, so nobody waits forever.
- **A file is where it is.** A `BlockFile` names a path and a computer. It's fetched, by the panel's own line to
  itself there, only when a block reads it. A script that passes a file along copies nothing.
  What's made for a block, such as a zip, is kept for a day.
- **Nobody listens, nothing runs.** A panel asks `Blocks::heard` whether anyone wants an event with these values. Drive
  watches only the places that a script named.
- **A secret is marked, not hidden**: `{"secret": "…"}`. Whoever shows, logs or saves values leaves it out.
- **Paperboard's own** are `dev.paperboard.self`, which the daemon answers. Its `list` has the computer's panels,
  each with whether it has blocks: its manifest says so, so nothing starts to find out.
- **What went wrong while nobody looked** is told by a panel with `Report` (`Panel::reports`): what didn't work and
  why, in every language, since nobody asked in one. The daemon keeps it until the panel says it's fixed or someone
  dismisses it. It's a value of Paperboard's own blocks, `problems`, that can be listened to: an app shows those of all
  computers over the same lines that scripts use, so there's no second way to get them. What's wrong with a panel that isn't
  there, which has no tile, is told as Settings'.
- **Agents** use them through `papercrane mcp` (`apps/daemon/src/mcp.rs`), which an AI app starts. It's a user of blocks like
  any other, on Papercrane's own socket, and made only from what panels offer. Its tools are looking, reading,
  running, and running what can't be undone, so an app can ask before some and not others. Each call is a connection
  of its own: dropping it stops what was asked.
- **Several in a row** are one call with `steps` (`doing.rs`): commands and values in order, until one fails, where `"$1"` is what
  step 1 gave. Every step is checked before the first is run, and each needs what its own tool does. There are no loops or
  conditions: that's a script. After 45 seconds a call says how far it is and the work goes on, for `wait_for_run` to ask after.
- **Scripts** are kept by Settings (`panels/settings/src/scripts.rs`), which lists every computer's in a tab and has blocks for them. It
  runs without a window while one is on. Each is a folder in `files/settings/scripts`, with a `script.json` that says what it does, who
  made it and whether it's on, and runs with a keeper, so it goes on when Settings or the daemon starts again. What they use is what
  the computer has: Settings only finds the language's program, by the PATH that a login shell has. What one printed is for agents, by
  a block. People see how it's doing, and a count beside Settings on Home once it keeps failing.
  One that ends is started again, later each time. One that ended right away without an error was done, and is turned off.
- **What a script uses blocks with** is `paperboard.ts`, which Settings writes beside it (`packages/paperapi/src/client.ts`, which npm has
  as `@mileniumhq/paperapi/client` for other apps), or `papercrane blocks`, `run`, `read` and `listen` in any language (`using.rs`).
  Both are on that same socket, connect again by themselves and go on listening.
- **An agent adds a script** with `add_script` of the MCP, which has it say what model and agent it is. `script_guide` is the page of
  PaperDocs.
- **An agent makes a panel** with four more tools (`making.rs`): the guide, which is a page of PaperDocs, a panel to start from
  (`apps/daemon/starter`), importing it, and using it as a person would. A window ignores props that it doesn't know, so these say
  which ones are wrong, and what a person couldn't read. Cloud's apps don't have them, as they have no files on the computer.

Against v0.5: the Blocks panel with its canvas and flows, which scripts replace, is gone. So are its registry, its stores for files
and for secrets on the way, their leases and their HTTP route.

## Home and its widgets

Home has two halves. The launcher, with the tiles of the panels, is drawn by each client itself, so that it's there even when
nothing else runs. The widgets behind it are the pages of a panel like any other, `panels/home`, which every computer has under an ID of
its own. It knows how they're arranged, which the computers share, and fills a `PaperWidgetGrid` with `PaperWidget`s; the client
only knows how a grid is drawn and dragged in.

A widget is a tree of components that a panel shows for a while, like a page:

- A panel says which ones it has among its blocks (`Offer::widgets`): sizes, options and what those can be.
- Home opens a line to it, on whichever computer the widget is for, and the panel hears `Event::Widget`. It answers with
  `show`, as for a window, and gets what's pressed there back as its own actions.
- The line ends when nobody sees Home, and with it whatever the panel watched for that widget. What a widget shows is kept
  meanwhile, so that Home is never empty.
- `PaperWidget` has a few looks (a figure, rows, a ring, a trend, a message, a place to drop files) and none that fits only
  one panel. What panels do alike with theirs is in `packages/paper/src/widget.rs`.
- **Home passes on what a widget wants from the window**: a notice, a page to open, text to copy. It goes to the window that
  last used the widget, and only its own panel can be opened from it.
- **Files dropped on a widget** (`PaperWidgetDrop`) don't go through Home. The panel answers with `Open` and the offer in `with`.
  The window opens the panel, offers the files anew there and says the action to it, as if they had been dropped there.
- **Times** in a widget are marks in its words, `^` for a time of day and `&` for a time as short as a list has it (`packages/paper/src/lang.rs`), so
  that the window keeps them right and the panel says nothing while time passes.

## Backups

The daemon makes them for every panel, so a panel only says which folder, and later which backup
(`apps/daemon/src/backups.rs`, and `packages/backups` for the format). A panel asks through `Panel::backups()`.

- **The format is v0.5's** (its third; its second is only read), so either version goes on with the other's
  backups, on the same disk and at the same time. Each holds what changed since the one before.
- **Two computers can share a place without a lock.** Whoever makes a backup puts its list there first and
  then looks which there are. Whoever removes one removes its record first and then looks for lists. One
  of the two always sees the other.
- **A place** is this computer, another one of the group, a disk, or a service online. Computers keep files for each other as v0.5
  has them do it (`apps/daemon/src/group/files.rs`), so one with v0.5 can hold them too. A disk is known by an ID that's written on it with its first backup, so it's the
  same one wherever it's plugged in, and another disk in the same folder isn't.
- **Places online** (`online/`) are a bucket that speaks S3, Google Drive and Dropbox. People add them in Settings, for all
  computers. The shared list says where a place is, never how to get in. That is in `local/secrets.json`, and a
  computer that lacks it asks the others over their own connection (`backup:location-secrets`), so nobody between them sees it.
- **Signing in** opens the service's page in a browser that has to be on the same computer, because it comes back to
  `127.0.0.1`. The browser's tab waits and says how it really went. Once windows come from elsewhere, such as through
  Cloud, they mustn't offer it. Which services there are depends on the client IDs that a build was given (`packages/online/build.rs`).
- **OneDrive** isn't there: v0.5 has code for it but never got a client ID, so nobody has backups in it.
- **One that's damaged is a row that says so**, and doesn't stop the others.
- **When** is up to the panel. Drive has a list of folders (`protected.json`, v0.5's own) and makes one backup at a time. One whose
  disk isn't here waits, and goes on when it's back. An empty folder isn't backed up: it can be a disk that isn't
  there, and backups of nothing would push out the good ones.
- **A game server is copied while it runs.** It's told to stop saving by itself (`save-off`) and to write everything
  (`save-all flush`), is copied once it says it has, and goes on saving. Only the copy needs that, not the upload. When it stops or crashes
  in the middle, the copy begins again (`panels/gameserver/src/server/backups.rs`).
- **A server is put back whole or not at all.** The backup is brought first, so a place that's away changes nothing. Then a journal
  says what's about to move, and every step is a rename (`src/restore.rs`). One that ended in the middle goes on at
  the panel's next start. v0.5 had the daemon do this for every panel, and went back instead: what it left is undone
  before the panel starts (`apps/daemon/src/older/restores.rs`).
- **Looking back** is Drive as it was: the same view of files, whose list and files come from a backup. What's put
  back goes the same way as what's copied, with the same questions and the same undo.

**A panel that has something to do without a window** says so (`KeepRunning`). The daemon then starts it with itself, and
again ten seconds after it ended by itself. Other panels run while they're open.

**A time** goes into a text as a mark (`paper::lang::when`), and the window writes it out: "today at 9:41 AM", on
the clock and in the words of whoever reads it.

## Mistakes in a program

A panic ends the program (`paper::end_on_mistakes`), so nothing goes on with half a state: the daemon starts a panel again, and
what matters outlives it in keepers and on disk. The exception is reading files from anywhere, such as a photo's decoder, which
runs on a thread where a panic only means that this file has no picture (`pictures::careful`).

## Secrets

A panel hears its own when it connects (`Panel::secrets`) and changes one with `keep_secret`. The daemon has them in
`local/secrets.json`, as v0.5 did, and never gives one panel another's. When that file can't be read, the panel
hears why, and nothing is written over it.

## Panels come and go

- **A panel is a package of the registry**, named by its ID: `<registry>/package/<panel id>.json` says its version, and per kind
  of computer an archive with its SHA-256 and signature. In the archive are `manifest.json`, the icon, the program and what it
  reads. The registry didn't have to change for this. Its list for people (`panels/index.json`) stays too: the library shows what's
  in it and also has a package for this computer.
- **Which panels there are is one list for all computers**: a line `panel/<id>` in what they share. Each computer gets what's
  missing and removes what isn't wanted anymore, now or once it's on again. Which are disabled is each computer's own.
- **Computers get panels from each other**: `runs/<id>` says the newest that runs anywhere, and a computer that's behind asks the
  others of the same system for it (`GET /dav/panels/<id>/<version>/<build>/<system>`, only for computers of the group). The
  registry fills in what none of them has.
- **What the panels keep stays** when one is removed, unless someone says otherwise, and only on the computers that are reached.
- **Updates come by themselves**: a look 20 seconds after the start and every 6 hours. One waits while a window shows the panel,
  and what its keepers hold goes on. A new version is started once, as a trial. If it doesn't come up, the one before is put back.
- **One that's linked** (from `PAPERBOARD_PANELS`, or a link in the folder of panels) is someone's work: never updated or removed
  there. The others get what's in it when it's new: at the start, and with every look for updates.
- **One that someone made** (`apps/daemon/src/own_panels.rs`) comes from a folder or .zip on the computer. It's in a folder of its own,
  `own-panels`, which is what tells it from the registry's. A line `upload/<id>` in the shared list names the very build that all
  computers have, and they get it from whichever has it. Only its next file replaces it, also with the same version. One for another
  system is tried, and said not to run if it doesn't start. Its ID can't be one of Paperboard's or of a panel that's here, or it would get at what that one keeps.
  Nobody reviewed it and nothing holds it back, so Settings says what it can do before it's added, and on its page from then on.
- **v0.5's panels** in the folder count as wanted, so their versions for this Paperboard come in their place.
- **All of this is asked with Paperboard's own blocks**, by Settings, by an AI and by scripts: one way in, on any computer.
  Settings draws the library, a tile's menu and what asks before a panel goes, as places in its view (`library`, `menu/<id>`,
  `enable/<id>`). The app and the web page only have the tiles.

**Papercrane updates itself the same way**, before the panels, unless an app started it: it's a part of that. It's one file with
Settings, Home and the web client in it (`--features page`). The new one has to say its version first, then takes the old one's
place, and the process goes on as the new program. On Windows its service starts it again. The one before stays in
`papercrane.update` beside it until the new one has run for a while, and is put back if that keeps ending. v0.5's servers have
the same folder, so they become this version by themselves.

`scripts/dev/registry.ts` is a registry to try this with: it packs what's built, signs it with a key of its own and serves it here.

## The data folder

v0.5's folder is read where it is. A panel gets `files/<panel id>`, the folder it has now, so a
panel's data doesn't move. What v0.5 stores and says is in [v05-contracts.md](v05-contracts.md).

Settings asks the daemon for another folder. It checks that nothing is in the way, writes v0.5's `location.json` and ends.
A window that finds a move there runs `papercrane move` before it connects again, and shows what that says. So whatever
starts Paperboard next makes the move, also after a crash, and the program that makes it isn't in the folder that moves.
