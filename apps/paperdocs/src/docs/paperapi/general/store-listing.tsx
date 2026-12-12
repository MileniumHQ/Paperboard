import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperTable,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function StoreListingDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Store listing</PaperText>
            <PaperText preset="body" as="p">
                The manifest's store block fills the panel's page in the Panel Library: screenshots, a long description, and up to three information sections.
                Paperboard reads it only when the panel is published, and the files it names stay out of the install archive.
                Every field is optional, and a panel without the block gets a page with its name, description, publisher and install button.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Usage</PaperText>
            <PaperText preset="body" as="p">
                Keep the listing's files in a <PaperCode>store/</PaperCode> folder at the panel root and name them in <PaperCode>manifest.json</PaperCode>.
            </PaperText>
            <PaperCode block language="json">
{`{
    "id": "dev.example.weather",
    "name": "Weather",
    "version": "1.0.0",
    "store": {
        "about": "./store/about.md",
        "screenshots": [
            { "light": "./store/1-light.png", "dark": "./store/1-dark.png", "alt": "Forecast for three cities" }
        ],
        "services": [{ "name": "Open-Meteo", "detail": "Fetching forecasts" }],
        "credits": [{ "name": "Material Symbols", "detail": "Weather icons" }],
        "requirements": [{ "name": "Network", "detail": "Internet access" }],
        "languages": {
            "fr-CA": {
                "about": "./store/fr-CA/about.md",
                "screenshots": [
                    { "light": "./store/fr-CA/1-light.png", "dark": "./store/fr-CA/1-dark.png", "alt": "Les prévisions de trois villes" }
                ],
                "services": [{ "name": "Open-Meteo", "detail": "Obtenir les prévisions" }]
            }
        }
    }
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="fields">Fields</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Field</th>
                        <th>Type</th>
                        <th>Default</th>
                        <th>What it shows</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td><PaperCode>about</PaperCode></td>
                        <td><PaperCode>string</PaperCode>: a path to a <PaperCode>.md</PaperCode> file</td>
                        <td>No default (no long description)</td>
                        <td>The long description, rendered with <PaperLink href="/docs/paperui/papermarkdown/">PaperMarkdown</PaperLink> under the screenshots. At most 32 KB.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>screenshots</PaperCode></td>
                        <td><PaperCode>StoreScreenshot[]</PaperCode></td>
                        <td><PaperCode>[]</PaperCode></td>
                        <td>Up to 8 images in a gallery at the top of the page.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>services</PaperCode></td>
                        <td><PaperCode>StoreRow[]</PaperCode></td>
                        <td><PaperCode>[]</PaperCode></td>
                        <td>The "Services used" section: websites and services the panel contacts, each with what the panel uses it for.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>credits</PaperCode></td>
                        <td><PaperCode>StoreRow[]</PaperCode></td>
                        <td><PaperCode>[]</PaperCode></td>
                        <td>The "Special thanks" section: projects and people the panel builds on.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>requirements</PaperCode></td>
                        <td><PaperCode>StoreRow[]</PaperCode></td>
                        <td><PaperCode>[]</PaperCode></td>
                        <td>The "Recommended system" section: storage, memory, processor, graphics.</td>
                    </tr>
                    <tr>
                        <td><PaperCode>languages</PaperCode></td>
                        <td><PaperCode>Record&lt;"es-419" | "fr-CA", StoreTranslation&gt;</PaperCode></td>
                        <td><PaperCode>{"{}"}</PaperCode></td>
                        <td>The listing in another language, shown when Paperboard is set to it. See <PaperLink href="#translations">Translations</PaperLink>.</td>
                    </tr>
                </tbody>
            </PaperTable>
            <PaperCode block language="tsx">
{`interface StoreScreenshot {
    /** shown in light mode, and in dark mode when there is no dark */
    light: string;
    dark?: string;
    /** 1 to 120 characters; without it, "<panel name> screenshot <n>" */
    alt?: string;
}

/** every field optional; one left out shows English's */
interface StoreTranslation {
    about?: string;
    /** as many as English has, in the same order */
    screenshots?: StoreScreenshot[];
    /** each as many rows as English's, in the same order */
    services?: StoreRow[];
    credits?: StoreRow[];
    requirements?: StoreRow[];
}

interface StoreRow {
    /** 1 to 48 characters */
    name: string;
    /** 1 to 160 characters */
    detail: string;
}`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>Every path is relative to the panel root and inside <PaperCode>store/</PaperCode>: <PaperCode>./store/1-light.png</PaperCode> or <PaperCode>store/shots/1.png</PaperCode>. Path parts use letters, digits, <PaperCode>.</PaperCode>, <PaperCode>_</PaperCode> and <PaperCode>-</PaperCode>, and <PaperCode>..</PaperCode> is refused.</li>
                <li>Screenshots are <PaperCode>.png</PaperCode>, <PaperCode>.webp</PaperCode>, <PaperCode>.jpg</PaperCode> or <PaperCode>.jpeg</PaperCode> files of at most 2 MB each. The gallery crops each one to 4:3 from the top, so make them 4:3.</li>
                <li>The sections run in the order Recommended system, Services used, Special thanks, each a full-width list with the name on the left and the detail on the right. A section with no rows is not shown.</li>
                <li>Names and details are trimmed. An empty one after trimming is an error.</li>
                <li>The publish step validates the block, uploads the images to the registry and inlines the about text. A listing that names a missing file or breaks a limit refuses the whole publish, with the reason, such as <PaperCode>store.screenshots has more than 8 entries</PaperCode> or <PaperCode>store.services[0] needs a name (max 48) and a detail (max 160)</PaperCode>.</li>
                <li><PaperCode>paperapi pack</PaperCode> never puts <PaperCode>store/</PaperCode> in the install archive, so screenshots take no space on the computers that install the panel.</li>
                <li>The Paperboard server daemon ignores the block. A listing grants the panel nothing.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="translations">Translations</PaperText>
            <PaperText preset="body" as="p">
                Paperboard is written in English, Spanish (<PaperCode>es-419</PaperCode>) and French (<PaperCode>fr-CA</PaperCode>), and a listing can be too. Keep each language's files in <PaperCode>store/&lt;language&gt;/</PaperCode> with the same names as English's.
            </PaperText>
            <PaperTextList>
                <li>The Panel Library shows the language Paperboard is set to, and English for any field a translation leaves out.</li>
                <li>A translation says the same things as English: as many screenshots, in the same order, and as many rows in each section. Product and project names stay as they are; words like "Storage" in Recommended system are translated.</li>
                <li>A translated <PaperCode>about</PaperCode> needs an English one.</li>
                <li>The panel's name and description are translated in the manifest&apos;s own <PaperCode>languages</PaperCode>, not here. See <PaperLink href="/docs/paperapi/manifest/#languages">manifest.json</PaperLink>.</li>
                <li>Each language's screenshots are uploaded with English's when the panel is published.</li>
                <li>First-party panels translate every field into every language, and the strings gate checks that each translation is there and up to date with the English it was made from.</li>
                <li><PaperCode>bun run shot &lt;panel&gt; --store --locale es-419,fr-CA</PaperCode> retakes a panel's translated screenshots.</li>
            </PaperTextList>

            <PaperText preset="subheader" as="h2" id="errors">Errors</PaperText>
            <PaperTable>
                <thead>
                    <tr>
                        <th>Error</th>
                        <th>Cause</th>
                    </tr>
                </thead>
                <tbody>
                    <tr><td><PaperCode>store must be an object</PaperCode></td><td>The block is an array or a value.</td></tr>
                    <tr><td><PaperCode>store.&lt;field&gt; must be a relative path inside store/</PaperCode></td><td>A path is absolute, outside <PaperCode>store/</PaperCode>, or contains <PaperCode>..</PaperCode>.</td></tr>
                    <tr><td><PaperCode>store.&lt;field&gt; must be a .png, .webp or .jpg image</PaperCode></td><td>A screenshot has another extension.</td></tr>
                    <tr><td><PaperCode>store.about must be a .md file</PaperCode></td><td><PaperCode>about</PaperCode> names another kind of file.</td></tr>
                    <tr><td><PaperCode>store.screenshots[&lt;n&gt;].alt must be 1-120 characters</PaperCode></td><td>An empty or long <PaperCode>alt</PaperCode>.</td></tr>
                    <tr><td><PaperCode>store.languages.&lt;language&gt;: a listing is translated into es-419 or fr-CA</PaperCode></td><td>A language Paperboard isn't written in, or <PaperCode>en</PaperCode>.</td></tr>
                    <tr><td><PaperCode>store.languages.&lt;language&gt;.screenshots has &lt;n&gt; entries; store.screenshots has &lt;m&gt;</PaperCode></td><td>A translation has more or fewer screenshots than English. Sections give the same error with rows.</td></tr>
                    <tr><td><PaperCode>store.languages.&lt;language&gt;.about translates an about the listing doesn't have</PaperCode></td><td>A translated <PaperCode>about</PaperCode> without an English one.</td></tr>
                    <tr><td><PaperCode>store.languages.&lt;language&gt;.&lt;field&gt;: a listing translates its about, screenshots and tables ...</PaperCode></td><td>A translation has another field, such as <PaperCode>description</PaperCode>, which belongs in the manifest&apos;s <PaperCode>languages</PaperCode>.</td></tr>
                    <tr><td><PaperCode>about exceeds the 32768-byte cap</PaperCode></td><td>The about file is over 32 KB.</td></tr>
                </tbody>
            </PaperTable>

            <PaperText preset="body" as="p">
                The listing's types and limits are Paperboard's own, for its publishing tools and the library: <PaperCode>parseStoreManifest</PaperCode>, <PaperCode>STORE_MAX_SCREENSHOTS</PaperCode>, <PaperCode>STORE_MAX_ABOUT_BYTES</PaperCode> and <PaperCode>STORE_MAX_SCREENSHOT_BYTES</PaperCode> come from <PaperCode>@mileniumhq/paperapi/internal</PaperCode>, which panels don't import.
                Next: <PaperLink href="/docs/paperapi/widgets/">Home widgets</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
