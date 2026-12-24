# The v0.5 contracts

What a rewrite must read, write or speak to live with v0.5 installs and paired v0.5 computers.

Paths in citations are short: `D/` is `apps/daemon/src/`, `S/` is `apps/daemon/supervisor/`, `P/` is `packages/paperapi/src/`, `T/` is `panels/dev.paperboard.terminal/`. Line numbers are from commit `046f7b07e`.

Every contract carries one of these marks:

| Mark | Means |
|---|---|
| **DISK** | Existing installs have it. Read it, or a person loses something. |
| **PEER** | A paired v0.5 computer sends it or expects it. |
| **PANEL** | Only needed while the rewrite runs v0.5 panels (their JavaScript pages and Node services). |
| **DROP** | Internal to one v0.5 install. Replace it freely, or delete the file on first run. |

*(inferred)* marks what was concluded rather than read.

## 1. Process model

### Startup, in order

1. `papercrane` parses its command: serve (default), `status`, `identify`, `pair`, `closeall`, `mcp`, `cloud-link`, `install-service`, `uninstall-service`, and the internal `--panel-service <module>` (D/main.ts:82-139). **DROP** the internal one.
2. It refuses to start when a daemon already answers for this data directory, proven through `local/crane.json` (D/server/server.ts:131-154).
3. It makes a new host token, 24 random bytes as 48 hex characters, unless a static token was given (D/server/server.ts:174).
4. It loads or makes the TLS identity when it listens beyond loopback (D/server/server.ts:175).
5. It listens. The port is `PAPERCRANE_PORT` or **45464** (D/cli/cli.ts:15), the host `PAPERCRANE_HOST` or `::`. `--no-auth` works on loopback only.
   - Port taken: it stops the old process only when `papercrane.pid` names a live PID whose executable path matches: SIGTERM, 2 s, SIGKILL, 2 s (D/core/pidFile.ts:122-141). Anything else is a startup error.
   - Beyond loopback: HTTPS and WSS on the main port, plus plain HTTP and WS on `127.0.0.1` at a random port. Loopback only: one plain server.
6. Once listening (D/server/server.ts:585-687): adopt running supervisors, write `local/crane.json` (failing to write it aborts), take the network port lines, recover interrupted restores, start panel services, end workloads nobody owns, apply staged packages, advertise over mDNS (TLS only), start backup locations, start syncing with paired computers, start the panel keeper, the Cloud client and the self-updater, then write `papercrane.pid` (not with `--headless`).

### One daemon per data directory

There is **no lock file**. The rule rests on the proof in step 2 and the exclusive port bind. A rewrite should hold a real lock and must still honour a running v0.5 daemon: read `local/crane.json`, dial `127.0.0.1:<port>`, check the proof (section 3), and refuse if it holds. **DISK**

### Panel services **PANEL**

- Which: every folder in `panels/` whose manifest has `service`, doesn't say `autostart: false`, isn't in `local/disabled-panels.json`, and whose `minPaperboard` is met (D/panels/panelServices.ts).
- Command: `[runtime, prefix?, script]`. The runtime is the daemon's own executable, with `--panel-service` before the script in the compiled build, else `bun` or `node` on `PATH` (D/panels/panelServices.ts:85-109).
- Working directory: the panel's folder. stdin ignored; stdout and stderr go to the log; a Node IPC channel carries JSON messages.
- Environment: the daemon's, minus `PAPERCRANE_TOKEN`, plus (D/panels/panelServices.ts:221-225):

| Variable | Value |
|---|---|
| `PAPERBOARD_PANEL_ID` | the panel's id |
| `PAPERCRANE_PANEL_TOKEN` | its `pcp_` token |
| `PAPERCRANE_PORT` | the loopback port |
| `PAPERBOARD_COMPUTER_ID` | `c-` + 16 hex (section 5) |
| `PAPERBOARD_DIR` | the data directory |
| `PAPERBOARD_LANGUAGE` | `en`, `es-419` or `fr-CA` |
| `ELECTRON_RUN_AS_NODE` | `1`, inside Electron only |

- The service reports ready within 20 s, or gets SIGKILL and isn't tried again (D/panels/panelServices.ts:237-269). The flags say which hooks it has:

