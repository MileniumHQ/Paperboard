// A program that isn't a panel, for client.rs. It says what it finds, and imports each panel whose path it's told.
import { createInterface } from "node:readline";
import { connect } from "../../../packages/paperapi/src/client";

const SELF = "dev.paperboard.self:";
const say = (what: string, value: unknown) => console.log(`${what} ${value}`);
const why = (error: Error) => error.message;

const paperboard = await connect();
paperboard.listen(`${SELF}event.panel-added`, {}, (told) => say("added", told.panel));
paperboard.listen(`${SELF}event.nothing`, {}, () => {}, { failed: (error) => say("failed", error.message) });
say("version", await paperboard.read(`${SELF}value.paperboard-version`));
say("refused", await paperboard.run(`${SELF}command.import-panel`).catch(why));
say("missing", await paperboard.read("com.example.none:value.any").catch(why));
say("elsewhere", await paperboard.read(`${SELF}value.paperboard-version`, {}, { computer: "Nowhere" }).catch(why));
say("blocks", (await paperboard.offer("dev.paperboard.self")).blocks.some((own) => own.id === "import-panel" && own.dangerous));
for await (const path of createInterface(process.stdin)) say("gave", await paperboard.run(`${SELF}command.import-panel`, { path }).catch(why));
// It ends by itself once nothing is listened to, without closing anything
paperboard.close();
const last = await connect();
say("again", await last.read(`${SELF}value.paperboard-version`));
