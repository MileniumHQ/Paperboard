# Make your own panel

A panel of your own is a folder with a program and a manifest that Paperboard adds from your computer. Nobody has to publish or review it. A coding agent can make one with Paperboard's MCP, and this page is what that agent reads.

## How a panel works

A panel is one program. Paperboard starts it when someone opens it and connects to it. The program sends its page as a tree of PaperUI components, and Paperboard draws that in the app and in browsers. A press comes back to the program, which changes its state and sends the page again. There is no HTML, no CSS and no web server.

A panel has the same access as the account that runs Paperboard: files, network and other programs. Paperboard doesn't sandbox it. Add only panels whose code you trust.

## The loop

1. Call `start_panel` with a new folder, an ID and a name. It writes a small panel that works.
2. Write the panel in `panel.ts`. Read `components.ts` for every component and its props. Leave `components.ts` and `paperboard.ts` as they are.
3. Check and build it. The program goes in a folder of its own with the manifest:

```sh
bunx --package typescript@5.9.3 --package @types/bun tsc
bun build --compile --minify panel.ts --outfile build/panel
cp manifest.json icon.png build/
```

4. Call `import_panel` with the full path of `build`. It adds the panel, or replaces the one you added before, opens its page once and tells you what the page shows. Fix what it says is wrong.
5. Repeat until the panel does its whole job.

The build needs [Bun](https://bun.sh). What it makes runs without Bun, on this kind of computer only.

Without an agent, pack `build` as a .zip and choose **Upload Panel** in the Panel Library.

## The manifest

```json
{
    "id": "com.example.notes",
    "name": "Notes",
    "description": "Short notes, one press away",
    "publisher": "Ada Lovelace",
    "version": "0.1.0",
    "icon": "icon.png",
    "program": "panel"
}
```

- `id` is the panel's identity and where its data is filed. Use small letters and a domain, or `local.` and a name. IDs that begin with `dev.paperboard.` are refused.
- `program` is the file to run, in the same folder. On Windows it is `panel.exe`.
- `icon` is a square PNG of 512 pixels. Leave the line out when there is none.
- `publisher` is who made it. Leave it empty when you don't know. Never put someone else's name there.

## State and windows

State that is the same for everyone goes in the program: variables, and `stored` for what has to be there after a restart. State of one window, such as the chosen page or an open dialog, goes in `window`.

```ts
import { PaperButton, PaperFlex, PaperModal, PaperPage, PaperPageHeader } from "./components";
import { run, stored } from "./paperboard";

const servers = stored<string[]>("servers", []);

run({
    window: () => ({ asks: "" }),
    view: (window) =>
        PaperFlex({
            children: [
                PaperPage({
                    children: [
                        PaperPageHeader({ icon: "dns", title: "Servers" }),
                        ...servers.value.map((name) => PaperButton({ key: name, onClick: () => { window.asks = name; }, children: [`Remove ${name}`] })),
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

## What the page is made of

Start with `PaperPage`, then a `PaperPageHeader` with an icon, the title and one line on how things are now. The first thing under it is what people open the panel for.

| For | Use |
| --- | --- |
| Rows of things | `PaperList` with `standalone`, holding `PaperListItem`s. What's done to a row goes in its `actions`. |
| A few numbers at a glance | `PaperStatTile`s in a `PaperGrid` with `min: "card-min"` and `fit` |
| Things with pictures, or large ones to choose from | `PaperMediaCard`s in a `PaperGrid` |
| Settings | `PaperSettingList` with `PaperSettingItem`s, each holding a `PaperToggle`, `PaperInput` or `PaperSelectMenu` |
| A few choices | `PaperSelector`. For many, `PaperSelectMenu`. |
| Several pages | `PaperPanel`, with a `PaperList` of `variant: "menu"` as its `menu` |
| Something new, or a question before a delete | `PaperModal`, with its buttons in `footer` |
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

- `tsc` and the build finish without errors, and `import_panel` says nothing is wrong.
- The page has been looked at empty, full, while it loads and when it fails.
- Everything the person asked for works. Nothing is a stand-in, a mock or a "coming soon".
- What it changes on the computer is what the person asked for, and it asks before it deletes something.
- Say what you didn't try.