```json
{"type":"paperboard:service-ready","panelId":"dev.paperboard.gameserver","beforeBackup":true,"afterBackup":true}
```

- Hooks: the daemon asks, the service answers, one at a time, 300 s each (D/panels/panelServices.ts:350-374; P/service.ts:565-584). The hooks are `before-backup` `{target}`, `after-backup` `{copied}`, `before-restore` `{restore}`, `after-restore` `{ended}` and `before-update`.

```json
{"type":"paperboard:before-backup","requestId":"…","target":{"id":"world-1"}}
{"type":"paperboard:before-backup-done","requestId":"…","result":null}
```

- One-way messages to the service: `paperboard:after-update` `{ended:{processes,ok,error?}}`, `paperboard:pages` `{open}`, `paperboard:language` `{language}` (P/strings.ts:77).
- Restart: a service that lived under 30 s counts as a crash in a row. The wait is 1 s, 2 s, 4 s, 8 s, then 10 s. After more than 5 it stays stopped until someone restarts it (D/panels/panelServices.ts:293-308).
- Stop: SIGTERM, SIGKILL after 3 s, an error 3 s after that.

### Shutdown (D/server/server.ts:335-476)

| How it ends | Services | Workloads |
|---|---|---|
| SIGTERM, SIGINT, update restart | stopped | **keep running**, adopted at the next start |
| `system:close-all`, plain quit | stopped | SIGTERM, 30 s, SIGKILL |
| Inside the desktop app | stopped | end with it: supervisors got `--exit-with-parent <pid>` |

Sockets close with 1001. The server gets 1 s to close.

## 2. Wire protocol

One WebSocket per client on the daemon's own port, any path *(inferred)*. Every frame is one JSON text. **PEER** for everything here unless marked: a v0.5 app or panel on a paired computer calls any action through a tunnel.

### Frames

Request. `params.v` is the protocol version, **2**. A wrong one answers `BAD_PROTOCOL`; a missing one is accepted. `params.token` is optional once the socket is signed in.

```json
{"id":"7","action":"term:resize","params":{"id":"tab-1","cols":120,"rows":32,"v":2}}
```

Answer, then failure. `id` is echoed as sent.

```json
{"type":"response","id":"7","result":{"success":true}}
{"type":"response","id":"7","error":"This computer has no such terminal.","code":"NOT_FOUND"}
```

Codes: `AUTH_REQUIRED`, `BAD_PROTOCOL`, `NOT_FOUND`, `INVALID_PARAMS`, `FORBIDDEN`, `CONFLICT`, `DISABLED`, `UNAVAILABLE`, `INTERNAL` (D/core/protocol.ts). An error without a code of its own is worded `Request failed: …`. Callers must accept a missing `code`.

Event:

```json
{"type":"event","event":"term:data","payload":{"id":"tab-1","data":"$ "}}
```

Cancel a request in flight. It has no answer of its own:

```json
{"type":"cancel","id":"7"}
```

Block calls, daemon to the service that registered the block, and back **PANEL**:

```json
{"type":"action_call","registry":"blocks","callId":"call_5b0c…","panelId":"dev.paperboard.terminal","action":"run-command","args":[{"command":"uptime"}],"caller":{"panelId":"dev.paperboard.blocks"},"progress":true}
{"type":"action_progress","callId":"call_5b0c…","progress":{"done":1,"of":4}}
{"type":"action_reply","callId":"call_5b0c…","result":{"output":"…"}}
{"type":"action_cancel","callId":"call_5b0c…","reason":"…"}
```

### Reading params

Params are read by a schema (P/protocol/fields.ts, P/protocol/rpc.ts:264-535). v0.5 callers rely on this leniency:

- `null` in an optional field means it was left out.
- A numeric string is a number.
- A flag is true only for exactly `true`.
- Unknown fields are ignored *(inferred)*.
- A missing panel or app id means the credential's own panel.

Sizes: ids 128 characters, one terminal or process write 65,536, env 128 entries, `file:write` 16 Mi characters, a project image 512 KiB.

### Limits and deadlines (D/server/ws.ts, D/server/server.ts:249-260)

