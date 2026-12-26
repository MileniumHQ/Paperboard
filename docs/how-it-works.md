# How Paperboard works

The short version, for explaining Paperboard to someone. [design.md](design.md) has all of it.

## In one breath

Paperboard is three kinds of programs that talk to each other:

- **The app** is the window. It draws what it's told and passes on clicks and typing.
- **The daemon** (called `papercrane`) runs in the background on each computer. It starts panels, carries messages between
  everyone, and keeps your computers connected.
- **Panels** are the actual tools: Game Server, Drive, Terminal, Bot Creator. Each one is a small program of its own.

If you know the web: panels are like server-rendered apps, the daemon is the router, and the app is the browser.

## What happens when you click something

Say you press Start on a Minecraft server:

1. The app sends "this button was pressed" to the daemon, which passes it to the Game Server panel.
2. The panel starts the server and changes its own state.
3. The panel describes its page again, as a list of PaperUI components: a card, a badge that says Online, a Stop button.
4. Only what's different is sent back, and the app draws it.

So a panel never draws anything. It says "a button that says Start", and the app knows what a PaperUI button looks like and
how it moves. That's why every panel looks the same without trying to.

What has to be instant stays in the window: scrolling, typing, dragging and animations never wait for a panel.

## Why it's fast now

Before v0.6 each panel was a website inside a browser that came with the app (Electron), plus a service behind it, and the two
had to be kept in step. Now there's no browser in the app. It draws straight to the graphics card with
[GPUI](https://www.gpui.rs), the library that the Zed editor is made with, and a panel is one program instead of two.

## Why things keep running

A game server or a shell doesn't belong to the app, or even to its panel. Each one has a **keeper**, a tiny program that does
nothing but hold it and remember what it printed last.

- A panel crashes: the server goes on, and the panel finds it again when it's back.
- Paperboard updates: the same.
- You close the window: it hides, and everything goes on.
- You quit the app: what runs ends half a minute later, so opening it again right away loses nothing. On a computer where
  the daemon runs as a service, everything goes on.

## Several computers

Pair two computers with a code and they act as one. There is no main one.

- The window only talks to its own computer. The panel there asks its copies on the others and shows everything together,
  so one Terminal has the tabs of all your computers, and one Drive has all your files.
- They talk to each other directly, and it's encrypted.
- If one goes offline, its things are shown as offline, and it's connected again by itself.
- What they share, such as the way Home is arranged, is the same on all of them.

## In a browser, and Cloud

A browser gets the same panels. It's another window: the panel sends the same list of components, and a small web page draws
them with the TypeScript version of PaperUI. Panels don't know or care which of the two is looking.

Paperboard Cloud lets you do that from anywhere. It only carries messages between your browser and your computer. They're
encrypted from one end to the other, so Cloud can't read them, and your computers decide by themselves who gets in.

## Where things are

| What | Where in the code | Written in |
|---|---|---|
| The app's window | `apps/paperboard` | Rust |
| The daemon | `apps/daemon` | Rust |
| The panels | `panels/` | Rust |
| What panels are written with | `packages/paper` | Rust |
| PaperUI in the app | `packages/paperui-native` | Rust |
| The small Linux that runs some game servers on a Mac | `packages/linux` | Rust |
| PaperUI in browsers, which is the original | `packages/paperui` | TypeScript |
| The page in a browser | `apps/web` | TypeScript |
| The websites and online services | `apps/paperdocs`, `services/` | TypeScript |

Your own things are in the Paperboard folder (`~/.paperboard`), which is the same one that v0.5 used.

## Words you'll run into

- **Crate**: Rust's word for a package. `Cargo.toml` is its `package.json`.
- **View**: one panel open in one window.
- **Everywhere**: the part that puts a panel's things from all computers together.
- **Look**: something that's only worked out while someone has it open, such as a server's list of players.
- **Block**: something a panel can do without a window, for automations and AI apps.
- **Registry**: where panels and packages like Java are downloaded from. What's downloaded is signed, and checked before it's
  used.
