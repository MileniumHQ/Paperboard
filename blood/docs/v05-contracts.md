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