| What | Limit |
|---|---|
| Frame | 20 MiB. 1 MiB for the whole life of a network socket opened without a valid `x-paperboard-token` header |
| Unsent bytes per socket | 32 MiB, then close 4429 |
| Sign-in after connecting | 10 s, then close 4401 |
| Connections | 4,096 |
| Requests in flight | 1,024 per socket, 4,096 in all |
| Sockets not signed in | 128 on loopback, 128 remote, 16 per address |
| Event names per subscription | 512 |
| Client: requests waiting | 1,000, 30 s each by default |
| Client: reconnect | 400 ms doubling to 5 s; connect 10 s; tunnel open 5 s |

Close codes: 1001 stopping, 1007 not JSON, 4401 credential gone or sign-in too slow, 4403 origin refused, 4429 over a limit.

`Origin`: absent is accepted, so are the schemes `vscode-webview`, `electron`, `paperboard`, `panel` and `board`, and the hosts `localhost`, `*.localhost`, `127.0.0.1` and `::1` (D/server/ws.ts:71-104). A `Host` header that isn't this computer gets HTTP 421 (D/server/hostAuthority.ts).

### Events

`events:subscribe {events}` replaces the socket's whole subscription; `*` hears everything. Broadcasts go to subscribers. Stream events go to the socket that attached or called.

| Event | To | Payload |
|---|---|---|
| `term:data` `term:exit` `term:foreground` `term:command` `term:cwd` | attached | `{id, …}` |
| `process:data` `process:exit` | attached | `{id, …}` |
| `progress` | caller | a download or install step |
| `blocks:progress` | caller | `{callId, …}` |
| `blocks:registry-updated`, `blocks:listened:<panel>`, `blocks:<panel>:<entry>` | subscribers | |
| `panels:changed` (gathered over 50 ms), `peers:changed`, `shared:changed`, `devices:changed`, `problems:changed`, `backup:changed`, `backup:progress` | subscribers | |

Names are in P/protocol/events.ts, P/channels.ts and P/problemShape.ts:29.

### Actions

P/protocol/rpc.ts:264-535 is the complete table of 130-odd actions, their params, and which need the computer's own authority; 540-705 has their results. By who needs them:

| Group | Mark |
|---|---|
| `auth:*`, `peer:group`, `peer:join`, `peer:sync`, `peer:panels`, `peer:panel`, `peer:call-back` | **PEER**: one daemon to another |
| `backup:stored*`, `backup:location-secrets`, `blocks:file-lend`, `blocks:secret-lend`, `blocks:file-release`, `blocks:secret-release`, `blocks:call` | **PEER**: one daemon to another |
| `term:*`, `process:*`, `file:*`, `config:*`, `secrets:*`, `package:*`, `ports:*`, `problems:*`, `pages:open`, `shared:*`, `computers:list`, `devices:*`, `system:info/ip/gpus/usage`, `blocks:*`, `backup:status/create/list/…` | **PANEL**, on this computer and through a tunnel |
| `panel:*`, `update:inUse`, `service:count`, `endpoints:*`, `home:*`, `system:language`, `system:update`, `system:close-all`, `backup:location*` | **PEER** for managing a computer from another's v0.5 app; else **DROP** |
| `peer:list/invite/code-*/keep/abandon/set-icon/rename/remove/moved`, `system:pairing-*` | **DROP**: app to its own daemon |
| `blocks:register`, `blocks:templates`, `ports:prepare` | **PANEL**: shims for older panels, with removal dates in the table |
| `monitor:subscribe`, `monitor:unsubscribe` and `{"type":"monitor","record":…}` (P/monitorProtocol.ts) | **DROP**: a developer's traffic viewer |

## 3. Credentials

| Token | Shape | May do | Mark |
|---|---|---|---|
| Host | 48 hex, new each start | everything on this computer | **DROP** the token, **DISK** the file (below) |
| Peer | `pc_` + 48 hex, derived (section 5) | everything a paired computer may | **PEER** |
| Pairing | `pc_` + 48 hex, random, lasts 10 min | finish pairing | **PEER** |
| Panel | `pcp_` + 48 hex, one per panel | that panel's calls | **PANEL** |
| Relay | `pcr_` + 48 hex | open a tunnel to one computer, or revoke itself | **DROP** |

At most 200 paired and 10,000 panel and relay tokens (D/security/auth.ts:82-85). Any request may carry `params.token`; on a socket not signed in yet, it signs it in. `auth:verify` does so explicitly and answers with the computer's facts for a host or peer credential:

