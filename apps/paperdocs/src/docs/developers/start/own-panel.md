# Make your own panel

A panel of your own is a folder with a program and a manifest that Paperboard adds from your computer. Nobody has to publish or review it. A coding agent can make one with Paperboard's MCP, and this page is what that agent reads.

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

The build needs [Bun](https://bun.sh). What it makes runs without Bun, on this kind of computer only.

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

People find a panel by its icon, so draw one in `icon.svg`. The build makes a picture of it. Every panel's is the same tile of two layers with a white shape on it. Keep the tile, pick a color that fits the panel with a darker one behind it, and draw one large shape that says what the panel is about. No text, no small details.

## State and windows

State that is the same for everyone goes in the program: variables, and `stored` for what has to be there after a restart. State of one window, such as the chosen page or an open dialog, goes in `window`.

```ts
import { PaperButton, PaperFlex, PaperIcon, PaperList, PaperListItem, PaperModal, PaperPage } from "./components";
import { run, stored } from "./paperboard";

const servers = stored<string[]>("servers", []);

run({
    window: () => ({ asks: "" }),
    view: (window) =>
        PaperFlex({
            children: [
                PaperPage({
                    children: [
                        PaperList({
                            key: "servers",
                            standalone: true,
                            children: servers.value.map((name) =>
                                PaperListItem({
                                    value: name,
                                    icon: "dns",
                                    children: name,
                                    actions: [
                                        PaperButton({ icon: true, variant: "text", title: "Remove", onClick: () => { window.asks = name; }, children: [PaperIcon({ symbol: "delete" })] }),
                                    ],
                                }),
                            ),
                        }),
                    ],
                }),
                window.asks && PaperModal({
                    key: "remove",
                    title: `Remove ${window.asks}?`,
                    size: "small",
                    onClose: () => { window.asks = ""; },
                    children: ["Its settings are deleted. You can't undo this."],
                    footer: [
                        PaperButton({ variant: "text", onClick: () => { window.asks = ""; }, children: ["Cancel"] }),
                        PaperButton({
                            variant: "danger",
                            onClick: () => {
                                servers.value = servers.value.filter((name) => name !== window.asks);
                                servers.save();
                                window.asks = "";
                            },
                            children: ["Remove"],
                        }),
                    ],
                }),
            ],
        }),
});
```

- `view` runs again after every handler. Call `redraw()` when something else changed the state, such as a timer or an answer from the network.
- Give everything in a list that changes a `key` or `value` that stays the same, such as an ID. Never use its place in the list.
- A `PaperInput` keeps what is typed by itself. `onSubmit` gets the text at Enter, `onChange` when the field is left, and `onInput` at every letter.
- `view` only reads state. Start timers and requests outside of it.

## Decide what the page is for

Before you write it, say in one sentence what the person opens the panel to find out or to do. That comes first on the page, and largest. Everything else has to earn its place next to it, or goes.

- Show the answer, not the parts of it. A panel about a printer says that the paper ran out before anything else, and leaves its model number for the page behind.
- The bar over the panel already has its name. Don't say it again at the top of the page. `PaperPageHeader` is for a page about one thing among several, such as one server, with how it is now and its buttons.
- Don't count what's in view. Three rows don't need a tile that says 3.
- Say each thing once. If a dot says that something works, the row doesn't also need an icon, a badge and a word for it.
- Leave out what has nothing to say yet. Seven days with a zero each are noise: show the week once there is something in it.
- What needs the person comes first in a list, then what they use most.
- Keep a row to its name, one line, and one figure at its end. Its history, settings and rare actions belong on a page of its own that opens with a press.
- Pick what fits the job. Not every panel is a list under a row of tiles: one large figure, a grid of pictures, two columns or a single button can be the whole page.

## What the page is made of

Everything is in a `PaperPage`, which scrolls and has the right width.

| For | Use |
| --- | --- |
| Rows of things | `PaperList` with `standalone`, holding `PaperListItem`s. A row's name is its `children`, how it is now is its `description` with a dot by `status`, and its figure and buttons are in `actions`. |
| A row that opens | `onClick` on the item, a `chevron_right` icon at the end of its `actions`, and `PaperPlaces` around the page, so that the bar shows the way back. Give each page a `key` of its own, and Paperboard moves from one to the other |
| Numbers people came for, that aren't on the page already | `PaperStatTile`s in a `PaperGrid` with `min: "card-min"` and `fit`. A `meter` shows how full something is. |
| Things with pictures, or large ones to choose from | `PaperMediaCard`s in a `PaperGrid` |
| Settings | `PaperSettingList` with `PaperSettingItem`s, each holding a `PaperToggle`, `PaperInput` or `PaperSelectMenu` |
| A few choices | `PaperSelector`. For many, `PaperSelectMenu`. |
| Several pages | `PaperPanel`, with a `PaperList` of `variant: "menu"` as its `menu` |
| Something new, or a question before a delete | `PaperModal`, with its buttons in `footer` |
| One large figure or answer | `PaperText` with `size: 12` and `weight: 800` |
| Side by side | `PaperFlex` with `direction: "row"`, a `gap` and `wrap` |
| Nothing there yet | `PaperEmptyState`, saying what to do first |
| Something is loading | `PaperLoader` with a `label` |
| Something is wrong | `PaperError`, with an `action` that tries again |

- Icons are names of [Material Symbols](https://fonts.google.com/icons), such as `play_arrow`.
- One button on a page is `primary`: the one people came for. The others are `outline` or `text`, and `danger` is for what deletes.
- A button that is only an icon needs a `title`.
- Color says something: `success` works, `warning` needs a look, `danger` is broken. Don't color things to decorate them.
- Words are short and plain, in sentence case. Buttons are verbs. Don't explain how the panel works inside, and don't fill space with text.
- The page is also used on a phone. Let rows wrap, and don't put wide things side by side.

## When something fails

An error that a handler throws is shown to the person as a note, so throw one sentence that says what to do: `throw new Error("Type a city first")`. A request that a timer makes has nobody waiting for it: keep why it failed in the state, and show a `PaperError` where the data would be.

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
- You read the page once more as someone who sees it for the first time, and took out what nobody needs.
- It has an icon of its own.
- Everything the person asked for works. Nothing is a stand-in, a mock or a "coming soon".
- What it changes on the computer is what the person asked for, and it asks before it deletes something.
- Say what you didn't try.
