# Use Paperboard from a script

A script can use every panel on your computers through its blocks: start a game server, read who's online, or act when someone joins. Paperboard keeps it running, and lists it under **Scripts** in Settings. An agent with Paperboard's MCP gets this page when a request needs a script.

## When it takes a script

- **Something once, now:** no script. An agent runs the block itself.
- **Something short that takes a few steps:** the agent runs that by itself. It has no place in the tab.
- **Something later, repeatedly, or whenever something happens:** a script in the tab, such as a bot in a Minecraft server.
- **Something to look at or press:** a [panel of your own](/docs/developers/own-panel/).

## Write it

It can be TypeScript, JavaScript, Python, Shell, PowerShell, Ruby, Lua, PHP, Go or Rust. What runs it has to be on that computer: Bun, Deno or Node.js for the first two.

For TypeScript and JavaScript, Paperboard puts `paperboard.ts` beside the script, so there's nothing to install. This one tells a server's players how many are online, each time that one joins:

```ts
import { connect } from "./paperboard.ts";

const paperboard = await connect();
const games = "dev.paperboard.gameserver";
const server = "Survival";

paperboard.listen(`${games}:player-joined`, { server }, async ({ player }) => {
    const players = (await paperboard.read(`${games}:players`, { server })) as { online: boolean }[];
    await paperboard.run(`${games}:say`, { server, message: `Welcome, ${player}! ${players.filter((one) => one.online).length} online.` });
});
```

IDs, inputs and what an event tells differ by panel. Look up every block before you use it, with `search_blocks` or `papercrane blocks`. Don't guess one.

| Call | What it does |
| --- | --- |
| `run(block, inputs, { computer, progress, signal })` | Runs a command, and gives its answer once it's done |
| `read(block, inputs, { computer, signal })` | Reads a value |
| `field(type, field, value)` | Reads a field that isn't in a value itself, as some of Bot Creator's |
| `listen(block, inputs, heard, { computer, failed })` | Hears each time that an event happens or a value changes. Returns what stops it |
| `choices(block, input, inputs)` | What an input can be now |
| `panels()`, `offer(panel)`, `computers` | What there is |
| `close()` | Ends everything that's asked and listened to |

- A block's ID is `panel:block`. A bot's has the bot before it, as `panel:bot/block`.
- What a block is about, such as a server, is its ID, its name or the whole thing as another block gave it. If two have the same name, use the ID.
- `computer` is the name or ID of another of your computers. Without it, it's this one.
- Inputs of `listen` narrow it down: only events with those values are heard.
- Times and durations are in milliseconds.
- What fails throws a `PaperboardError` whose message is for people. Let the script end with it, unless it can do something about it: Paperboard shows why it ended, and starts it again.
- `listen` goes on by itself after Paperboard was updated or a computer was away. What happened meanwhile isn't told, so read the value again if that matters.
- A secret comes as `{ secret: "…" }`. Never print or save it.

## In other languages

The `papercrane` command does the same, and scripts that Paperboard runs always have it. Each prints JSON:

```sh
papercrane blocks dev.paperboard.gameserver
papercrane read dev.paperboard.self:computers
papercrane run dev.paperboard.terminal:new-tab '{"name":"Logs"}'
papercrane listen dev.paperboard.terminal:tab-opened
```

`listen` prints a line each time. A command that can't be undone needs `--dangerous`. `--computer` names another computer.

## Have Paperboard keep it

An agent adds it with `add_script`, gives it an icon that shows what it does, and says which model and agent it is. A person presses **Add Script** in Settings > Scripts and picks the file.

1. Add it. It's turned off, and the answer says which folder it's in.
2. Install what else it needs in that folder, such as with `bun add mineflayer`. Python uses the `.venv` that's there.
3. Start it with `settings:start-script`. It answers once the script has run for three seconds, or says why it didn't, with the last lines it printed.
4. Make the thing happen that it waits for, and read `settings:log`. If that would disturb someone, such as a message to players, ask first.

After a change to its files, use `settings:restart-script`.

- It runs whenever Paperboard does, in its own folder. What it saves there stays.
- When it ends, it's started again: after five seconds at first, then later each time.
- One that ends within a minute without an error counts as done, and is turned off.
- What it prints is its log, which `settings:log` reads. Say what it does there, and never a secret.

A script can do all that your account can, so read one before you turn it on.

## From an app of your own

What isn't a script in the tab gets the same client from npm, as `@mileniumhq/paperapi/client`. It works in Node, Bun and Deno, on a computer that runs Paperboard.