```json
{"id":1,"action":"auth:verify","params":{"token":"pc_9f…","v":2}}
{"type":"response","id":1,"result":{"success":true,"hostname":"atlas","os":"linux","arch":"x64"}}
```

### Proving the local daemon

`local/crane.json` says where the running daemon is. A client that reads it checks that the process on that port is that daemon before it sends the token (D/security/handshake.ts:13-27, P/transport/localHandshake.ts):

1. Connect with the header `x-papercrane-challenge`: 64 hex characters.
2. The first frame must be `{"type":"daemon-proof","proof":"<hex>"}`, where proof is HMAC-SHA256, keyed with the token's UTF-8 bytes, over `papercrane-local-proof-v1\n` + the challenge.

**DISK**: a rewrite needs the client half to notice a running v0.5 daemon, and the daemon half only if v0.5 tools must find it.

## 4. Supervisor, and how sessions outlive the daemon

Each terminal or process has its own supervisor, a small Go program that owns it. The daemon can stop, update and come back. **DISK**, for one moment only: when the rewrite first starts on a computer whose v0.5 sessions are still running. Speak this protocol to adopt them, or tell people their sessions end with the update. For its own sessions the rewrite can use anything.

### Starting one (D/workloads/supervisor.ts, S/config.go)

`paperboard-supervisor --data-dir <dir> --supervise <id> [--exit-with-parent <pid>]`, with this on stdin, ended by EOF within 3 s:

```json
{"id":"tab-1","type":"pty","command":"/bin/zsh","args":["-l"],"cwd":"/home/me","env":{"FOO":"bar","UNWANTED":null},"isPty":true,"cols":80,"rows":24,"noStdin":false,"inputEncoding":"utf8","consoleInput":false,"important":false}
```

`type` is `pty` or `child_process`. `inputEncoding` is `utf8` or `utf16le`. `null` unsets a variable.

### Finding one

`name` is the first 32 hex characters of SHA-256 of the id.

- Endpoint: `sockets/<name>.sock`, or `\\.\pipe\papercrane-<name>` on Windows. When the path is over 107 bytes (103 on macOS), bind and connect by relative name from inside the folder (S/endpoint.go).
- Record: `sockets/<name>.json`, 0600: `{id, pid, childPid, isPty, startedAt, config}`. Env values whose names hold TOKEN, SECRET or KEY are `"[redacted]"` (S/config.go:136-179).
- To adopt: read every `sockets/*.json`, drop those whose file name isn't their id's digest, connect, and expect `status` within 1.5 s (D/engine/supervisor.ts).

### Talking to one: a JSON object per line

It says `status` first. After `attach` come the frames missed so far (`data`) or up to 64 KiB of past output (`history`), then everything live.

```json
{"type":"status","pid":4100,"childPid":4102,"running":true,"isPty":true}
{"type":"attach"}
{"type":"history","data":"…"}
{"type":"data","stream":"stdout","data":"…"}
{"type":"foreground","name":"vim"}
{"type":"input-closed","error":"…"}
{"type":"exit","code":0}
```

Sent to it: `attach`, `stdin {data}`, `stdin-close`, `resize {cols,rows}`, `kill {signal}`.

### Behaviour programs may rely on **PANEL**

- Env: the daemon's, then for terminals `TERM_PROGRAM=Paperboard`, `TERM=xterm-256color`, `COLORTERM=truecolor`, then the config's. `PWD` is the working directory, `OLDPWD` is unset, `$JAVA_HOME/bin` goes first in `PATH`.
- Signals go to the whole process group. SIGTERM to a terminal becomes SIGHUP. Death by signal exits 128 + n.
- After a workload ends with nobody attached, its supervisor waits 10 s to hand over the exit code.
- A supervisor told to stop gives its workload 30 s. Output waiting for a slow daemon is capped at 64 MiB. The foreground program is checked every 400 ms.
- The daemon reads OSC 133 `C` (with `cmdline_url=`) and `D`, and OSC 7, from output and sends `term:command` and `term:cwd`.
- A workload holds back an update to its panel or runtime when it is `important` or has run for 10 minutes.
## 5. Pairing and trust between computers

*Being written.*

## 6. The data directory

### Where it is (P/dataDir.ts:33-93) **DISK**

