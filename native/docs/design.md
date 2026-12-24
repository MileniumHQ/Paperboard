# Paperboard, rewritten in Rust: design

Version: **v0.6-exp**, unreleased. It lives in `native/`, beside the code it replaces.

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

## A panel is any program

Ours are written in Rust, but that isn't what makes something a panel. Only this is the contract,
and nothing in it may depend on Rust:

- how it's started: an executable in the panel's folder, with the socket's address and a one-time
  token in its environment
- the frames below, and the JSON in them
- PaperUI: its component names, props and token names

Panels are separate processes, not libraries in the app: one that crashes restarts alone, and one
built with another version still works. The cost is one hop per event.

There are no third-party panels, so v0.5's panel API isn't kept.

## PaperUI is the spec

A panel sends a tree of PaperUI components whenever its state changes. `packages/paperui` stays the
source of PaperUI, and there are two ways to draw that tree:

- **The app** draws it natively with GPUI, in `paperui/`.
- **The web client** draws it with `packages/paperui` itself. Text input, screen readers and phone
  keyboards are the browser's own, which a canvas would have to imitate.

What keeps the two together:

- `paper/src/component.rs`: the components and props, by PaperUI's names. A handler prop holds any
  JSON, which comes back unchanged when the component is used.
- `paper/src/names.rs` and `paperui/src/tokens.rs`: the values props accept, and the tokens for
  light and dark. `tools/paperui.ts` writes both from PaperUI's own source.
- `tools/fonts.py`: PaperUI's fonts, cut into the weights the app uses.

A component gets here when something in the app needs it.

**What stays in the window** because it needs every frame: scrolling, text editing, animation, and
terminals. A panel sends a terminal's bytes as a stream, and the window emulates and draws it.
Custom drawing (the Blocks canvas) sends shapes, and drags are answered in the window.

## Why GPUI

Tested with 0.3.0 on Linux, 2026-12-23: PaperUI's fonts and icons draw right, a window uses 34 MB of
its own memory, and jumping through a list of 100,000 rows takes about 4% of one core.

- It draws natively on Linux, macOS and Windows, with a web and an experimental iOS backend.
- It has flexbox, which is what PaperUI's styles are written in, and AccessKit for screen readers.
- It's before 1.0 and its API still changes, so it's used in `paperui/` and `app/` only.

Known gap: it doesn't set the axes of variable fonts, hence `tools/fonts.py`.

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
