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

1. `papercrane` parses its command: serve (default), `status`, `identify`, `pair`, `closeall`, `mcp`, `cloud link`, `install-service`, `uninstall-service`, and the internal `--panel-service <module>` (D/main.ts:82-139). **DROP** the internal one.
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

All of this section is **PEER** unless marked. The paired computers act as one: each holds the same list, trusts every computer on it, and tells the others what changed.

### Identity

- A P-256 key and a self-signed certificate, made once and valid for 3,650 days: ecdsa-with-SHA256, v3, CN `Paperboard Server`, SAN DNS `paperboard-server`, 16-byte serial, valid from a day before (D/security/tlsIdentity.ts:52-73). **Keep an existing one, bytes and all.** A new certificate is a new computer.
- **Fingerprint**: SHA-256 of the DER certificate as `AB:CD:…` in capitals. This form goes into the pairing proof.
- **Print**: the same as 64 lowercase hex characters without colons.
- **Computer id**: `c-` + the print's first 16 characters (D/peers/computerLine.ts:31-33).
- A connection to a listed computer accepts exactly its certificate and ignores the host name (D/security/pinnedTls.ts:17-30).

### The code

Six digits, 100000 to 999999. Spaces are ignored. It shows for 10 minutes. Neither side sends it: they run OPAQUE (RFC 9807), through `@serenity-kit/opaque` 1.1.0, a build of `opaque-ke` (D/security/pairingCode.ts).