1. `PAPERBOARD_DIR`, when set. The texts `undefined` and `null` are errors.
2. `location.json` in the settings folder: `%APPDATA%\Paperboard`, `~/Library/Application Support/Paperboard`, or `$XDG_CONFIG_HOME/Paperboard` (default `~/.config`).
3. `~/.paperboard`.

`location.json` is `{"dir":"/abs","moveTo":"/abs"}` or `{"dir":"/abs","switchTo":"/abs"}`, never both. The app carries out the move at its next start, before anything opens the folder (`apps/paperboard/src/main/dataDirMove.ts`).

### How files are written (P/fs.ts:26-97, D/core/storage.ts:57-113)

- JSON has two-space indentation unless noted. Readers don't care.
- A write goes to `<file>.<12 hex>.tmp` beside it, takes the exact mode, is synced, then renamed over. The folder isn't synced.
- A missing file is empty state. One that doesn't parse is renamed `<file>.corrupt-<ms>` and state starts empty. One that can't be read is an error, never empty. Files marked † below refuse instead of starting empty.
- At start, leftovers go: `*.tmp-<digits>*`, `*.staging-<digits>*` and `*.<12 hex>.tmp` in `packages/` and `panels/`, and older `*.<12 hex>.tmp` in `local/` and `sync/` (D/engine/index.ts:123-154).
- Swaps park the live copy as `.replaced-<ms>-<name>` beside it. At start, a parked copy with no live one goes back; one beside a live copy is deleted (D/packages/parkedSwap.ts:69-99). **DISK**: do this once, or an update cut short by the switch loses a panel.

### Folders

| Path | Holds | Mark |
|---|---|---|
| `files/<panel id>/` | a panel's own data: worlds, projects, tabs | **DISK** |
| `configs/<panel id>.json` | a panel's settings, at most 1 MiB | **DISK** |
| `panels/<panel id>/` | an installed release; a symlink is a developer's link | **DISK** the list of ids; **PANEL** the content |
| `packages/<name>/` | runtimes such as Java | **DISK**, or download again |
| `local/` (0700) | this computer's own state and keys, never synced or backed up | below |
| `sync/<panel id>.json` (0600) | what a panel shares between computers | **DISK**, **PEER** |
| `backups/` | backups kept here, and which location each panel uses | section 9 |
| `sockets/` (0700) | supervisors | section 4 |
| `logs/` | `paperboard.log`, `.1` to `.3`, 5 MiB each; `<ISO> [LEVEL] [paperboard] text` | **DROP** |

A panel's config saved with a path is a file in its data: `config.set(…, "tabs.json")` writes `files/<panel id>/tabs.json` (D/engine/index.ts:202-212).

### Files the daemon writes

| File | Mode | Content | Mark |
|---|---|---|---|
| `papercrane.pid` | | `{pid, startedAt, execPath}` (D/core/pidFile.ts:14-39) | **DROP** |
| `ports.json` | | below | **DISK** |
| `local/crane.json` | 0600 | below | **DISK**: read only, to notice v0.5 running |
| `local/tls_identity.json` † | 0600 | `{"key":"<PKCS#8 PEM>","cert":"<PEM>"}` (D/security/tlsIdentity.ts:75-129) | **DISK**, **PEER**: this *is* the computer to every other one |
| `local/shared.json` | 0600 | `{lines:[…]}`, section 5 | **DISK**, **PEER** |
| `local/peers.json` | 0600 | below | **DISK** |
| `local/network.json` | 0600 | `{port}`; there means "listen on the network at start" (D/peers/networkPort.ts:54-98) | **DISK** |
| `local/secrets.json` | 0600 | below | **DISK** |
| `local/authorized_tokens.json` | 0600 | array, below | **DISK** for entries with neither `panelId` nor `peer`; the rest is made again |
| `local/disabled-panels.json` | 0600 | `{panels:["id"]}` | **DISK** |
| `local/endpoints.json` † | | `{"<owner>":{"<endpoint id>":"https://…"}}`, only what differs from the default; owner is a panel id or `paperboard` (P/endpointManifest.ts) | **DISK** |
| `local/language.json` | | `{"language":"en"}` | **DISK** |
| `local/machine-id.json` | | `{"id":"<uuid>"}`, used in mDNS names (D/system/discovery.ts:45-61) | **DROP** |
| `local/process-owners.json` | 0600 | `{"<workload id>":"<panel id>"\|null}` (D/engine/workloads.ts:94-227) | **DISK** only to adopt running v0.5 sessions |
| `local/cloud_trust.json` † | 0600 | section 5 | **DISK** when linked to Cloud |
| `local/mesh_facts.json` † | 0600 | what was already heard through Cloud (D/cloud/meshSync.ts:54) | **DROP** *(inferred: it is refilled by the next sync)* |
| `local/bin/`, `local/shell-integration/`, `local/block-files/` | | the supervisor binary, shell scripts, temporary files | **DROP** |
| `packages/index.json` | | `{"<name>":{name,version,sha256,installedAt}}`; a bare version string in older ones | **DISK** if packages are kept |
| `packages/users.json` | | `{"<package>":["<panel id>"]}` | **DISK** if packages are kept |
| `packages/.staged-<name>/`, `.staged-<name>.json` | | an update waiting for its workloads to end | **DROP** |

