# Paperboard

This is the official repository for all things Paperboard. It's a monorepo, so it contains various different softwares including APIs, panels, websites, and of course...the app itself.

A quick brief on what Paperboard is - it's essentially a home for your server. The end goal is to let any task that needs self-hosting incredibly easy, without the need for any programming experience or terminal knowledge, whether that be a Discord bot or a Minecraft server Paperboard is designed to be a simple, consistent, and satisfying experience through-and-through.

Each tool in Paperboard is a panel, a self-contained project that can be instantly downloaded through the official registry and interacts with the rest of the app using APIs.

The app, the server daemon and the panels are written in Rust. The websites, the services and the page that shows panels in a browser are TypeScript, CSS and SolidJS. I'll explain everything here briefly. [docs/how-it-works.md](docs/how-it-works.md) is the short story of how it works together, and [docs/design.md](docs/design.md) is the long one.

## Definitions

The repo has four kinds of parts:

- `apps/` are the programs Paperboard ships
- `services/` are online API services, typically on ariapis.com
- `packages/` are what those share: Rust crates and npm packages
- `panels/` are the first-party panels that make Paperboard what it is

`scripts/` at the root holds the gate (`scripts/gate`), the release tooling (`scripts/publish`) and what helps while developing (`scripts/dev`). `docs/` is about this repo; the docs for people are in PaperDocs.

- **Paperboard** (`apps/paperboard`) is the desktop app: a native window that draws whatever the panels describe, with [GPUI](https://www.gpui.rs).
- **The server daemon** (`apps/daemon`, which the code likes to call PaperCrane but it really shouldn't) runs on every computer. It starts the panels, passes messages between them and whoever is looking, and connects your computers. It comes with the app, and on its own for other computers.
- **The web page** (`apps/web`) draws the same panels in a browser. The daemon has it built in.
- **paper** (`packages/paper`) is what panels are written with: their pages, files, blocks, backups and settings, and the messages between everything.
- **PaperAPI** (`packages/paperapi`) is v0.5's API for panels in TypeScript. The websites, PaperUI and Paperboard Cloud still use parts of it.
- **PaperUI** (`packages/paperui`) provides a distinctive and unified design language for Paperboard UI. It's primarily components, with over 40 of them. It also includes tokens for spacing, fonts, and colors. `packages/paperui` draws it in browsers and `packages/paperui-native` in the app, so a new component goes in both.
- **PaperDocs** (`apps/paperdocs`) is a Cloudflare Worker that serves the landing pages for Paperboard as well as the official docs and blog. It contains the entire documentation for PaperAPI and PaperUI.
- **Origami** (`services/origami`) is a Cloudflare Worker behind package downloads and updates. It contains a registry of packages like Java, as well as CDN services for panels and Paperboard.
- **Library** (`services/library`) is the panel store as a web page, served by Origami. The app has its own, which reads the same registry.
- **Arilink** (`services/arilink`) is a worker that provides shortlinks on https://pbd.lc.
- **Panel APIs** (`services/panelapis`) provides web APIs for panels that need them.
- **Issues** (`services/issues`) collects the issues people send from the app's Report an Issue, at https://issues.ariapis.com.
- **npx** (`packages/npx`) is `npx @mileniumhq/paperboard`, which installs Paperboard or runs its server daemon.
- **testkit** (`packages/testkit`) runs real daemons and panels in the tests.
- **backups, disks, fetch, folders, online and pictures** (`packages/`) are crates that the daemon and the panels share.

And of course, the panels:

- **Game Server** (`dev.paperboard.gameserver`) is a great example of what a Paperboard panel should be. It runs servers for Minecraft, Terraria, Palworld, Rust, Team Fortress 2, Counter-Strike 2 and Garry's Mod, with rich features like player management, plugin search, and even a world map. And more. Usually when you say "and more" that means you ran out of things to say, but this panel keeps on giving.
- **Bot Creator** (`dev.paperboard.botcreator`) has a basic interface for creating and viewing the state of a Discord bot, but where it really shines is in its blocks, which can make fully interactive Discord bots.
- **Drive** (`dev.paperboard.drive`) keeps your files on the computer Paperboard runs on. Drop files in, look at them in a preview, and sort them into folders.
- **Home** and **Settings** (`panels/home`, `panels/settings`) are Paperboard's own pages, made the same way and built into the daemon.
- **Terminal** (`dev.paperboard.terminal`) is a Terminal for when you want to use a Terminal in Paperboard. It used to be simple, but features like split tabs and saved commands have been added.

## Development

The Rust parts are a Cargo workspace and the TypeScript parts are a Bun workspace. They work the same way: `Cargo.toml` is to a crate what `package.json` is to a package, and the ones at the root list all of them. Install [Bun](https://bun.com/get) and [Rust](https://rustup.rs), then:

```zsh
git clone https://github.com/MileniumHQ/Paperboard
cd Paperboard
bun install
bun run app    # builds everything and opens the app
bun run web    # the same in a browser: prints an address
```

Both keep their data in `target/try`, away from an installed Paperboard. The first build takes a while, and later ones only build what changed. The tests also need [Go](https://go.dev/dl/), to run what v0.5 left behind.

`bun run gate <target>` checks a part, such as `bun run gate terminal`. The targets are in [AGENTS.md](AGENTS.md).

## Issues

If you find a bug, Issues are welcome and encouraged! Just submit a fairly comprehensive report based on your problem and we'll try our best to reproduce it. In the app, **Settings → Help → Report an Issue** sends what you type straight to us.

**HOWEVER, if you want to avoid back and forth...**

This repo has a [trissue](https://github.com/pxlkt/trissue) config, which is a really convenient way to diagnose projects using agents. If you use Claude Code, Codex, or any harness, this can pull together an issue with minimal effort on your end.

To use it, ensure you have npm installed, and run:

```zsh
npx trissue MileniumHQ/Paperboard
```

You'll be prompted to explain your issue and select a harness. Once the issue is created, you can submit it to GitHub using the gh CLI or by copying it.

## Agents & Contributing

More information about contributing is available in [CONTRIBUTING.md](CONTRIBUTING.md). PRs welcome!

The overwhelming majority of this codebase is built with agents, therefore it's agent-first and has an AGENTS.md containing a list of rules for agents (and contributors) to follow.

The code license varies by project, but most code here is under PolyForm Noncommercial...with exceptions! PaperUI, PaperAPI, and PaperDocs are all MIT licensed. Due to that variation, the project has no root license.

Thanks for taking a look. Let's build the future of Paperboard together!

---

© 2026 Milenium
