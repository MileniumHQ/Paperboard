# Make your own panel

A panel of your own is a folder with a program and a manifest that Paperboard adds from your computer to all of your computers. Nobody has to publish or review it. A coding agent can make one with Paperboard's MCP, and this page is what that agent reads.

## How a panel works

A panel is one program. Paperboard starts it when someone opens it and connects to it. The program sends its page as a tree of PaperUI components, and Paperboard draws that in the app and in browsers. A press comes back to the program, which changes its state and sends the page again. There is no HTML, no CSS and no web server.

A panel has the same access as the account that runs Paperboard: files, network and other programs. Paperboard doesn't sandbox it. Add only panels whose code you trust.

## The loop

1. Call `start_panel` with a new folder, an ID and a name. It writes a small panel that works.
2. Write the panel in `panel.ts`. Read `components.ts` for every component and its props. Leave `components.ts`, `paperboard.ts` and `build.ts` as they are.
3. Check and build it. The first time, run `bun install` before:

```sh
bun run build
```

4. Call `import_panel` with the full path of the `build` folder that this makes. It adds the panel, or replaces the one you added before, opens its page once and tells you what the page shows. Fix what it says is wrong.
5. Call `use_panel` to do what a person would: add something, open it, delete it, type nonsense. It tells you what the page shows then. There is no need for a stand-in of Paperboard. What you do is real, so remove what you added to try it.
6. Repeat until the panel does its whole job.