`ports.json` (D/system/ports.ts:25-136). A panel relies on getting the same port back:

```json
{"version":1,"policy":"next-free","claims":[
  {"panelId":"dev.paperboard.gameserver","name":"world-1","label":"Survival","protocol":"tcp+udp","port":25565,"count":1}
]}
```

`policy` is `next-free` (looks through the next 100 ports) or `refuse`. `name` is `[a-z0-9][a-z0-9-]{0,31}`, `label` at most 80 characters, `count` 1 to 16. A port is free when `0.0.0.0` can be bound exclusively.

`local/crane.json` (D/server/server.ts:118-125, 527-590):

```json
{"port":41873,"token":"<48 hex>","startId":"<uuid>","pid":4100,"listen":{"host":"::","port":45464,"secure":true}}
```

`port` is the loopback one. `token` is `null` with `--no-auth`. The daemon deletes the file on exit only when `startId` is still its own.

`local/secrets.json` (D/security/credentials.ts:6-112). Names are `[a-zA-Z0-9._-]{1,64}`, values 1 to 8,192 characters, 64 per panel. The owner `shell-backups` holds what signs in to backup locations.

```json
{"dev.paperboard.botcreator/bot-token":{"value":"…","setAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-02T10:00:00.000Z"}}
```

`local/authorized_tokens.json` (D/security/auth.ts:14-41): `[{token, clientName?, pairedAt, lastSeenAt?, panelId?, relayTo?, issuedBy?, peer?: true, until?}]`. Dates are ISO texts.

`local/peers.json` (D/peers/peers.ts:60-83, 1313-1318): `{"reach":{"<print>":{host,address?,port}},"over":["<fingerprint>"],"untold":["<print>"],"name"?,"customIcon"?}`. `reach` is where each computer last answered. `over` are pairings that ended, until the person has seen it. `untold` are computers that haven't heard yet of a removal made here.

### Files the desktop app writes

| File | Content | Mark |
|---|---|---|
| `local/app-settings.json` | `{darkMode:"system"\|"light"\|"dark", disableAnimations?, disableBlur?, runOnStartup, language?}` (`apps/paperboard/src/renderer/src/lib/appSettings.ts:7-24`) | **DISK** |
| `local/paired_computers.json` 0600 | `{computers:[{id,name?,host,address?,port,token?,cert,icon?,customIcon?,isLocal?}]}`; the daemon reads it for tunnels (D/system/remotes.ts) | **DISK** for its hosts; `shared.json` has the rest |
| `local/panel-permissions.json` | `{version:1,panels:{"<panel id>":{"<permission>":"allowed"\|"denied"}}}` (`apps/paperboard/src/main/panelPermissions.ts`) | **DISK**, or ask again |
| `local/browser-sessions.json` 0600 | `{v:1,sessions:[{hash,bridgeHash,expiresAt}]}`, SHA-256 in base64url (`browserSessions.ts`) | **DROP**: browsers sign in again |
| `local/cloud_session.json` 0600 | `{version:1,origin,sessionToken,sessionId,expiresAt}` (`communication/cloud.ts:30-36`) | **DROP**: sign in again |
| `local/last_update.json` | update back-off | **DROP** |
| `local/electron/` | the Chromium profile. Drive keeps its view choices in `localStorage` there | **DROP**: only view choices are lost |
| `local/shell-home-layout.json`, `shell-home-phone-layout.json` | Home as v0.4 kept it, before it moved to the shared list. Same shape as below | **DISK** only when coming straight from v0.4 |

