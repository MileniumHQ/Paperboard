# Paperboard in Blood: design

Version: **v0.6-exp**. Unreleased until Blood is ready.

The rule for every part: keep what people see and rely on, and drop the machinery around it. Fewer
lines means fewer places for problems. If a part can't say its user-facing job in one sentence, it
doesn't get rewritten.

## Processes

```
 app ──┐                       ┌── panel: terminal
       ├── daemon (per computer) ── panel: drive
 app ──┘        │              └── panel: ...
                └── daemon on another computer
```

- **daemon**: owns the socket, starts panels, passes frames along. It never looks inside a view.
- **panel**: one native program per panel per computer. It holds its state *and* describes its UI.
- **app**: draws what panels describe. It holds only what belongs to a window: focus, scroll
  position, text being typed, animation.

## Panel model: separate processes that describe their UI

A panel sends a tree of PaperUI components (JSON) whenever its state changes. The app draws it
natively and sends back events (`pressed "close" on tab 3`).

| | Separate process | Dynamic library | WebAssembly |
|---|---|---|---|
| A panel crash | that panel restarts | the app dies | that panel restarts |
| Built with another Blood version | works, the wire is the contract | breaks, Blood has no stable ABI | works |
| Other languages | any | C ABI only | those that target WASM |
| PTYs, game servers, files | yes | yes | needs a host API for each |
| Cost | one hop per event, about 0.1 ms | none | a runtime inside the app |

What this removes: today every panel is a web page *and* a service, with a contract, a client, a
cache and reconnection between them. Here the panel's state and its UI are in one process, so that
whole layer is gone. A view on another computer or on a phone is the same stream over a longer wire.

**A panel is any program.** Blood is what our five are written in, not what a panel is. Only this is
the contract, and nothing in it may depend on Blood:

- how it's started: an executable in the panel's folder, with the socket's address and a one-time
  token in its environment
- the frames below, and the JSON in them
- PaperUI: its component names, props and token names

A Rust panel would need a library for those three and no change here. We don't write one now.

## PaperUI is the spec

`packages/paperui` stays the source of PaperUI. The app is a second implementation of it:

- `paper/component.blood`: the components and props, by PaperUI's names. A handler prop holds an
  action's name, which comes back when the component is used.
- `paper/names.blood` and `paperui/tokens.blood`: the values props accept and the tokens, for light
  and dark. `tools/paperui.ts` writes both from PaperUI's own source, so they can't drift.
- `paperui/`: draws them.

A component gets here when something in the app needs it.

**What stays in the app** because it needs every frame: scrolling, text editing, animation, and
drawing terminals. A panel sends a terminal's bytes as a stream and the app emulates and draws it.
Custom drawing (the Blocks canvas) sends shapes, and drags are answered in the app.

## Wire

One frame, over a Unix socket on the same computer:

| bytes | |
|---|---|
| 4 | length of what follows, little endian |
| 1 | kind: 0 control, 1 view, 2 stream |
| 8 | view ID, 0 for control |
| rest | JSON for control and view, raw bytes for stream (first 4 bytes: stream number) |

- The daemon reads control frames. It routes the others by view ID without decoding them, so what a
  view can say changes without changing the daemon.
- JSON fields have defaults, and unknown ones are skipped: old and new sides can talk.
- **Streams** have a window: the receiver confirms what it has drawn, and the sender stops at 1 MB
  unconfirmed. A program flooding its output can't fill memory or freeze anything.

## Edges kept narrow

Blood changes daily, so what depends on its unstable parts sits in one place each:

- `paperui/`: PaperUI components on `ui`
- `paper/link.blood`: sockets
- `paper/component_json.blood`: how a component is written, since the derived form is Blood's own
- `patches/`: changes to Blood's own packages, applied by `tools/setup.sh`
- TLS and cryptography: OpenSSL behind one interface, never `std.crypto`
