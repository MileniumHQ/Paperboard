import { PaperCode, PaperFlex, PaperText, PaperTextList } from "@mileniumhq/paperui";

export default function StringsDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Strings API</PaperText>
            <PaperText preset="body" as="p">
                A panel keeps the words people see in one file, <PaperCode>lang/en.jsonc</PaperCode>, and shows them by key with <PaperCode>t()</PaperCode>.
                Its copy can then be rewritten in one place, and translated. Paperboard is written in English, Spanish (<PaperCode>es-419</PaperCode>) and French (<PaperCode>fr-CA</PaperCode>), and people pick one in Settings → General.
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
import es from "../lang/es-419.jsonc";
import fr from "../lang/fr-CA.jsonc";

export const t = createStrings({ en, "es-419": es, "fr-CA": fr });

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
                <li>A noun from another string that starts a sentence or a label gets its capital from <PaperCode>capitalize()</PaperCode>, the language's way, never from a second copy of the word.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="languages">Languages</PaperText>
            <PaperText preset="body" as="p">
                The page and the service both start in the language Paperboard shows, and <PaperCode>t</PaperCode> follows it: a key with no translation shows its English.
                A page opens again when the person picks another language; a service keeps running, and what it says from then on is in the new one.
                Write dates and numbers with <PaperCode>Intl</PaperCode> in <PaperCode>currentLanguage()</PaperCode>, so they match the words around them:
            </PaperText>
            <PaperCode block language="ts">
{`import { currentLanguage, LANGUAGES } from "@mileniumhq/paperapi/strings";

new Intl.DateTimeFormat(currentLanguage(), { dateStyle: "medium" }).format(date);
date.toLocaleTimeString(currentLanguage());

LANGUAGES // { en: "English", "es-419": "Español", "fr-CA": "Français" }`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="translating">Translating</PaperText>
            <PaperText preset="body" as="p">
                A translation is the same tree as <PaperCode>lang/en.jsonc</PaperCode> in <PaperCode>lang/es-419.jsonc</PaperCode> and <PaperCode>lang/fr-CA.jsonc</PaperCode>, with the same gaps in each string.
                A new panel starts with all three. Plural groups take the language's own forms (<PaperCode>one</PaperCode>, <PaperCode>many</PaperCode> and <PaperCode>other</PaperCode> in both).
            </PaperText>
            <PaperText preset="body" as="p">
                In Paperboard's own repo, whoever changes English updates both translations in the same commit, with the words in <PaperCode>lang/GLOSSARY.md</PaperCode>, and runs <PaperCode>bun run strings:stamp</PaperCode>.
                It writes <PaperCode>lang/stamps.jsonc</PaperCode>, what each string was when it was translated, and the gate fails on a string that's missing from a translation or whose English changed since.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="what-goes-in">What goes in</PaperText>
            <PaperText preset="body" as="p">
                Everything a person sees: the page, widgets, toasts and errors they read, and the names, text and descriptions of the panel's blocks.
                Logs, console output and errors only a developer meets stay in the code.
            </PaperText>
        </PaperFlex>
    );
}