Other files seen in long-lived folders, such as `shell-last-opened.json`, `shell-panel-tutorials.json` and `config-migration-v1.json`, have no reader left in v0.5: **DROP**.

### Home **DISK**, **PEER**

Two documents, under `home/window` and `home/phone` in the shared list (`apps/paperboard/src/renderer/src/lib/homeLayout.ts`):

```json
{"version":2,"items":[
  {"id":"a1","computerId":"c-0f3a9b27c4d1e865","source":"builtin","widgetId":"clock","size":"2x1","x":0,"y":0},
  {"id":"b2","computerId":"c-0f3a9b27c4d1e865","source":"panel","panelId":"dev.paperboard.terminal","widgetId":"pinned-command","size":"2x1","x":2,"y":0,"options":{"command":"cmd_m3abc"}}
]}
```

At most 32 items on a grid of 32 by 32 cells, none overlapping. A widget is at most 4 by 4. On a phone each band of 4 columns is a page, and no widget crosses two. `computerId` is the computer's shared id.

## 7. Terminal service

Panel `dev.paperboard.terminal`. Its page and service speak through internal blocks (**PANEL**), so a rewrite of both sides can drop that form. What has to stay is the saved data, the shared values, and the public blocks that people's flows use.

### Saved data, in `files/dev.paperboard.terminal/` **DISK**

**`tabs.json`** (T/src/service.ts:153-168, T/src/lib/tabs.ts:72-103):

```json
{"tabs":[
  {"id":"tab1","label":"Tab 1","cwd":"/home/me"},
  {"id":"tab_1764512345678_x1y2","label":"Server","named":true,"shell":"/bin/zsh","cwd":"/srv",
   "split":{"direction":"right","session":{"id":"pane_1764512399999_ab12","cwd":"/srv"}}}
 ],"activeTabId":"tab1","layout":"horizontal"}
```

- `named` missing means named, unless the label matches `Tab <number>`.
- `layout` is `horizontal` or `vertical`; anything else is horizontal. A split goes `right` or `down`.
- Entries without an `id` or `label` are skipped. A file that can't be read blocks new tabs and is never overwritten.
- A session's id is also its workload id for the supervisor (section 4). That is how a tab finds its running shell again.

**`terminal-scrollback/<session id>.json`** (T/src/lib/scrollback.ts): runs of output, oldest first, each with the size it was printed at. At most 200,000 characters in all. A run without a size is from before sizes were kept. Written 500 ms after output stops, and on SIGTERM.

```json
[{"cols":80,"rows":24,"text":"$ ls\r\n…"},{"cols":120,"rows":32,"text":"…"}]
```

`<session id>.log` is the same as plain text, from older versions; it goes once the new one is written.

**`saved-commands.json`** (T/src/lib/savedCommands.ts:39-54):

```json
{"version":1,"shared":true,
 "commands":[{"id":"cmd_m3abc12","label":"Uptime","command":"uptime"}],
 "lastRuns":{"cmd_m3abc12":{"state":"exited","startedAt":1764512345678,"endedAt":1764512345999,"exitCode":0,"output":"…"}},
 "running":[{"commandId":"cmd_m3abc12","procId":"pinned_cmd_m3abc12_m3xyz","startedAt":1764512345678}]}
```

With `"shared":true`, `commands` is only a copy: the list itself is in the shared values. Without it, the file is from v0.4 and its commands must be moved in once. `lastRuns` can be dropped if nobody minds an empty result. `saved-commands-copied.json` and `last-seen.json` are **DROP**.

### Shared values, in `sync/dev.paperboard.terminal.json` **DISK**, **PEER**

| Key | Value |
|---|---|
| `commands/<cmd id>` | `{label, command, place}`; the list is sorted by `place`, then id |
| `tabOrder/order` | `["<computer id>/<tab id>", …]`; tabs it doesn't name come after, by when they were made |
| `lastTab/last` | `"<computer id>/<tab id>"`: the tab a new window opens on |

