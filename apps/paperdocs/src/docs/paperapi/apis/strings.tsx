import { PaperCode, PaperFlex, PaperText, PaperTextList } from "@mileniumhq/paperui";

export default function StringsDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Strings API</PaperText>
            <PaperText preset="body" as="p">
                A panel keeps the words people see in one file, <PaperCode>lang/en.jsonc</PaperCode>, and shows them by key with <PaperCode>t()</PaperCode>.
                Its copy can then be rewritten in one place, and translated.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="setup">Setup</PaperText>
            <PaperText preset="body" as="p">
                Put <PaperCode>lang/en.jsonc</PaperCode> beside the panel's <PaperCode>package.json</PaperCode>. It's JSON that may hold comments, grouped however reads best:
            </PaperText>
            <PaperCode block language="json">
{`{
    "common": {
        "save": "Save"
    },
    "worlds": {
        "empty": "No worlds yet",
        // {name} is the world's name
        "deleted": "Deleted {name}",
        "count": { "one": "{count} world", "other": "{count} worlds" }
    }
}`}
            </PaperCode>
            <PaperText preset="body" as="p">
                Make <PaperCode>t</PaperCode> once, in <PaperCode>src/lang.ts</PaperCode>, and let the page's Vite build read <PaperCode>.jsonc</PaperCode> files. The service needs nothing more: Bun reads them on its own.
            </PaperText>
            <PaperCode block language="ts">
{`// src/lang.ts
/// <reference types="@mileniumhq/paperapi/jsonc" />
import { createStrings } from "@mileniumhq/paperapi/strings";
import en from "../lang/en.jsonc";

export const t = createStrings(en);

// vite.config.ts
import { paperStrings } from "@mileniumhq/paperapi/vite";
export default defineConfig({ plugins: [solidPlugin(), paperStrings()] });`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="showing">Showing words</PaperText>
            <PaperCode block language="tsx">
{`t("common.save")                       // "Save"
t("worlds.deleted", { name: "Spawn" }) // "Deleted Spawn"
t("worlds.count", { count: 3 })        // "3 worlds"

// a sentence that holds a link: each {gap} takes JSX
<p>{t.parts("help.read", { guide: <a href={url}>{t("help.guide")}</a> })}</p>`}
            </PaperCode>
            <PaperTextList>
                <li>Write each key out whole at the call. A built key can't be checked.</li>
                <li>Keep a sentence in one string with gaps, never glued from pieces: other languages put words in another order.</li>
                <li>Give a count to a group of <PaperCode>one</PaperCode> and <PaperCode>other</PaperCode> forms, and <PaperCode>t</PaperCode> picks the right one. Numbers are written the language's way, such as 1,200; pass a port or an id as a string.</li>
                <li>Call <PaperCode>t</PaperCode> where the words are shown, not in a constant made once when the module loads.</li>
                <li>A missing key or a missing gap value throws.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="what-goes-in">What goes in</PaperText>
            <PaperText preset="body" as="p">
                Everything a person sees: the page, widgets, toasts and errors they read, and the names, text and descriptions of the panel's blocks.
                Logs, console output and errors only a developer meets stay in the code.
            </PaperText>
        </PaperFlex>
    );
}
