# Use Paperboard from a script

A script or an app of your own can use every panel on your computers through its blocks: start a game server, read who's online, or act when someone joins. An agent with Paperboard's MCP gets this page when a request needs a script.

## When it takes a script

- **Something once, now:** no script. An agent runs the block itself.
- **Something later, repeatedly, or whenever something happens:** a script.
- **Something to look at or press:** a [panel of your own](/docs/developers/own-panel/).

## Write it

Paperboard runs on the same computer. The client works in Node, Bun and Deno:

```sh
npm install @mileniumhq/paperapi
```

This one tells a server's players how many are online, each time that one joins:

```ts
import { connect } from "@mileniumhq/paperapi/client";

const paperboard = await connect();
const server = "dev.paperboard.gameserver:survival";

paperboard.listen(`${server}/event.player-joined`, {}, async () => {
    const online = await paperboard.read(`${server}/value.player-count`);
    await paperboard.run(`${server}/command.say`, { message: `Welcome! ${online} online.` });
});
```

IDs, inputs and what an event tells differ by panel. Look up every block before you use it, with `search_blocks` or `paperapi blocks`. Don't guess one.

| Call | What it does |
| --- | --- |
| `run(block, inputs, { computer, progress, signal })` | Runs a command, and gives its answer once it's done |
| `read(block, inputs, { computer, signal })` | Reads a value |
| `field(type, field, value)` | Reads a field that isn't in a value itself |
| `listen(block, inputs, heard, { computer, failed })` | Hears each time that an event happens or a value changes. Returns what stops it |
| `choices(block, input, inputs)` | What an input can be now |
| `panels()`, `offer(panel)`, `computers` | What there is |
| `close()` | Ends everything that's asked and listened to |

- A block's ID is `panel:kind.id`, or `panel:project/kind.id` for one of a project, such as one server.
- `computer` is the name or ID of another of your computers. Without it, it's this one.
- Inputs of `listen` narrow it down: only events with those values are heard.
- Times and durations are in milliseconds.
- What fails throws a `PaperboardError` whose message is for people. Let the script end with it, unless it can do something about it.
- `listen` goes on by itself after Paperboard was updated or a computer was away. What happened meanwhile isn't told, so read the value again if that matters.
- The script ends by itself once nothing is asked or listened to.
- A secret comes as `{ secret: "…" }`. Never print or save it.

## Without JavaScript

The same from a shell, or from any language that can run a command. Each prints JSON:

```sh
npx -p @mileniumhq/paperapi paperapi blocks dev.paperboard.gameserver
npx -p @mileniumhq/paperapi paperapi read dev.paperboard.self:value.computers
npx -p @mileniumhq/paperapi paperapi run dev.paperboard.terminal:command.new-tab '{"name":"Logs"}'
npx -p @mileniumhq/paperapi paperapi listen dev.paperboard.terminal:event.tab-opened
```

A command that can't be undone needs `--dangerous`. `--computer` names another computer.

## Try it, then say how it runs

1. Run the script and make the thing happen that it waits for. If that would disturb someone, such as a message to players, ask first.
2. Paperboard doesn't start scripts. Tell the person where the script is, how to start it, and that it stops with the terminal or the computer. Have the system start it only if they want that.

A script can do all that your account can, so read one before you run it.