A command id is `cmd_[a-z0-9]{1,32}`.

### Calls and state **PANEL**

The page calls block `command.call-<name in kebab case>` with `{input}` and reads the value `value.panel-state`; changes arrive on the event `event.panel-state-changed` as `{state: <changed fields>}` (P/serviceCalls.ts, P/service.ts:220-275). A v0.5 Terminal page on a paired computer mirrors this state from every computer. A rewritten computer that wants to show in it must answer the same way.

| Call | Input | Answer |
|---|---|---|
| `createTab` | `{label?, cwd?, shell?, besides?}` | tab id |
| `splitTab` | `{id, direction}` | session id |
| `unsplitTab`, `closeTab` | `{id}` | |
| `setTabLayout` | `{layout}` | |
| `openTab` | `{id, cols?, rows?}`; `id` is a session | scrollback; starts the shell if none runs |
| `resizeTab` | `{id, cols, rows}` | |
| `renameTab` | `{id, label}` | |
| `touchTab` | `{id}` | false when the tab is gone |
| `saveCommand` | `{label, command}` | command id |
| `removeSavedCommand` | `{id}` | |
| `reloadSavedCommands` | | |
| `runSavedCommand` | `{id}` | `{startedAt}`; the outcome comes through the state |

Keystrokes don't go through the service. The page calls `term:write`, `term:attach` and hears `term:data` itself.

State: `tabs`, `activeTabId`, `layout`, `home`, `live` (`{<session>:{program,cwd,command?:{line,exitCode,seq}}}`), `showTab {id,request}` (every open window switches once per `request`), `savedCommands`, `commandRuns`, `savedCommandsError`, `tabsError`, `sessionErrors` (`{<session>:{start?,scrollback?,folder?,size?}}`). Shapes: T/src/lib/contract.ts.

### Behaviour

- A tab's shell starts when the tab is opened or written to, not when the service starts. A new shell begins with an empty scrollback, in the saved folder, or in the default one with a dim notice when that folder is gone.
- No size given means 80 by 24.
- Closing a tab ends its shells first. If one won't end, the tab stays.
- `term:write` takes 65,536 characters. A paste goes in pieces, all sent at once, never splitting a surrogate pair, at most 256 pieces (16 Mi characters).
- A page opening a tab subscribes first, then asks for the scrollback, and skips the live chunks that are already at the scrollback's end (T/src/lib/scrollback.ts:84-93).
- Saved commands: at most 32, 4,096 characters each, labels 48. Four run at once, one run per command, killed after 10 minutes, given up on 30 s after a kill. They run as `sh -c <command>`, or `cmd.exe /d /s /c` on Windows, as workload `pinned_<cmd id>_<base36 time>`. The outcome keeps the last 10 lines, at most 1,000 characters.
- When the service stops, it kills the runs it owns. After a crash it takes them back from `running` with the time they had left.

### Blocks people's flows use **DISK**

Flows name these ids, so they must stay:

| Kind | Ids |
|---|---|
| Types | `tab` (fields `name`, `program`, `folder`, `split`), `saved-command` (`name`, `command`, `running`, `last-result`, `last-exit-code`) |
| Values | `tabs`, `active-tab`, `output {tab, lines 1-1000}`, `saved-commands` |
| Commands | `new-tab {name?, folder?}`, `split-tab {tab, direction}`, `unsplit-tab {tab}`, `rename-tab {tab, name}`, `show-tab {tab}`, `move-tab {tab, position}`, `close-tab {tab}`, `run-in-tab {tab, command}`, `type-in-tab {tab, text}`, `run-shell-command {command}` (text; 30 s), `save-command {command, name?}`, `remove-saved-command`, `run-saved-command`, `stop-saved-command {command}` |
| Events | `tab-opened {tab, name}`, `tab-closed {tab, name}`, `terminal-exit {tab, succeeded, exit-code, result}`, `command-finished {tab, command, succeeded, exit-code, result}`, `saved-command-finished {command, succeeded, exit-code, result}` |

`result` is a value flows compare, so it stays in English: `Exit 0`, `Stopped`, `Timed out`, `Not run yet`, `Running`, or an error (T/src/blocks.ts:407-464).

The manifest declares one widget, `pinned-command`, size `2x1`, with the option `command`, whose choices are the saved commands.