| Setting | Value |
|---|---|
| Group and OPRF | ristretto255 (library's README) |
| Hash, key exchange | SHA-512, 3DH *(inferred from opaque-ke's usual suite)* |
| Key stretching | Argon2id, memory 8192 KiB, 1 iteration, 1 lane |
| `userIdentifier` | `pairing` |
| Client identity | `pairing` |
| Server identity | the certificate's fingerprint, as above; empty on a plain socket |
| Messages | base64url, no padding *(inferred)* |

The computer showing the code registers it with itself in memory (registration and record in one go), then acts as the server for a login. **Before relying on another implementation, make test vectors with this library**: the Argon2 salt and context string aren't visible from our code.

Wrong guesses: the address waits 5 s, 30 s from the third on, and is refused after 10 (an IPv6 /64 counts as one). The code ends after 100 in all (D/security/auth.ts).

### Pairing, in order

"New" is where the code is typed, "shower" is where it shows. The new side's order is in `apps/paperboard/src/main/communication/papercrane/ConnectionPool.ts:635-737`.

1. Shower, `peer:code-show`: it opens its network port and shows the code and its address.
2. New connects over WSS, accepts any certificate, and keeps the one it was shown.
3. New, own daemon, `peer:invite`: opens its port. Gives `{lines, cert, id}`. At most 1 MiB − 64 KiB.
4. New → shower, not signed in:

```json
{"id":"1","action":"auth:pair-begin","params":{"request":"<OPAQUE KE1>","v":2}}
{"type":"response","id":"1","result":{"response":"<OPAQUE KE2>","waitSeconds":5}}
{"id":"2","action":"auth:pair","params":{"finish":"<OPAQUE KE3>","clientName":"atlas","v":2}}
{"type":"response","id":"2","result":{"success":true,"token":"pc_<48 hex>","hostname":"…","os":"linux","arch":"x64","mdnsName":"atlas.local"}}
```

5. New → shower, `peer:group` → `{computers:[{id,name,icon}]}`. The person is asked when that adds computers they haven't got.
6. New → shower, `peer:join {from: <own PEM>, lines}` → `{lines, fresh?}`.
7. New → shower, `auth:revoke-self`. The random token is over. The shower drops it by itself 30 s after the join, or 10 minutes after the code was entered.
8. New, own daemon, `peer:keep {answer, cert, host, address?, port}`.
9. New → shower with its peer token, `peer:call-back` → `{reachable, error?}`: can the shower connect back?

If it stops between 6 and 8, the new side signs in at the shower with the peer token and sends `auth:revoke-self`; the shower marks its line gone with `stopped: true`.

### Peer tokens

No token is ever sent to be kept. Both ends compute both (D/peers/peerToken.ts):

```
secret            = ECDH P-256(own private key, public key in the other's certificate), 32-byte x coordinate
token(from, to)   = "pc_" + hex( HKDF-SHA256(ikm = secret, salt = "", info, 24 bytes) )
info              = "paperboard computer token\n" + print(from) + "\n" + print(to)
```

A computer signs in at another with `token(own, other)` and accepts `token(other, own)`, while the other is on its list.

### The list, `local/shared.json`

```json
{"lines":[
 {"key":"computer/<print>","value":{"name":"atlas","cert":"-----BEGIN CERTIFICATE-----…","port":45464,"hosts":["atlas.local","192.168.1.20"],"icon":"dns"},"by":"<print>","count":12,"life":1},
 {"key":"panel/dev.paperboard.terminal","value":{"version":"0.5.0"},"by":"<print>","count":13,"life":1},
 {"key":"panel/dev.example.old","value":{"version":"1.0.0"},"by":"<print>","count":20,"life":1,"gone":true}
]}
```

**Which line stands** when two have one key (D/peers/sharedList.ts:31-36): the higher `life`; then `gone` over not; then the higher `count`; then the greater `by` as text.

**Writing** (83-103). `count` is always one past the highest in the whole list.
- Change: a new value at the same life. A gone line can't be changed.
- Start: `life` 1, or one past a gone line's.
- End: `gone: true` at the same life. It stays in the list for good.

**Limits**: 2,000 lines, value 16 KiB as JSON, key 256, `by` 128, `count` and `life` whole and under 2^48. A line whose value doesn't fit its key is left out alone, except that passing 2,000 refuses the batch.

| Key | Value |
|---|---|
| `computer/<print>` | `{name ≤256, cert ≤8192, port, hosts ≤8 newest first, icon?, customIcon?: icon\|null, cloud?, stopped?: true}`. The certificate must be P-256 and match the print |
| `panel/<panel id>` | `{version ≤32}`; `true` from v0.4, and then the first computer that has the panel names its version |
| `location/<id>` | a backup location, without what signs in to it (section 9) |
| `home/window`, `home/phone` | Home (section 6) |
| `vouch/<print>/<print of the signer>` | `{sig}`, below |
| `cloud/link` | `{meshId, cloudOrigin, appOrigin, accountId}` |
| `cloud/passkey/<base64url SHA-256 of the credential id>` | `{meshId, credentialId, publicKeyCose}`; counts while `cloud/link` has the same `meshId` |
| `cloud/revoked/<grant id>` | `{until: ms}` |

A key none of these cover is kept as it came and handed on (`lineMakesSense` ends in `makesSense`, which takes every line that isn't a computer's: D/peers/peers.ts:1321-1323, D/peers/computerLine.ts:42-43). **So a rewrite can add new kinds of lines, and v0.5 computers carry them**, within the limits above.

### Vouches

A computer's line is taken from another computer only when a listed computer vouches for it (D/peers/peers.ts:1112-1200, P/cloud/trust/door.ts:945-975, P/cloud/trust/canon.ts).

- Signed bytes: UTF-8 of `["pb-vouch-v1","<print>",<life>]`, a JSON array without spaces.
- Signature: ECDSA P-256 with SHA-256 by the signer's TLS key, as raw r and s (64 bytes), base64url without padding (86 characters).
- The vouch line's own `life` is the life vouched for.
- Each computer vouches for every other one it lists, unless 16 listed ones already do.
- Needed for a new computer line, or a new life of one. Changes to a known one need none. A computer let in this way can vouch for the next in the same batch.
- For computers from before vouching, a listed computer that hands over its own lines and has signed none is taken at its word, for lines at life 1 this one has never known (marked for removal after v0.7).

### Joining two groups (D/peers/peers.ts:507-574)

The shower merges and answers with its whole list:

- Computers, panels and locations either side still has stay, even where the other once removed them: their line starts a new life.
- The shower's Home wins, and its Cloud link if it ever had one.
- A computer that was removed from this group and hadn't heard brings only its own line, and gets `fresh: true`: it forgets its other computers before taking the answer.

### Staying in step

Every 60 s, and 150 ms after a change, each computer asks each other one. A new connection carries one question (D/peers/askPeer.ts): all known addresses are dialled at once, with the header `x-paperboard-token: <peer token>`, then one frame out and one back. 10 s to connect, 10 s to answer.

```json
{"id":1,"action":"peer:sync","params":{"lines":[…],"token":"pc_…","v":2}}
{"type":"response","id":1,"result":{"lines":[…]}}
```

`peer:sync` carries the whole list both ways. A computer that was removed gets its own gone line as the answer and forgets the group.

Then panels' shared values, `sync/<panel id>.json`:

1. `peer:panels {fingerprints:{"<panel id>":"<43 characters>"}}` → `{differ:["<panel id>"]}`.
2. For each, `peer:panel {panelId, list}` → `{list}`.

```json
{"self":"9f3ac01be2d47a55","seen":{"9f3ac01be2d47a55":7,"02bb…":4},
 "lines":[{"key":"commands/cmd_m3abc12","value":{"label":"Uptime","command":"uptime","place":1},"by":"9f3ac01be2d47a55","count":7}]}
```

- `self` is this file's own random writer id, not the computer's. `seen` is the highest count heard from each writer. Nothing is kept of what was deleted.
- **Merge** (D/peers/panelLines.ts:106-129), per key: equal `by` and `count` stay. Otherwise, a side's line stands unless the other side has seen that change and doesn't hold it. If both stand, the higher `count` wins, then the greater `by`. `seen` takes the higher of each.
- **Refuse whole** when any line is malformed or its count is above `seen` for its writer.
- **An old copy put back**: when the other has seen more of `self` than this file has, the file takes a new `self` and makes its own lines anew.
- **When the other forgot changes of its own**, its list isn't taken that time.
- **Fingerprint** (78-83): base64url SHA-256 over the sorted, newline-joined JSON texts of `[key,by,count]` for each line and `[writer,count]` for each of `seen`.
- Limits: 2,000 lines in a file; a panel may write 200 values and 256 KiB; a value 16 KiB; a key `<field>/<name>` of 256.

### Panels everywhere (D/peers/panelKeeper.ts)

Every computer installs, updates and removes panels to match the `panel/` lines, one at a time. A newer version anywhere raises the line. A failure tries again after 1 minute, doubling to an hour; when the panel is in use, after 5 minutes. **A rewrite in a mixed group must keep the `panel/` lines truthful**: a line it ends removes the panel from every v0.5 computer.

### Tunnels: a page talking to another computer (D/server/wsTunnels.ts)

A page or app talks only to its own daemon, which passes frames on.

```json
{"type":"remote:open","id":"t1","computerId":"c-0f3a9b27c4d1e865"}
{"type":"tunnel-open","id":"t1"}
{"type":"tunnel","id":"t1","payload":"{\"id\":\"9\",\"action\":\"system:info\",\"params\":{\"v\":2}}"}
{"type":"tunnel-closed","id":"t1","reason":"unreachable"}
{"type":"remote:close","id":"t1"}
```

This half is **DROP** in a rewrite with its own app. What the other computer sees is **PEER**: a WSS connection that sends `auth:verify` with the peer token as `__tunnel-auth`, then `auth:cloud` when the page came through Cloud, then `auth:scope {panelId}` for a panel's page, then ordinary requests. A ping goes every 15 s, and one missed answer ends it.

### Finding computers nearby

mDNS `_papercrane._tcp`, named `<hostname> (<8 characters of the machine id>)`. TXT: `id`, `name`, `ver`, `os` (`linux`, `darwin`, `win32`), `icon`, `fp` (the certificate's fingerprint) and `mdns` (its .local name). Nothing in it is trusted.

### Paperboard Cloud, as this repo's client speaks it

Only needed by computers that are linked. **DISK**: the trust file. **PEER**: the list's `cloud/` lines and each computer's `cloud` facts, which must be carried even by a rewrite that has no Cloud client yet.

**`local/cloud_trust.json`** (D/cloud/trustStore.ts:79-106), all base64url without padding:

```json
{"version":4,
 "identityKey":{"publicKey":"<Ed25519, 32 bytes>","privateKeyPkcs8":"<48 bytes>"},
 "sealKey":"<X25519 PKCS#8, 48 bytes, then an ML-KEM-768 seed, 64 bytes>",
 "daemonToken":"<32 random bytes>",
 "grants":[{"grant":{"grantId","computerId","clientName","scopes","expiresAt"},"credentialId":"…"}]}
```

A missing file starts fresh. An unreadable one turns Cloud off and is never written over. `mesh_facts.json` is `{own, peers:{<cloud id>:version}, listed:[{cloudOrigin, meshId}]}`; keep `own` rising, since others refuse an older version of our facts.

A computer line's `cloud` facts: `{identityPublicKey, daemonTokenHash, sealPublicKey (X25519 then ML-KEM-768, 1,216 bytes), os, arch, daemonVersion}`.

**Canonical bytes.** Everything signed or hashed is UTF-8 of a JSON array without spaces, `["<tag>", field, …]`; fields are texts, whole numbers from 0, or lists of texts (P/cloud/trust/canon.ts). "Digest" is SHA-256 of that, in base64url.

| Name | Tag and fields |
|---|---|
| Cloud id of a computer | digest `pb-computer-id-v1` [identity public key] |
| Link id | digest `pb-link-id-v2` [meshId, cloud id] |
| Members digest | digest `pb-members-v1`, one field for each: `<key>.<life>.<0 or 1 for gone>`, sorted by key |
| Session digest | digest `pb-session-v2` [computerId, daemonKey, daemonNonce, clientX25519, clientMlKem, daemonX25519, mlKemCiphertext, membersDigest] |
| Daemon's hello | Ed25519 over `pb-session-daemon-v1` [session digest] |
| Passkey challenge, session | digest `pb-session-client-v3` [session digest, browserKey] |
| Passkey challenge, link | digest `pb-link-v2` [approvalId, nonce, secretHash, membersDigest] |
| Link proof | HMAC-SHA256 keyed with the link secret over `pb-link-proof-v2` [approvalId, nonce, membersDigest, credentialId, publicKeyCose, clientDataJSON, authenticatorData, signature] |
| Passkey challenge, MCP grant | digest `pb-mcp-grant-v2` [grantId, computerId, clientName, scopes, expiresAt] |
| Browser pass | Ed25519 over `pb-browser-pass-v2` [computerId, credentialId, browserKey, expiresAt]; lasts 7 days |
| Computer certificate | Ed25519 over `pb-computer-cert-v1` [subject key, life, expiresAt]; lasts 30 days |

**Requests**, to the link's `cloudOrigin` with `Authorization: Bearer <daemonToken>`: `POST /v1/meshes/<meshId>/computers` lists computers, `DELETE /v1/computers/<cloud id>` leaves, `PUT /v1/mesh/<meshId>/facts` and `GET …/facts?since=0` exchange facts, and `GET /v1/relay/daemon/<cloud id>` is the WebSocket that sessions arrive on.

**Facts**: the list's lines as JSON (at most 384 KiB), encrypted with a random AES-256-GCM key; that key is wrapped for each listed computer (at most 64) and the envelope is signed.

1. For each: X25519 with a fresh key, and an ML-KEM-768 encapsulation to its seal key.
2. Wrapping key: HKDF-SHA256 of both secrets joined, X25519 first, salt = canonical `pb-facts-key-v1` [from, version, to, x25519, mlKemCiphertext], empty info. It wraps the content key with a zero IV.
3. Content: 12-byte random IV, additional data = canonical `pb-facts-aad-v1` [computerId, version].
4. Signature: Ed25519 over `pb-facts-v1` [computerId, version, updatedAt, one `<to>.<x25519>.<mlKemCiphertext>.<key>` each, iv, ciphertext].

`version` is the later of the last one plus 1 and the time in ms.

**Sessions** (P/cloud/trust/session.ts). Relayed frames are JSON with a `clientId` that is taken off before reading and put back when answering.

```json
{"type":"session:hello","computerId":"…","x25519":"…","mlKem":"…"}
{"type":"session:daemon_hello","daemonNonce":"…","x25519":"…","mlKemCiphertext":"…","members":[{"key":"…","life":1,"gone":false}],"signature":"…","controllerIds":["…"]}
{"type":"session:auth","assertion":{…},"browserKey":"…"}
{"type":"session:auth","pass":{…},"signature":"…"}
{"type":"session:frame","seq":0,"ciphertext":"…"}
{"type":"session:refused","code":"handshake_timeout"}
```

- Keys: HKDF-SHA256 of the X25519 secret then the ML-KEM secret, salt = session digest (raw bytes), info `pb-session-c2d-v1` from the client and `pb-session-d2c-v1` to it, AES-256-GCM.
- IV, also the additional data: byte 0 is 1 from the client or 2 from the daemon, bytes 1-3 are 0, bytes 4-11 are `seq` big-endian. `seq` starts at 0 and may not skip.
- The first frame each way is `{"kind":"ready"}`, the daemon's with the new `pass`. Then `{"kind":"heartbeat","at":ms}` at least every 15 s (45 s of silence ends it), or `{"kind":"message","body":…}`.
- A body is `crane` `{data, channel?}` (one frame of section 2, as text), `crane_closed` `{reason, channel?}`, `http_request`/`http_response` (panel files only), or `rpc_request`/`rpc_response`.
- Limits: a frame 1 MiB, 64 sessions, 32 channels each, 12 hours, 30 s to finish the handshake (D/cloud/relayClient.ts:43-68).
- Any change to the link or its passkeys ends every session. Nothing Cloud answers changes what this computer trusts.
- Only actions marked `cloud: "allow"` in P/protocol/rpc.ts work in a session.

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
| `local/mesh_facts.json` † | 0600 | what was already heard through Cloud (D/cloud/meshSync.ts:54) | **DISK** when linked: keep `own` rising (section 5); the rest refills |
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

## 8. Panels, packages and updates

### The manifest, `panels/<id>/manifest.json` **PANEL** (D/panels/panelManifest.ts:29-115)

| Field | Rule |
|---|---|
| `id` | must equal the folder and the registry's id |
| `name` (or `title`) | text, at most 128 |
| `description` | at most 2,048 |
| `version` | at most 32 |
| `publisher` (or `author`) | at most 128 |
| `icon` | at most 256 |
| `base` | the page, relative, no `..`, at most 256; default `./dist/index.html` |
| `service` | the service's module, same rules; without it the panel has no service |
| `minPaperboard` | `1.2.3` form; an older Paperboard refuses the panel |
| `autostart` | true or false |
| `widgets`, `endpoints`, `languages` | below |

Unknown fields are dropped. `unlisted` and `store` (`about`, `screenshots`, `services`) are for the registry only.

- **Panel id:** `^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*)*$`, at most 128. Reserved: `library`, `settings`, `landing`, `app-settings`, `crane_version`, `default`, and `shell-*`.
- **Widgets** (P/widgetManifest.ts): at most 8 of `{id, name, description, sizes, options}`, shown from `dist/widget.html`. `id` is `^[a-z0-9][a-z0-9-]{0,31}$`; name 64, description 256; sizes are 1 to 4 texts such as `"2x1"`, at most `4x4`, the first being the default; at most 2 options `{id, label}`. **DISK** for ids and option values: Home stores them.
- **Endpoints** (P/endpointManifest.ts): at most 32 of `{id, name, url}`. `https`, or `http` on loopback; no sign-in, query, hash or trailing slash.
- **Languages** (P/panelLanguages.ts): `{"es-419":{"name","description","widgets":{"<id>":{"name","description","options":{"<id>":"label"}}}}}`. All optional.

### Serving a panel **PANEL** (D/server/http.ts:142-237)

`GET /panel/<id>/<path>` with the host token as bearer. It answers with a weak ETag `W/"<size>-<mtime>"` (both base 36), `Cache-Control: no-cache`, `X-Content-Type-Options: nosniff`, and the content policy of D/panels/panelNet.ts with `frame-ancestors 'none'`. A page is reached at `panel://<computer id>.<panel id>/<path>` in the app.

The daemon's other HTTP routes: `/health` (`{"status":"ok","service":"papercrane","version":"0.5.0"}`, no sign-in; **PEER**), `/dav/session` and `/dav/…` (WebDAV; **PEER** for backups, section 9), `/panel-files/…`, the block-file route, the MCP route, and the local Cloud prefix. A wrong host gets 421, a malformed path 400.

### The registry

Base `https://origami.ariapis.com`. A record is read within 10 s and 256 KiB. Errors are `{"error":"…"}`. Requests carry `User-Agent: MileniumHQ/Paperboard/0.5.0 (+https://paperboard.dev)`.

| `GET` | Answers |
|---|---|
| `/panels/index.json` | every listed panel |
| `/panel/<id>.json` | `{id, name, version, sha256, signature, manifest?}` |
| `/panel/<id>/download` | the `.tar.gz` |
| `/package/<name>.json` | `{version, platforms:{"linux-x64":{url, sha256, sha1?, layout? or recipe?, signature}}}` |
| `/package/index.json` | every package |
| `/paperdl/crane/index.json` | `{"linux-x64":{version, sha256, signature, downloadUrl?}}` |
| `/paperdl/crane/<platform>/download` | the server's `.tar.gz` |

Platforms are `linux`, `macos` or `windows` with `-x64` or `-arm64`.

**Signatures** (packages/release/src/signature.ts): base64 Ed25519 over the UTF-8 text `paperboard-release-v1\n<kind>\n<fields, one per line>`, without a newline at the end.

| Kind | Fields |
|---|---|
| `panel` | id, version, sha256 |
| `package` | name, version, platform, sha256, and the recipe's digest when it has one |
| `crane` | version, sha256 of the archive |
| `app` | version, file name, sha512 in base64 |

The public key is the PEM body `MCowBQYDK2VwAyEAnPZxRUXmI+YzHGY7gJrpx4R+6+Q0nWQxQ9crtJjdxF8=`. The record is trusted only with a good signature.

**Versions** compare number by number between dots. An older version is refused unless asked for; the same version with another sha256 is refused.

### Installing a panel (D/engine/panels.ts:314-447)

The archive, `<id>-<version>.tar.gz` (P/pack.ts), holds `manifest.json`, `dist/`, the base folder, and `branding/` or `icon.png`, perhaps inside one wrapper folder.

1. Read and check the record; refuse a panel that needs a newer Paperboard.
2. Download to `panels/<id>.tmp-<ms>.tar.gz` while hashing: at most 2 GiB, 45 s without a byte, 30 min in all.
3. Unpack to `panels/<id>.staging-<ms>`: at most 100,000 entries, 4 GiB, 1,024 deep. Drop a lone wrapper folder.
4. The manifest's id and version must match the record.
5. Stop the service and the panel's workloads, park the old folder, move the new one in, start it and wait until it is ready.
6. If that fails, put the old folder back and start it.

A **symlink** in `panels/` is a panel linked from a working tree, for development. Installing over it is refused. **DISK**: people who make panels have these.

Uninstalling keeps the panel's data unless asked to delete it.

### Packages (runtimes such as Java) **DISK**, **PANEL** (D/engine/packages.ts)

They live in `packages/<name>/`, with programs in `bin/`. An archive is described in one of two ways:

- `layout`: `wrapped` (one folder around it, the default), `root`, or `bin` (it holds programs only).
- `recipe`: `{"unpack":"zip|tar|tar.xz|dmg|msi|file","take":{"bin/java":"path/in/archive"}}`, 1 to 16 takes. `file` takes the download itself. Its digest is the SHA-256 hex of `JSON.stringify([unpack, entries of take, sorted])` (packages/release/src/recipe.ts).

A package in use is replaced only when no workload runs from it. Packages can be downloaded again, so a rewrite may start over, but not while a running supervisor's program is in the old folder.

### How the rewrite reaches a v0.5 server **DISK**

This path must work, or servers without a screen stay on v0.5. It runs at start and every 6 hours, on Linux and macOS, only in the compiled server (D/packages/selfUpdate.ts, craneUpdate.ts).

1. It reads `/paperdl/crane/index.json` and checks the signature.
2. It downloads a `.tar.gz` that must hold a file named `papercrane-<platform>`.
3. It runs `<new> --version`. **The new program must print exactly the version, and exit 0, within 30 s**, on every computer v0.5 runs on.
4. It writes `<executable>.update/state.json` (`{version, binarySha256}`), parks the old program as `<executable>.update/previous`, and renames the new one into place.
5. It exits with code 75 and the service manager starts the new one.

The new program must then delete `<executable>.update`, once its own version and SHA-256 match `state.json`. While the folder is there, v0.5's code refuses the next update.

The desktop app updates with electron-updater from `https://i.paperboard.dev/pb/latest*.yml` (app id `dev.paperboard.paperboard`), or by package on Linux. The same feed has to offer the rewrite in a form that updater can install *(inferred)*.

### The command line that installed services keep **DISK**

`install-service` wrote the command line into the service, so it never changes by itself: `papercrane --headless`, perhaps with `--port N`, `--host H`, `--data-dir D`, and on Windows `--exit-with-parent`.

| System | Where |
|---|---|
| Linux | `~/.config/systemd/user/<name>.service` or `/etc/systemd/system/<name>.service`: `Restart=on-failure`, `RestartSec=5`, `KillMode=process`, `OOMPolicy=continue` |
| macOS | `~/Library/LaunchAgents/dev.paperboard.<name>.plist` or `/Library/LaunchDaemons/…`: `KeepAlive` unless it ended well, `AbandonProcessGroup` |
| Windows | a scheduled task, and a firewall rule |

`<name>` is `papercrane` unless chosen. A stop must stop only the daemon: workloads go on, and the next daemon adopts them.

Commands people and scripts use: `pair`, `status`, `identify`, `closeall` (each with `--json`), `mcp`, `cloud link`, `install-service`, `uninstall-service`, all with `--data-dir`. Exit codes (D/cli/cli.ts:19-32): 0 done, 1 failed, 2 wrong command line, 3 no daemon runs, 75 restart me, 130 interrupted.

## 9. Backups

**DISK** for reading: a backup is what people have when all else is lost. **PEER** for writing: several computers share a location, and v0.5 reads what the rewrite puts there.

> **Keep writing format 3 while a v0.5 computer uses the location.** v0.5 refuses to list a target's backups at all when it finds one record it can't read, and then it can't make new ones there either (D/backups/catalog.ts:100-121, service.ts:252-254). A new format needs new file names, which v0.5 passes over: it looks only at names that match the pattern below.

### Files at a location (D/backups/catalog.ts:1-45)

```
<panel id>/<target or _panel>/<id>.json         the record, written last
<panel id>/<target or _panel>/<id>.pblist       the list of files
<panel id>/<target or _panel>/<id>.pbbackup     the archive's first part
<panel id>/<target or _panel>/<id>.2.pbbackup   the next, and so on
```

- `id` is `YYYYMMDD-HHMMSS-<6 hex>` in UTC, so ids sort by time.
- A target is the panel's own name for a thing, such as a server's id: `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`.
- Characters outside `A-Za-z0-9_.-` in a panel id become `_` in the folder's name.
- A backup exists once its record does. A file is never written twice. Nothing is encrypted by Paperboard.

**The record** (at most 1 MiB):

```json
{"format":3,"id":"20261214-031500-a1b2c3","panelId":"dev.paperboard.gameserver","target":"s1",
 "createdAt":"2026-12-14T03:15:09.120Z","size":734003200,"sha256":"<hex, of the .pblist file>",
 "panelVersion":"0.5.0","label":null,"root":null,"paths":["servers/s1"],"exclude":["servers/s1/cache"],
 "added":1048576,"needs":["20261213-031500-d4e5f6"],
 "computer":{"id":"c-…","name":"Desk"},"name":"Survival"}
```

- `size` counts all its files, `added` those packed this time. `needs` names at most 50 earlier backups whose archives hold the rest.
- `paths` and `exclude` have at most 64 entries each: relative, `/` between names, at most 1,024 characters, none empty, `.` or `..`. `[""]` is the whole storage. No path is inside another.
- `root` is null, or a folder on that computer that isn't the panel's. Such a backup is never restored in place, only copied out.

**The list** is gzipped JSON, at most 64 MiB (256 MiB unzipped) (D/backups/list.ts:46-103):

```json
{"format":3,"scannedAt":1765682100000,"data":{"any":"JSON"},
 "archives":[{"id":"20261214-031500-a1b2c3","bytes":1048576,"parts":[{"size":734121,"sha256":"…"}],"sections":[0]}],
 "folders":["servers/s1/world"],
 "files":[["servers/s1/world/level.dat",2048,1765682000000.5,1765682000000.5,420,"<sha256>",0,0]]}
```

A file's row is path, size, mtime, ctime (ms, may have a fraction), mode, SHA-256, index into `archives`, index into that archive's `sections`. `data` is the panel's own JSON, at most 16 MiB. At most 500,000 files.

**The archive** is a tar of the new files, each under `files/`, with pax headers where needed. It is gzipped in sections: a new gzip member begins with the first file after 4 MiB, and `sections` holds where each starts, so one file can be read without the rest. Put together, the parts are a valid `.tar.gz`. A part is at most 64 MiB. Links are never stored.

**Format 2**, from before v0.5, has no list: a record with `format: 2` and one `.pbbackup` of up to 5 GiB, a `.tar.gz` of `data.json` and `files/…`. `sha256` and `size` are the archive's. Read it; never write it.

### Making and removing one

1. Ask the panel (`before-backup`), copy the files while it waits, then tell it (`after-backup`), also when copying failed.
2. A file is unchanged when its size, mtime and ctime are, and both times are more than 2.5 s older than the last `scannedAt`; else its contents are compared. An archive less than half used is leaned on no more.
3. Put the parts, then the list. Look at the location again: every needed archive must still be whole. Then put the record.
4. To remove one: the record first, then the list, then each archive that no other record and no list without a record needs.
5. Files without a record go after 7 days.

Steps 3 and 4 are how two computers share a location without a lock. **PEER**: keep that order.

A restore checks every part and every file against the list, refuses a backup from a newer version of the panel, asks `before-restore` (which may answer other paths), swaps the files in, and tells `after-restore`; when that fails, the old files go back.

### An interrupted restore, `backups/.work/restore-<uuid>/` **DISK** (D/backups/restore.ts)

`journal.json` is `{"panelId","units":[{"path","existed"}],"exclude":[…]}` and `parked/` holds the originals. While the journal exists, the restore isn't finished: at start, before any service runs, put each parked unit back, last first, and delete a unit that didn't exist before. Excluded paths that went back to the live folder go into the original first. Then delete the journal, then the folder. Everything else in `.work` is left over. **Do this on the first run**, or an update during a restore leaves a panel half swapped.

### Locations

`backups/destinations.json` † (D/backups/config.ts):

```json
{"version":1,"destinations":[],"panels":{"dev.paperboard.gameserver":"local"},
 "targets":{"dev.paperboard.gameserver":{"s1":"d-0123456789ab"}},"held":{"d-0123456789ab":"<rev>"}}
```

- `panels` says where a panel's backups go, `targets` where one target's do. `destinations` holds locations from before v0.5 that aren't in the shared list yet; `held` says which `rev` of a location's sign-in this computer has.
- Location ids: `local` (this computer's `backups/panels/`), `c-<16 hex>` (a paired computer), `d-<12 hex>` (added). At most 16 added.

An added location is a line in the shared list (section 5), `{id, label, rev, kind, …}` with a label of at most 60. What signs in to it is in the vault, owner `shell-backups`, named `<location id>.<name>`.

| `kind` | Settings | Vault | Files are at |
|---|---|---|---|
| `device` | `device:{computer, driveId}` | none | `.paperboard-ext/backups/` on the drive whose `.paperboard-ext/id` is `driveId` (32 hex) |
| `s3` | `s3:{endpoint, region, bucket, prefix, accessKeyId, pathStyle}` | `secret-key` | `<prefix>/<name>`, signature version 4 with `UNSIGNED-PAYLOAD` for uploads |
| `gdrive` | `drive:{clientId, folderId}` | `client-secret`, `refresh-token` | the folder `folderId`; the file's name is its **whole** path, slashes included |
| `onedrive` | `oneDrive:{clientId, driveId}` | `refresh-token`, replaced at each use | `/me/drive/special/approot:/<name>` |
| `dropbox` | `dropbox:{clientId, accountId}` | `refresh-token` | `/Paperboard Backups/<name>` in the app's folder |

In Google Drive, a format 2 backup is one file `<id>.pbbackup` with `appProperties.pbFormat` = `"2"` and the record as its description (D/backups/driveStore.ts:52-81).

The sign-ins belong to Paperboard's own app registrations. A rewrite must use the same client ids, or everyone signs in again; Google and Dropbox also show an app only its own files.

### Between computers **PEER**

| Action | Params | Answer |
|---|---|---|
| `backup:stored` | `{prefix}` | `{files:[{name,size}], available}` |
| `backup:stored-folder` | `{name}` | makes the folder the next upload goes in |
| `backup:stored-remove` | `{name}` | removes one file |
| `backup:location-secrets` | `{locationId}` | `{rev, secrets:{"refresh-token":"…"}}` |

The files themselves travel as `PUT` and `GET https://<computer>/dav/backups/panels/<name>`, pinned TLS, with the peer token as bearer (D/backups/peerStore.ts).
