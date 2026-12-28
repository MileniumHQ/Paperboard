// Writes PaperUI's components as someone who makes a panel of their own in TypeScript uses them, from
// packages/paper/src/component.rs. Run it after changing those: `bun scripts/dev/panel-types.ts`.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const source = (name: string) => readFileSync(join(root, "packages/paper/src", name), "utf8");
const [components, names] = [source("component.rs"), source("names.rs")];

// Home's own canvas, and what only makes sense with a widget or with files, which `paperboard.ts` has nothing for
const LEFT_OUT = /^Paper(Widget|File|Map$|Terminal$|Console$|Clock$|StyledInput$)/;
/** What a handler is given, where that isn't in its notes in a way that TypeScript could read. */
const GIVEN: Record<string, string> = {
    "PaperToggle.onChange": "boolean",
    "PaperCheckbox.onChange": "boolean",
    "PaperRange.onChange": "number",
    "PaperList.onReorder": "string[]",
    "PaperGallery.onOpen": "number",
    "PaperModal.onNavigate": "number",
    "PaperPageBar.onNavigate": "number",
};
const GIVEN_TEXT = /^PaperInput\.on(Input|Submit|Change)$|\.onValueChange$/;

const camel = (name: string) => name.replace(/^r#/, "").replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
const kebab = (name: string) => name.replace(/(?<=[a-z])(?=[A-Z])/g, "-").toLowerCase();
/** The part of a macro's call, or of a struct, between its braces. */
function between(text: string, start: string): string {
    const at = text.indexOf(start);
    if (at < 0) throw new Error(`component.rs has no ${start}`);
    const end = text.indexOf("\n}", at);
    return text.slice(at + start.length, end);
}
// What they name in code has other names here
const inCode = (text: string) => text.replace(/`[a-z_]+`/g, camel);
const notes = (lines: string[], indent: string) => (lines.length ? `${indent}/** ${inCode(lines.join(" "))} */\n` : "");

const choices = new Map<string, string[]>();
for (const [, body] of components.matchAll(/^choices! \{\n([\s\S]*?)^\}/gm))
    for (const [, name, values] of body!.matchAll(/^ {4}(\w+) \{ (.*?),? \}$/gm)) choices.set(name!, values!.split(", ").map(kebab));
for (const [, name, body] of names.matchAll(/pub enum (\w+) \{([\s\S]*?)\n\}/g)) choices.set(name!, [...body!.matchAll(/rename = "([^"]+)"/g)].map((own) => own[1]!));

interface Prop {
    name: string;
    kind: string;
    about: string[];
}
const used = new Set<string>();

function typeOf(kind: string): string {
    const inner = /^(Option|Vec|Box)<(.+)>$/.exec(kind);
    if (inner) return inner[1] === "Vec" ? (inner[2] === "Node" ? "Children" : `${typeOf(inner[2]!)}[]`) : typeOf(inner[2]!);
    if (/^\[String; 2\]$/.test(kind)) return "[string, string]";
    if (kind.startsWith("BTreeMap<String, String>")) return "Record<string, string>";
    if (kind === "String") return "string";
    if (kind === "bool") return "boolean";
    if (/^[uif]\d+$/.test(kind)) return "number";
    // As `2x1`
    if (kind === "WidgetSize") return "string";
    if (choices.has(kind)) return used.add(kind), kind;
    if (components.includes(`pub struct ${kind} {`) || /^Paper/.test(kind)) return used.add(kind), kind.startsWith("Paper") ? `${kind}Props` : kind;
    throw new Error(`panel-types.ts doesn't know the type ${kind}`);
}

function propsOf(body: string): Prop[] {
    const found: Prop[] = [];
    let about: string[] = [];
    for (const line of body.split("\n").map((own) => own.trim())) {
        const prop = /^(?:pub )?([\w#]+): (.+),$/.exec(line);
        if (line.startsWith("///")) about.push(line.slice(3).trim());
        else if (prop) {
            found.push({ name: camel(prop[1]!), kind: prop[2]!, about });
            about = [];
        }
    }
    return found;
}

function shape(name: string, of: string, props: Prop[]): string {
    const lines = props.map((prop) => {
        const own = `${of}.${prop.name}`;
        const given = GIVEN[own] ?? (GIVEN_TEXT.test(own) ? "string" : "any");
        const type = prop.kind === "Action" ? `(value: ${given}) => unknown` : typeOf(prop.kind);
        return `${notes(prop.about, "    ")}    ${prop.name}?: ${type};\n`;
    });
    return `export interface ${name} {\n${lines.join("")}}\n`;
}

const out: string[] = [];
const made: string[] = [];
let about: string[] = [];
const all = between(components, "\nprops! {\n");
for (const [, note, name, body] of all.matchAll(/^ {4}(?:\/\/\/ ?(.*)|(Paper\w+) \{\n([\s\S]*?)^ {4}\})$/gm)) {
    if (!name) {
        about.push(note!);
        continue;
    }
    if (!LEFT_OUT.test(name)) {
        const props = propsOf(body!);
        const nodes = props.filter((prop) => prop.kind === "Vec<Node>").map((prop) => JSON.stringify(prop.name));
        out.push(notes(about, "") + shape(`${name}Props`, name, props));
        made.push(`export const ${name} = make<${name}Props>("${name}", [${nodes.join(", ")}]);\n`);
    }
    about = [];
}
// Those that props are made of, which may be made of others
const structs: string[] = [];
for (const name of used) if (!choices.has(name) && !name.startsWith("Paper")) structs.push(shape(name, name, propsOf(between(components, `pub struct ${name} {`))));
const enums = [...used].filter((name) => choices.has(name)).map((name) => `export type ${name} = ${choices.get(name)!.map((own) => JSON.stringify(own)).join(" | ")};\n`);

writeFileSync(
    join(root, "apps/daemon/starter/components.ts"),
    `// PaperUI's components. Paperboard draws them: a panel only says which ones, and with what props.
// Any prop can be left out. This file comes with Paperboard: don't change it.

/** What a component gives, for another one's \`children\`. */
export type Node = Record<string, unknown>;
/** Text can stand among components, and what's false, null or undefined is left out. */
export type Children = Child[];
export type Child = Node | string | false | null | undefined | Child[];

function make<Props extends object>(name: string, holds: string[]) {
    const nodes = (all: Children): Node[] =>
        all.flat(Infinity as 1).flatMap((own) => (own === false || own === null || own === undefined ? [] : [typeof own === "string" ? { Text: own } : (own as Node)]));
    return (props: Props = {} as Props): Node => {
        const own = { ...props } as Record<string, unknown>;
        for (const key of holds) if (own[key] !== undefined) own[key] = nodes([own[key]].flat() as Children);
        return { [name]: own };
    };
}

${enums.join("")}
${[...structs, ...out].join("\n")}
${made.join("")}`,
);