The build needs [Bun](https://bun.sh). What it makes runs without Bun, on this kind of computer only: other computers of that kind get it by themselves.

Without an agent, pack `build` as a .zip and choose **Upload Panel** in the Panel Library.

## The manifest

```json
{
    "id": "com.example.notes",
    "name": "Notes",
    "description": "Short notes, one press away",
    "publisher": "Ada Lovelace",
    "version": "0.1.0"
}
```

- `id` is the panel's identity and where its data is filed. Use small letters and a domain, or `local.` and a name. IDs that begin with `dev.paperboard.` are refused.
- `program` is the file to run. The build writes it for you.
- `publisher` is who made it. Leave it empty when you don't know. Never put someone else's name there.

## The icon

People find a panel by its icon, so draw one in `icon.svg`. The build makes a picture of it. Paperboard's icons are a family: a tile of two layers, a color with a darker one behind it, and a white shape on top. The starter has the tile. Give it a color that fits the panel, and one large shape that says at a glance what it's about.

## State and windows

State that is the same for everyone goes in the program: variables, and `stored` for what has to be there after a restart. State of one window, such as the chosen page or an open dialog, goes in `window`. This is how the pages below are put together:

```ts
const servers = stored<Server[]>("servers", []);

const pages: Record<string, (window: Mine, server: Server) => Node> = { overview, chat, players, plugins, options, backups, advanced };
const wizard: Record<string, [string, (window: Mine, game: Game) => Node]> = { Software: ["Server Software", software], Version: ["Choose Version", version], Install: ["Install", installing] };
const all = (window: Mine) => {
    const by = (id: string) => servers.value.find((own) => own.id === id);
    const [server, menu, removes, game] = [by(window.server), by(window.menu), by(window.removes), games.find((own) => own.id === window.game)];
    const step = wizard[window.step];
    return PaperPlaces({
        key: "view",
        places: server ? [{ title: server.name, onBack: () => { window.server = ""; window.step = ""; } }, ...(step ? [{ title: step[0] }] : [])] : [],
        children: [
            server ? (step ? step[1](window, server.game) : one(window, server)) : home(window),
            window.choosing && !server && chooseGame(window),
            window.choosing && !server && game && nameIt(window, game),
            menu && more(window, menu),
            removes && remove(window, removes),
        ],
    });
};
run({ window: (): Mine => ({ server: "", page: "overview", menu: "", removes: "", step: "", choosing: false, game: "", name: "", kind: "vanilla", version: "", search: "", releases: true, early: false, player: "", filter: "All", draft: "", asks: "" }), view: all });
```

- `view` runs again after every handler. Call `redraw()` when something else changed the state, such as a timer or an answer from the network.
- Give everything in a list that changes a `key` or `value` that stays the same, such as an ID. Never use its place in the list.
- A `PaperInput` keeps what is typed by itself. `onSubmit` gets the text at Enter, `onChange` when the field is left, and `onInput` at every letter.
- `PaperPlaces` is around everything, with the dialogs beside the page. It puts where someone is, and the way back, into the bar. Give each page a `key` of its own, and Paperboard moves from one to the other.
- `view` only reads state. Start timers and requests outside of it.

## How Paperboard's panels think

A panel is an app for one job. Paperboard's own feel alike because they're made with the same thinking, not because they have the same pages. This is that thinking, and after it are the pages it led to in Game Server and Settings.

**It begins with what somebody came for.** Someone opens Game Server to see whether their server is up and what's happening on it, so that's what the page of a server is. Drive opens with files, Terminal with a terminal. Ask what the person who opens yours wants to see or do, and let that be the page. The rest of the panel is arranged around it.

**The panel does the work.** Making a server asks which game, what it's called, which software and which version. The port, the memory and the rest have good answers already, so nobody meets them on the way. They're in Options for whoever goes looking, and what very few need is in Advanced.

**One thing at a time.** Each step of the setup is one decision with room around it. Each page is about one part of the server, and the menu says which.

**Things look like what they are.** Minecraft is there with its own art and its own logo, and a player with their own face, because that's how people know them. An address reads as text with a small way to copy it. A button says what it does.

**The interface is quiet.** Titles only name where you are: "Servers", "Players", "Choose Version". Words are few, colors mean something, and the content is the loudest thing there is.

**What belongs together is together.** Settings are in groups, a search is right above what it searches, and what can be done stands beside how it's going.

## The pages this led to

Here's how the thinking turned out for game servers, as they are in Paperboard today. They show how the components fit together and how much is on a page. A garden, a camera or a bookshelf has its own answers to the same questions, so where yours wants something else, make that.

The examples share these:

```ts
const icon = (symbol: string) => PaperIcon({ symbol });
const row = (gap: "onefourth" | "half" | "threefourths" | "full", children: Child[]) => PaperFlex({ direction: "row", align: "center", gap, children });
const quiet = (text: string) => PaperText({ size: 2, color: "text-subtle", children: text });
```

### Servers

There can be many, so the panel opens with all of them. A card has just enough to pick one and see whether it's fine.

```ts
const home = (window: Mine) => {
    const add = PaperButton({ key: "new", variant: "success", effect: true, onClick: () => { window.choosing = true; }, children: [icon("add"), "New server"] });
    if (!servers.value.length)
        return PaperPage({
            key: "servers",
            width: "wide",
            children: [
                PaperPageHeader({ icon: "dns", title: "Servers" }),
                PaperEmptyState({ icon: "dns", title: "No servers yet", description: "Choose a game, set up a server, and invite your friends.", children: [add] }),
            ],
        });
    return PaperPage({
        key: "servers",
        width: "wide",
        children: [
            PaperPageHeader({ icon: "dns", title: "Servers", children: [add] }),
            PaperGrid({
                key: "servers",
                min: "card-min",
                even: true,
                children: servers.value.map((server) =>
                    PaperMediaCard({
                        key: server.id,
                        banner: server.game.art,
                        bannerAlt: `${server.game.name} art`,
                        icon: [PaperAvatar({ src: server.game.logo, size: "large", shape: "square", fallbackIcon: "dns" })],
                        title: server.name,
                        subtitle: `${server.game.name} · ${server.kind} ${server.version}`,
                        badge: [server.online ? PaperBadge({ variant: "success", children: "online" }) : PaperBadge({ variant: "monochrome", children: "offline" })],
                        footerLeft: [quiet(server.online ? `Port ${server.port} · ${server.players.length}/${server.most} players` : `Port ${server.port}`)],
                        footerRight: [PaperButton({ key: `more ${server.id}`, variant: "text", icon: true, title: "More", onClick: () => { window.menu = server.id; }, children: [icon("more_vert")] })],
                        onClick: () => { window.server = server.id; window.page = "overview"; },
                    }),
                ),
            }),
        ],
    });
};
```

What's rarely needed waits behind three dots. Before something goes away, the question says what will happen and what stays.

```ts
const more = (window: Mine, server: Server) => {
    const close = () => { window.menu = ""; };
    return PaperContextMenu({
        key: `menu ${server.id}`,
        target: `more ${server.id}`,
        placement: "below-right",
        onClose: close,
        children: [
            PaperContextMenuItem({ icon: "open_in_new", onClick: () => { window.server = server.id; close(); }, children: "Open" }),
            PaperSeparator({}),
            PaperContextMenuItem({ icon: "delete", danger: true, onClick: () => { window.removes = server.id; close(); }, children: "Remove" }),
        ],
    });
};
const remove = (window: Mine, server: Server) => {
    const close = () => { window.removes = ""; };
    return PaperModal({
        key: "dialog",
        title: `Remove ${server.name}?`,
        onClose: close,
        children: [PaperFlex({ gap: "half", children: [PaperText({ children: "The server will stop and leave this list. Its files and backups will be kept." })] })],
        footer: [
            PaperButton({ variant: "text", onClick: close, children: ["Cancel"] }),
            PaperButton({ key: "sure", onClick: () => { servers.value = servers.value.filter((own) => own !== server); servers.save(); close(); }, children: ["Remove server"] }),
        ],
    });
};
```

### Setup

Picking a game is the fun part, so it's a page full of art. Then a name, and a page for each decision that's left.

```ts
const chooseGame = (window: Mine) =>
    PaperModal({
        key: "games",
        title: "Choose a game",
        size: "full",
        onClose: () => { window.choosing = false; },
        children: [
            PaperGrid({
                key: "games",
                min: "card-min",
                even: true,
                children: games.map((game) =>
                    PaperMediaCard({
                        key: game.id,
                        banner: game.art,
                        bannerAlt: `${game.name} art`,
                        icon: [PaperAvatar({ src: game.logo, size: "large", shape: "square", fallbackIcon: "sports_esports" })],
                        title: game.name,
                        description: game.tagline,
                        onClick: () => { window.game = game.id; },
                    }),
                ),
            }),
        ],
    });
const nameIt = (window: Mine, game: Game) =>
    PaperModal({
        key: "dialog",
        title: `New ${game.name} server`,
        onClose: () => { window.game = ""; },
        children: [PaperFlex({ gap: "full", children: [PaperInput({ key: "name", label: "Server name", fullWidth: true, autoFocus: true, onInput: (name) => { window.name = name; } })] })],
        footer: [PaperButton({ key: "sure", disabled: !window.name.trim(), onClick: () => { window.server = make(window.name.trim(), game).id; window.kind = game.recommended; window.choosing = false; window.step = "Software"; }, children: ["Continue to setup"] })],
    });
```

The one that suits most people says so and is already chosen, and a sentence helps with the others.

```ts
const software = (window: Mine, game: Game) =>
    PaperWizardStep({
        key: "Software",
        width: "panel-large",
        children: [
            PaperFlex({
                gap: "half",
                children: [
                    PaperText({ preset: "title", children: "Server Software" }),
                    PaperText({ preset: "body", children: "Pick a server software depending on your needs. You can change this later." }),
                    PaperSelector({
                        key: "software",
                        direction: "vertical",
                        value: window.kind,
                        onValueChange: (kind) => { window.kind = kind; },
                        children: game.kinds.map((kind) => PaperSelectorItem({ value: kind.id, icon: [PaperIcon({ src: kind.logo })], description: kind.about, children: kind.name })),
                    }),
                ],
            }),
        ],
        footer: [PaperButton({ key: "next", effect: true, onClick: () => { window.step = "Version"; }, children: ["Next", icon("arrow_forward")] })],
    });
```

```ts
const version = (window: Mine, game: Game) =>
    PaperWizardStep({
        key: "Version",
        width: "panel-large",
        fill: true,
        children: [
            PaperFlex({
                gap: "full",
                grow: true,
                children: [
                    PaperFlex({
                        gap: "half",
                        children: [
                            PaperText({ preset: "title", children: "Choose Version" }),
                            PaperText({ preset: "body", children: `Select a ${game.name} version for your ${window.kind} server.` }),
                        ],
                    }),
                    PaperFlex({
                        key: "picker",
                        gap: "half",
                        grow: true,
                        children: [
                            PaperInput({ key: "find version", placeholder: "Version", icon: "search", fullWidth: true, onInput: (text) => { window.search = text; } }),
                            PaperCard({
                                key: "kinds",
                                padding: "full",
                                children: [
                                    PaperFlex({
                                        direction: "row",
                                        gap: "full",
                                        wrap: true,
                                        children: [
                                            PaperCheckbox({ key: "releases", checked: window.releases, label: "Releases", onChange: (on) => { window.releases = on; } }),
                                            PaperCheckbox({ key: "early", checked: window.early, label: "Snapshots", onChange: (on) => { window.early = on; } }),
                                        ],
                                    }),
                                ],
                            }),
                            PaperCard({
                                key: "versions",
                                padding: "none",
                                shrink: true,
                                children: [
                                    PaperList({
                                        key: "version",
                                        value: window.version,
                                        borderless: true,
                                        fullWidth: true,
                                        scrollable: true,
                                        flex: true,
                                        onValueChange: (version) => { window.version = version; },
                                        children: versions.filter((own) => own.includes(window.search)).map((own) => PaperListItem({ value: own, children: own })),
                                    }),
                                ],
                            }),
                        ],
                    }),
                ],
            }),
        ],
        footer: [PaperButton({ key: "next", effect: true, onClick: () => { install(); window.step = "Install"; }, children: ["Next", icon("arrow_forward")] })],
    });
```

Waiting is easier when it shows what's going on:

```ts
const installing = (window: Mine) => {
    const done = steps.every((step) => step.is === "success");
    return PaperWizardStep({
        key: "Install",
        width: "panel",
        children: [
            PaperFlex({
                align: "center",
                gap: "full",
                children: [PaperLoaderGroup({ children: steps.map((step) => PaperLoader({ loaderStatus: step.is, percent: step.percent, label: step.name })) })],
            }),
        ],
        footer: [
            done
                ? PaperButton({ key: "next", variant: "success", effect: true, onClick: () => { window.step = ""; window.page = "overview"; }, children: ["Finish Setup", icon("check_circle")] })
                : PaperButton({ key: "cancel", variant: "text", onClick: () => { cancel(); window.step = ""; }, children: ["Cancel"] }),
        ],
    });
};
```

### A server

A server has many sides, so its pages are in a menu, grouped by what someone wants to do: play, change the software, look after the server.

```ts
const item = (value: string, symbol: string, name: string) => PaperListItem({ value, icon: symbol, children: name });
const one = (window: Mine, server: Server) =>
    PaperPanel({
        key: `server ${server.id}`,
        menu: [
            PaperList({
                key: "pages",
                variant: "menu",
                value: window.page,
                scrollable: true,
                onValueChange: (page) => { window.page = page; },
                children: [
                    item("overview", "dashboard", "Overview"),
                    PaperListLabel({ children: "Play" }),
                    item("chat", "chat", "Chat"),
                    item("players", "group", "Players"),
                    PaperListLabel({ children: "Software" }),
                    item("plugins", "extension", "Plugins"),
                    PaperListLabel({ children: "Server" }),
                    item("options", "tune", "Options"),
                    item("backups", "backup", "Backups"),
                    item("advanced", "settings", "Advanced"),
                ],
            }),
        ],
        children: [pages[window.page]!(window, server)],
    });
```

### Overview

It answers the questions in the order people have them. Is this the right one, and what do I give my friends? Is it on? How's it going? And then the biggest part, what's happening right now.

```ts
const overview = (window: Mine, server: Server) =>
    PaperPage({
        key: "overview",
        fill: "wide",
        children: [
            PaperFlex({
                key: "above",
                gap: "full",
                scrollable: true,
                children: [
                    PaperCard({
                        children: [
                            row("threefourths", [
                                PaperAvatar({ key: "icon", src: server.game.logo, alt: "Server icon", size: "xlarge", shape: "square", fallbackIcon: "dns" }),
                                PaperFlex({
                                    gap: "onefourth",
                                    grow: true,
                                    children: [
                                        row("half", [
                                            PaperText({ size: 3, weight: 600, children: server.address }),
                                            PaperCopyButton({ text: server.address, title: "Copy address" }),
                                        ]),
                                        row("half", [
                                            PaperText({ size: 4, color: "text-subtle", children: server.message || "No message of the day" }),
                                            PaperButton({ key: "message", size: "tiny", icon: true, title: "Edit message of the day", onClick: () => { window.asks = "message"; }, children: [icon("edit")] }),
                                        ]),
                                    ],
                                }),
                            ]),
                        ],
                    }),
                    PaperFlex({
                        direction: "row",
                        align: "center",
                        justify: "space-between",
                        gap: "half",
                        wrap: true,
                        children: [
                            PaperFlex({
                                direction: "row",
                                align: "center",
                                gap: "half",
                                wrap: true,
                                children: server.online
                                    ? [
                                          PaperButton({ variant: "danger", onClick: () => stop(server), children: [icon("stop"), "Stop"] }),
                                          PaperButton({ variant: "warning", icon: true, title: "Restart", onClick: () => restart(server), children: [icon("restart_alt")] }),
                                          PaperButton({ icon: true, title: "Save", onClick: () => save(server), children: [icon("save")] }),
                                      ]
                                    : [PaperButton({ effect: true, onClick: () => start(server), children: [icon("power"), "Start"] })],
                            }),
                            PaperFlex({
                                direction: "row",
                                align: "center",
                                gap: "onefourth",
                                wrap: true,
                                children: [
                                    PaperBadge({ variant: server.online ? "success" : "monochrome", children: server.online ? "online" : "offline" }),
                                    PaperBadge({ variant: "monochrome", children: server.version }),
                                    PaperBadge({ variant: "monochrome", children: server.kind }),
                                ],
                            }),
                        ],
                    }),
                    server.online && PaperGrid({
                        min: "card-min",
                        fit: true,
                        children: [
                            PaperGrid({
                                columns: 2,
                                children: [
                                    PaperStatTile({ icon: "group", label: "Players", value: `${server.players.length} / ${server.most}` }),
                                    PaperStatTile({ icon: "public", label: "Active world", value: server.world }),
                                ],
                            }),
                            PaperGrid({
                                columns: 2,
                                children: [
                                    PaperStatTile({ icon: "lock_open", label: "Join password", value: server.settings.password ? "On" : "Off" }),
                                    PaperStatTile({ icon: "schedule", label: "Uptime", value: server.uptime }),
                                ],
                            }),
                        ],
                    }),
                ],
            }),
            serverConsole(server),
        ],
    });
```

For a game server, what's happening is what the server says, and people run it by talking back, so that part is its console:

```ts
const serverConsole = (server: Server) =>
    PaperCard({
        key: "console",
        flex: true,
        minHeight: "field-wide",
        children: [
            PaperConsole({
                key: `console ${server.id}`,
                file: output(server.id).file,
                showInput: true,
                placeholder: "Command",
                prompt: "chevron_right",
                onCommand: (text) => tell(server, text),
                empty: [
                    server.online
                        ? PaperEmptyState({ icon: "terminal", title: "Nothing printed yet", description: "What the server prints shows up here." })
                        : PaperEmptyState({ icon: "terminal", title: "The server is stopped", description: "Start it and what it prints shows up here." }),
                ],
            }),
        ],
    });
```

`output(name)` in `paperboard.ts` holds the lines: `output(server.id).add(text)` adds to them, and a second argument says what a line is ("command", "info", "warn" or "error").

### Options and Advanced

A row for each setting, saved the moment it's changed. A description is there when the name can't say it alone.

```ts
const options = (window: Mine, server: Server) =>
    PaperPage({
        key: "options",
        children: [
            PaperPageHeader({ icon: "tune", title: "Options" }),
            PaperCard({ key: "search", padding: "full", children: [PaperInput({ key: "search", placeholder: "Setting", icon: "search", fullWidth: true, onInput: (text) => { window.search = text; } })] }),
            server.online && PaperQuote({ variant: "warning", icon: "warning", title: "Server running", children: ["Stop the server to change its options."] }),
            PaperFlex({
                key: "sections",
                gap: "full",
                children: [
                    PaperSettingList({
                        key: "options",
                        children: [
                            PaperSettingItem({ key: "maxplayers", title: "Maximum players", children: [PaperInput({ key: "maxplayers", type: "number", value: `${server.most}`, disabled: server.online, onChange: (most) => change(server, "most", Number(most)) })] }),
                            PaperSettingItem({ key: "port", title: "Port", description: "The TCP port players join on.", children: [PaperInput({ key: "port", type: "number", value: `${server.port}`, disabled: server.online, onChange: (port) => change(server, "port", Number(port)) })] }),
                            PaperSettingItem({ key: "secure", title: "Additional cheat protection", children: [PaperToggle({ key: "secure", checked: server.settings.secure, disabled: server.online, onChange: (on) => change(server, "secure", on) })] }),
                        ],
                    }),
                    PaperFlex({
                        key: "journey",
                        gap: "half",
                        children: [
                            PaperFlex({
                                gap: "onefourth",
                                children: [
                                    PaperText({ size: 2, weight: 700, color: "text-subtle", children: "Journey powers" }),
                                    quiet("Who may use each power in a Journey world."),
                                ],
                            }),
                            PaperSettingList({
                                key: "options",
                                children: Object.entries(server.powers).map(([power, who]) =>
                                    PaperSettingItem({
                                        key: power,
                                        title: power,
                                        children: [
                                            PaperSelectMenu({
                                                key: power,
                                                value: who,
                                                disabled: server.online,
                                                onValueChange: (who) => change(server, power, who),
                                                children: [
                                                    PaperSelectMenuItem({ value: "2", children: "Everyone" }),
                                                    PaperSelectMenuItem({ value: "1", children: "Host only" }),
                                                    PaperSelectMenuItem({ value: "0", children: "No one" }),
                                                ],
                                            }),
                                        ],
                                    }),
                                ),
                            }),
                        ],
                    }),
                ],
            }),
        ],
    });
```

```ts
const advanced = (_: Mine, server: Server) =>
    PaperPage({
        key: "advanced",
        children: [
            PaperPageHeader({ icon: "settings", title: "Advanced" }),
            PaperQuote({ variant: "warning", icon: "info", title: "When changes apply", children: ["Changes apply the next time the server starts."] }),
            PaperSettingList({
                key: "options",
                children: [
                    PaperSettingItem({
                        key: "ramGB",
                        title: "Memory Allocation",
                        description: "Memory the server keeps for itself while it runs, from 0.5 GB to 16 GB in steps of 0.1 GB.",
                        children: [PaperRange({ key: "ramGB", value: server.settings.memory, min: 0.5, max: 16, step: 0.1, formatValue: "{value} GB", marks: [0.5, 4, 8, 12, 16], onChange: (memory) => change(server, "memory", memory) })],
                    }),
                    PaperSettingItem({
                        key: "view-distance",
                        title: "Render Distance",
                        description: "Chunks sent to each player around them. Lower is lighter on the server.",
                        children: [PaperRange({ key: "view-distance", value: server.settings.distance, min: 2, max: 32, step: 1, formatValue: "{value} chunks", onChange: (distance) => change(server, "distance", distance) })],
                    }),
                ],
            }),
        ],
    });
```

When there are only a few advanced ones, a `PaperCollapsible` under the options is enough.

### Plugins

A place to look around, so every plugin has its picture.

```ts
const plugins = (_: Mine, __: Server) =>
    PaperPage({
        key: "plugins",
        children: [
            PaperPageHeader({
                icon: "extension",
                title: "Plugins",
                children: [PaperButton({ key: "update", effect: true, onClick: updateAll, children: [icon("sync"), "Update plugins"] })],
            }),
            PaperCard({
                key: "search",
                padding: "full",
                gap: "half",
                children: [
                    PaperInput({ key: "search", placeholder: "Plugin", icon: "search", fullWidth: true, onInput: find }),
                    PaperFlex({ direction: "row", align: "center", wrap: true, children: [quiet("Projects provided by\u00a0"), PaperLink({ href: "https://modrinth.com", size: 2, children: "Modrinth" }), quiet(".")] }),
                ],
            }),
            PaperGrid({
                key: "offers",
                min: "card-min",
                even: true,
                children: offers.map((plugin) =>
                    PaperMediaCard({
                        key: plugin.id,
                        icon: [PaperAvatar({ src: plugin.picture, size: "large", shape: "square", fallbackIcon: "extension" })],
                        title: plugin.name,
                        subtitle: plugin.about,
                        footerLeft: [quiet(`${plugin.downloads} downloads`)],
                        onClick: () => add(plugin.id),
                    }),
                ),
            }),
        ],
    });
```

### Backups

```ts
const backups = (window: Mine, server: Server) =>
    PaperPage({
        key: "backups",
        children: [
            PaperPageHeader({ icon: "backup", title: "Backups", children: [PaperButton({ key: "back up", onClick: () => backUp(server), children: [icon("backup"), "Back Up Now"] })] }),
            PaperSettingList({
                key: "settings",
                children: [
                    PaperSettingItem({ key: "where", title: "Kept in", description: "Choose where this server's backups go.", children: [PaperButton({ key: "where", size: "small", onClick: () => { window.asks = "where"; }, children: ["Choose"] })] }),
                    PaperSettingItem({
                        key: "routine",
                        title: "Routine Backups",
                        description: "Backs up the server on a schedule, even with Paperboard closed. A running server keeps going; saving pauses during the copy.",
                        children: [PaperToggle({ key: "routine", title: "Routine Backups", onChange: (on) => change(server, "routine", on) })],
                    }),
                ],
            }),
            PaperFlex({
                key: "saved",
                gap: "half",
                children: [
                    PaperSectionHeader({ icon: "history", title: "Saved Backups" }),
                    PaperFlex({ paddingX: "full", children: [quiet("Choose where backups go, then back up the server.")] }),
                ],
            }),
        ],
    });
```

### Chat

A conversation is the whole page, with the newest in view.

```ts
const chat = (window: Mine, server: Server) => {
    const speak = () => { say(server, window.draft); window.draft = ""; };
    return PaperPage({
        key: "chat",
        fill: "always",
        children: [
            PaperPageHeader({ icon: "chat", title: "Chat" }),
            PaperCard({
                key: "chat",
                flex: true,
                padding: "none",
                children: [
                    PaperFlex({
                        key: `chat ${server.id}`,
                        gap: "onefourth",
                        padding: "full",
                        grow: true,
                        scrollable: true,
                        atEnd: 1,
                        children: server.chat.length
                            ? server.chat.map((line) => PaperFlex({ key: line.id, children: [PaperText({ breakWord: true, children: line.text })] }))
                            : [PaperEmptyState({ icon: "chat", title: "No in-game messages yet." })],
                    }),
                ],
            }),
            row("half", [
                PaperFlex({ grow: true, children: [PaperInput({ key: "say", placeholder: "Message", fullWidth: true, clears: true, onInput: (text) => { window.draft = text; }, onSubmit: speak })] }),
                PaperButton({ key: "send", disabled: !window.draft, onClick: speak, children: [icon("send"), "Say"] }),
            ]),
        ],
    });
};
```

### Players

You look at one after another here, so the list stays while you do.

```ts
const filters: [string, (player: Player) => boolean][] = [["All", () => true], ["Online", (own) => own.online], ["Whitelisted", (own) => own.allowed], ["OP", (own) => own.operator]];
const players = (window: Mine, server: Server) => {
    const open = server.players.find((own) => own.id === window.player);
    const fits = filters.find(([name]) => name === window.filter)![1];
    const found = server.players.filter((own) => fits(own) && own.name.toLowerCase().includes(window.search.toLowerCase()));
    const rows = (title: string, all: Player[]) => all.length > 0 && [
        PaperListLabel({ children: `${title} (${all.length})` }),
        all.map((own) =>
            PaperListItem({
                value: own.id,
                front: [PaperAvatar({ src: own.head, shape: "sharp", fallbackIcon: "person" })],
                description: own.online ? `Playing · ${own.played}` : `Played ${own.played}`,
                truncate: true,
                actions: [row("onefourth", [own.operator && PaperBadge({ children: "OP" }), PaperSwatch({ color: own.online ? "success" : "border-emphasis", size: "small" })])],
                children: own.name,
            }),
        ),
    ];
    return PaperPage({
        key: "players",
        width: "full",
        fill: "always",
        children: [
            PaperPageHeader({ icon: "group", title: "Players" }),
            PaperSplit({
                key: "beside",
                detailActive: !!open,
                detailTitle: open?.name,
                onDetailClose: () => { window.player = ""; },
                side: [
                    PaperFlex({
                        gap: "half",
                        grow: true,
                        children: [
                            PaperInput({ key: "search", placeholder: "Player", icon: "search", fullWidth: true, onInput: (text) => { window.search = text; } }),
                            PaperFlex({
                                direction: "row",
                                align: "center",
                                gap: "half",
                                wrap: true,
                                children: filters.map(([name, fits]) => PaperChip({ selected: window.filter === name, count: server.players.filter(fits).length, onClick: () => { window.filter = name; }, children: name })),
                            }),
                            found.length
                                ? PaperCard({
                                      key: "all",
                                      flex: true,
                                      padding: "none",
                                      children: [
                                          PaperList({
                                              key: "all",
                                              value: window.player,
                                              borderless: true,
                                              fullWidth: true,
                                              clear: true,
                                              scrollable: true,
                                              flex: true,
                                              onValueChange: (player) => { window.player = player; },
                                              children: [rows("Online", found.filter((own) => own.online)), rows("Offline", found.filter((own) => !own.online))],
                                          }),
                                      ],
                                  })
                                : PaperCard({ key: "none", padding: "none", children: [PaperFlex({ align: "center", padding: "full", children: [PaperText({ children: "No players yet. Players who join show up here." })] })] }),
                        ],
                    }),
                ],
                children: [
                    open
                        ? player(server, open)
                        : PaperFlex({ key: "nobody", justify: "center", padding: "full", grow: true, children: [PaperEmptyState({ icon: "group", title: "Select a player", description: "Pick someone from the roster to see their status, stats, and controls." })] }),
                ],
            }),
        ],
    });
};

const heading = (text: string, color: "text-subtle" | "danger-ink" = "text-subtle") => PaperText({ size: 2, weight: 700, color, children: text });
const player = (server: Server, own: Player) =>
    PaperFlex({
        key: `player ${own.id}`,
        gap: "full",
        padding: "full",
        grow: true,
        scrollable: true,
        children: [
            row("full", [
                PaperAvatar({ src: own.head, size: "xlarge", shape: "sharp", fallbackIcon: "person" }),
                PaperFlex({
                    gap: "onefourth",
                    share: 1,
                    children: [
                        PaperText({ size: 5, weight: 700, children: own.name }),
                        row("onefourth", [PaperBadge({ variant: own.online ? "success" : "monochrome", children: own.online ? "online" : "offline" }), own.operator && PaperBadge({ children: "OP" })]),
                    ],
                }),
            ]),
            PaperSeparator({}),
            PaperFlex({
                direction: "row",
                align: "center",
                gap: "half",
                wrap: true,
                children: [
                    PaperButton({ disabled: !own.online, onClick: () => kick(server, own), children: [icon("logout"), "Kick"] }),
                    PaperButton({ variant: "danger", onClick: () => ban(server, own), children: [icon("block"), "Ban"] }),
                ],
            }),
            PaperSeparator({}),
            heading("Status"),
            PaperGrid({
                min: "field",
                children: [
                    PaperStatTile({ icon: "skull", label: "Deaths", value: `${own.deaths}` }),
                    PaperStatTile({ icon: "schedule", label: "Total playtime", value: own.played }),
                ],
            }),
            PaperSeparator({}),
            heading("Permissions"),
            PaperSettingList({
                key: `rights ${own.id}`,
                children: [PaperSettingItem({ key: "operator", title: "Operator", description: "Full command and administration access.", children: [PaperToggle({ key: "operator", checked: own.operator, onChange: (on) => change(server, own.id, on) })] })],
            }),
            PaperSeparator({}),
            heading("Danger", "danger-ink"),
            PaperCard({
                accent: "danger",
                padding: "full",
                children: [
                    PaperFlex({
                        direction: "row",
                        align: "center",
                        justify: "space-between",
                        gap: "full",
                        children: [
                            PaperFlex({ gap: "onefourth", children: [PaperText({ weight: 600, children: "Delete player data" }), quiet("Inventory, position and progress, moved to trash.")] }),
                            PaperButton({ variant: "danger", onClick: () => forget(server, own), children: [icon("delete"), "Delete"] }),
                        ],
                    }),
                ],
            }),
        ],
    });
```

### Computers, in Settings

Sometimes a plain list is all it takes.

```ts
const computers = (window: Mine, all: { id: string; name: string; online: boolean }[]) =>
    PaperPage({
        key: "computers",
        children: [
            PaperSectionHeader({ title: "Computers", children: [PaperButton({ size: "small", onClick: () => { window.asks = "add"; }, children: [icon("add"), "Add Computer"] })] }),
            PaperList({
                key: "computers",
                standalone: true,
                fullWidth: true,
                children: all.map((computer) =>
                    PaperListItem({
                        value: computer.id,
                        icon: "monitor",
                        status: computer.online ? "success" : undefined,
                        description: computer.online ? "Connected" : "Offline",
                        actions: [PaperButton({ key: `info ${computer.id}`, size: "tiny", icon: true, title: "Info", onClick: () => { window.asks = computer.id; }, children: [icon("info")] })],
                        children: computer.name,
                    }),
                ),
            }),
        ],
    });
```

### Good to know

- A `PaperPageHeader` names a page, and `preset: "title"` does in a setup.
- `wide` suits pages of cards, and the normal width suits the rest. `fill` is for a page whose content scrolls by itself.
- A list inside a card goes to its edges with `borderless`, `fullWidth` and `padding: "none"` on the card. On its own it's `standalone`.
- `effect: true` lifts the button people came for.
- `PaperTabs` has several things open at once, as in Terminal. `PaperGallery` shows pictures.
- Icons are names of [Material Symbols](https://fonts.google.com/icons). A button with only an icon needs a `title`.

## When something fails

An error that a handler throws is shown to the person as a note, so throw one sentence that says what to do: `throw new Error("Give the server a name first")`. A request that a timer makes has nobody waiting for it: keep why it failed in the state, and show a `PaperError` where the data would be.

Never show made-up data, a zero or an old value as if it were current. Say that it isn't there and why.

## What it keeps and reaches

- `data("file")` is a path in the panel's own folder. `stored(name, initial)` keeps JSON there. Both stay when the panel is updated or removed.
- `secrets.set(name, value)` keeps API keys, tokens and passwords. Never put one in `stored`, in the code or in a log. Ask for it on the panel's page with a `PaperInput` of `type: "password"`, and never show it again.
- `keepRunning(true)` starts the panel with Paperboard, for work that goes on while no window is open. `report(key, title, why)` then says what went wrong while nobody looked, and `report(key)` that it's over.
- `picture(bytes)` gives the name to show an image by, for props such as `src` and `picture`. An address on the web can't be shown: fetch it first.
- Use `fetch` with a time limit, and don't ask a service more often than the page needs.
- Run other programs with a list of arguments, never with text put together for a shell. Never run what came from the network.

## Before you say it's done

- The build finishes without errors, and `import_panel` says nothing is wrong.
- You used every button and field with `use_panel`, with good and with bad input. You saw the page empty, full and when it fails.
- You looked at every page as somebody who came to do one thing, and it felt like it was made for that.
- It has an icon of its own.
- Everything the person asked for works. Nothing is a stand-in, a mock or a "coming soon".
- What it changes on the computer is what the person asked for, and it asks before it deletes something.
- Say what you didn't try.
