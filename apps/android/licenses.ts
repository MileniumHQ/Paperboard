// What the app says of the libraries it brings from Termux (`build.ts`): whose they are, their licenses, where
// their source is, and what was changed. The build stops if this isn't about the versions that it downloads.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const RECIPES = "termux/glibc-packages";

interface Part {
    /** As Termux names it. Its license texts are in `licenses/<name>-<version>`, as they are in its source. */
    name: string;
    version: string;
    title: string;
    license: string;
    /** `is` is what Termux's recipe says that the source must be: its sum, or its commit. */
    source: { url: string; is: string };
    /** What Termux built it with: the commit that the version came with, and the sum of its `build.sh`. */
    recipe: { folder: string; commit: string; sha256: string };
}

/**
 * For a new version: its source and its recipe here, and its license texts from that source. `NOTICES` of GCC
 * has the notices inside its C++ library's files, which ask to be shown with it.
 */
const PARTS: Part[] = [
    {
        name: "glibc",
        version: "2.44",
        title: "GNU C Library (glibc)",
        license: "LGPL-2.1-or-later",
        source: { url: "https://ftp.gnu.org/gnu/libc/glibc-2.44.tar.xz", is: "37f600f2bef3c5e8300147059568b2a2e40a7ad6ccc65ce942556d49429cc667" },
        recipe: { folder: "gpkg/glibc", commit: "954c6b200aa001088fcc420550b9304dd81229b8", sha256: "2dbc1e032192c0270e65b82826be3a0c9e8a1289aa2f38a2895c91c179015c1e" },
    },
    {
        name: "gcc-libs-glibc",
        version: "14.2.1-1",
        title: "GCC runtime libraries",
        license: "GPL-3.0-or-later WITH GCC-exception-3.1",
        // GCC's own server gives no archive of a commit
        source: { url: "https://github.com/gcc-mirror/gcc/archive/a8ee522c5923ba17851e4b71316a2dff19d6368f.tar.gz", is: "a8ee522c5923ba17851e4b71316a2dff19d6368f" },
        recipe: { folder: "gpkg/gcc-libs", commit: "49eb13be02c3950a9c88cfb219a2beb1aadfa785", sha256: "1faa7bd131a685cf86903b694b1987512e7d7e974325861e79827dfd4cc22f5f" },
    },
    {
        name: "zlib-glibc",
        version: "1.3.2",
        title: "zlib",
        license: "Zlib",
        source: { url: "https://github.com/madler/zlib/releases/download/v1.3.2/zlib-1.3.2.tar.xz", is: "d7a0654783a4da529d1bb793b7ad9c3318020af77667bcae35f95d0e42a792f3" },
        recipe: { folder: "gpkg/zlib", commit: "aa49302058b0dbba853b2a5a749ab6ea21623ba8", sha256: "89461d597df7bf2feebe883c30b0c299acd9e4bfd99f513a6abea92bcd799a7d" },
    },
    {
        name: "openssl-glibc",
        version: "3.6.3",
        title: "OpenSSL",
        license: "Apache-2.0",
        source: { url: "https://github.com/openssl/openssl/releases/download/openssl-3.6.3/openssl-3.6.3.tar.gz", is: "243a86649cf6f23eeb6a2ff2456e09e5d77dd9018a54d3d96b0c6bdd6ba6c7f1" },
        recipe: { folder: "gpkg/openssl", commit: "15436fcd8cc3238df3d9b5567784dfe3e32dcb80", sha256: "96d72c7fafe970d7095496ed3ed79757aae9876281ad64e1031647564bb8f412" },
    },
];

/** What was downloaded and is in the app, as `build.ts` found it. */
export interface Brought {
    name: string;
    version: string;
    files: string[];
    /** What the build changed in one of its files: the paths in it, from and to, and the day that was last different. */
    changed?: { file: string; on: string; paths: string[][] };
}

/** By the name of each language's page, which `licenses_page` in the app's strings is. */
const WORDS = {
    en: {
        title: "Licenses",
        intro: "To run Java, this app includes libraries that other people made. Each one has its own license.",
        termux: "Termux built them for Android. Some have its changes, which are in each build recipe.",
        files: "What’s included",
        changed: (file: string, on: string) => `Paperboard changed ${file} on ${on}. It looks for these files in the app’s folder instead of Termux’s:`,
        how: "How Paperboard changes it",
        source: "Source code",
        original: "Original source",
        recipe: "Termux’s build recipe and changes",
        license: "License text",
    },
    "es-419": {
        title: "Licencias",
        intro: "Para ejecutar Java, esta app incluye bibliotecas que hicieron otras personas. Cada una tiene su propia licencia.",
        termux: "Termux las compiló para Android. Algunas tienen cambios suyos, que están en cada receta de compilación.",
        files: "Qué incluye",
        changed: (file: string, on: string) => `Paperboard cambió ${file} el ${on}. Busca estos archivos en la carpeta de la app, no en la de Termux:`,
        how: "Cómo lo cambia Paperboard",
        source: "Código fuente",
        original: "Código fuente original",
        recipe: "Receta de compilación y cambios de Termux",
        license: "Texto de la licencia",
    },
    "fr-CA": {
        title: "Licences",
        intro: "Pour exécuter Java, cette application inclut des bibliothèques créées par d’autres personnes. Chacune a sa propre licence.",
        termux: "Termux les a compilées pour Android. Certaines contiennent ses modifications, qui se trouvent dans chaque recette de compilation.",
        files: "Fichiers inclus",
        changed: (file: string, on: string) => `Paperboard a modifié ${file} le ${on}. Cette bibliothèque cherche ces fichiers dans le dossier de l’application plutôt que dans celui de Termux :`,
        how: "Comment Paperboard la modifie",
        source: "Code source",
        original: "Code source original",
        recipe: "Recette de compilation et modifications de Termux",
        license: "Texte de la licence",
    },
};

/** Writes a page for each language into `folder`. `download` gets a file that must have a sum. */
export async function licenses(brought: Brought[], folder: string, download: (url: string, sha256: string) => Promise<string>) {
    const parts = [];
    for (const { name, version, files, changed } of brought) {
        const part = PARTS.find((part) => part.name === name && part.version === version);
        if (!part) throw new Error(`apps/android/licenses.ts says nothing of ${name} ${version}, which the app would have`);
        const { recipe, source } = part;
        const build = await readFile(await download(`https://raw.githubusercontent.com/${RECIPES}/${recipe.commit}/${recipe.folder}/build.sh`, recipe.sha256), "utf8");
        const said = (what: string) => build.match(new RegExp(`^TERMUX_PKG_${what}=(.+)$`, "m"))?.[1];
        const builds = [said("VERSION"), said("REVISION")].filter(Boolean).join("-");
        if (builds !== version || !build.includes(source.is)) throw new Error(`the recipe that licenses.ts has for ${name} ${version} is of ${builds}, or of another source`);
        const from = join(import.meta.dir, "licenses", `${name}-${version}`);
        const texts = [];
        for (const file of (await readdir(from)).sort()) texts.push({ file, text: await readFile(join(from, file), "utf8") });
        if (!texts.length) throw new Error(`${from} has no license`);
        parts.push({ ...part, files, changed, texts });
    }
    await mkdir(folder, { recursive: true });
    for (const [language, words] of Object.entries(WORDS)) await writeFile(join(folder, `${language}.html`), page(language, words, parts));
}

function page(language: string, words: (typeof WORDS)["en"], parts: (Part & Brought & { texts: { file: string; text: string }[] })[]) {
    const day = (on: string) => new Intl.DateTimeFormat(language, { dateStyle: "long", timeZone: "UTC" }).format(new Date(on));
    const code = (text: string) => `<code>${escape(text)}</code>`;
    const link = (url: string, text: string) => `<li><a href="${escape(url)}">${escape(text)}</a></li>`;
    const sections = parts.map(
        ({ title, version, license, files, changed, source, recipe, texts }) => `
<section>
<h2>${escape(title)} ${escape(version)}</h2>
<p>${escape(license)}</p>${
            changed
                ? `
<p>${words.changed(code(changed.file), day(changed.on))}</p>
<ul>${changed.paths.map(([theirs, ours]) => `<li>${code(theirs!)}<br>→ ${code(ours!)}</li>`).join("")}</ul>`
                : ""
        }
<h3>${words.source}</h3>
<ul>
${link(source.url, words.original)}
${link(`https://github.com/${RECIPES}/tree/${recipe.commit}/${recipe.folder}`, words.recipe)}${
            changed
                ? `
${link("https://github.com/MileniumHQ/Paperboard/blob/main/apps/android/build.ts", words.how)}`
                : ""
        }
</ul>
<details><summary>${words.files}</summary><p>${files.map(code).join(", ")}</p></details>
${texts.map(({ file, text }) => `<details><summary>${words.license} ${code(file)}</summary><pre lang="en">${escape(text)}</pre></details>`).join("\n")}
</section>`,
    );
    return `<!doctype html>
<html lang="${language}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${words.title}</title>
<style>
/* The colors are the app's (res/values/theme.xml) */
:root { color-scheme: light dark; --surface: #eef0f3; --card: #fff; --text: #1b1d21; --link: #0b57d0; }
@media (prefers-color-scheme: dark) { :root { --surface: #141517; --card: #1f2124; --text: #e6e7ea; --link: #a8c7fa; } }
body { margin: 0 auto; max-width: 44rem; padding: 1rem; background: var(--surface); color: var(--text); font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
h1 { margin: .5rem 0; font-size: 1.75rem; }
h2 { margin: 0; font-size: 1.125rem; }
h3 { margin: 1rem 0 0; font-size: 1rem; }
section { margin-top: 1rem; padding: 1rem; border-radius: 1rem; background: var(--card); }
p { margin: .5rem 0; }
ul { margin: 0; padding: 0; list-style: none; }
li { margin: .25rem 0; }
a { display: inline-block; padding: .25rem 0; color: var(--link); }
summary { padding: .75rem 0; }
pre { margin: 0; white-space: pre-wrap; }
pre, code { font-family: monospace; font-size: .8125rem; }
li code { word-break: break-all; }
</style>
<h1>${words.title}</h1>
<p>${words.intro}</p>
<p>${words.termux}</p>${sections.join("")}
</html>
`;
}

function escape(text: string) {
    return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
