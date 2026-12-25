#!/usr/bin/env bun
// Backstop for AGENTS.md "Security invariants": a hacked Cloud must not be
// able to change what a computer trusts, so the code that could let it is
// kept in one place.
// Usage: bun scripts/gate/check-trust-door.ts
//        bun scripts/gate/check-trust-door.ts --dir <dir> [--dir <dir>…] [--allow <file>…]
// The first form checks this repo. The second checks another checkout (the
// Cloud repo's src/, web/ and mobile/): every code file under each --dir is
// Cloud-facing, and --allow names a file (relative to the cwd) that may sign
// for its own reasons, such as the Worker's session cookies.
// Prints `path:line: <rule>: <why>` per hit and exits 1 on any hit or stale
// allowlist entry, 0 when clean.
//
// Rules (over every tracked or new .ts/.tsx/.js/.mjs/.cjs file):
//  raw-signing   Signing primitives appear only in the signing door
//                (packages/paperapi/src/cloud/trust/door.ts): WebAuthn
//                (`navigator.credentials`, however it's reached), WebCrypto's
//                `subtle` other than for hashing, ciphers and keys (no
//                `sign`/`verify`, no alias of `subtle` itself), node:crypto
//                signing under any name, HMAC and `webcrypto`, signature libraries
//                (@noble/curves and friends, tweetnacl) and the WebAuthn
//                verifiers. Everything that signs or checks data crossing
//                Cloud goes through the door's purpose-bound API.
//  verified-cast `as Verified…` / `as unknown as Verified…` outside the door:
//                a Verified value is only ever minted by a check.
//  cloud-json    Cloud-facing code (CLOUD_PATHS, and anything that imports
//                @mileniumhq/paperapi/cloud)
//                reads Cloud's JSON only as `Untrusted`, through the trust
//                codecs (`readJsonResponse`, `parseJson`): no `.json()`, no
//                `JSON.parse(`, no `as unknown as` or `as any`, and no `as`
//                cast applied directly to parsed JSON. Tests are exempt.
//  trust-file    the daemon's Cloud trust file is named only by its store
//                (apps/daemon/src/cloud/trustStore.ts) and daemon tests:
//                trust changes only through the store's mutators.
//  trust-internals  code outside packages/paperapi/src/cloud/trust imports
//                it only through its index (`@mileniumhq/paperapi/cloud/trust`),
//                which keeps the door's session-only pieces in. paperapi's
//                own tests may reach in to test them. The Cloud checkout
//                imports the subtree's index file the same way.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const DOOR = "packages/paperapi/src/cloud/trust/door.ts";

// Signing that never crosses Cloud, each for its own reason. These stay.
const OTHER_DOMAINS: Record<string, string> = {
    [DOOR]: "the signing door",
    "packages/paperapi/src/cloud/webauthn.ts": "the WebAuthn verifier the door calls",
    "packages/testkit/src/lyingCloud.ts": "the virtual authenticator tests touch passkeys with",
    "apps/daemon/src/backups/s3Store.ts": "AWS SigV4 request signing",
    "apps/daemon/src/security/handshake.ts": "local pairing handshake",
    "apps/daemon/src/security/tlsIdentity.ts": "local mTLS identity",
    "packages/paperapi/src/transport/localHandshake.ts": "local pairing handshake",
    "apps/paperboard/src/main/computerSetup/knownHosts.ts": "OpenSSH hashed known_hosts",
    "apps/paperboard/tests/app/sshFiles.test.ts": "OpenSSH hashed known_hosts",
    "packages/release/src/signature.ts": "release signatures",
    "scripts/publish/releaseSigning.ts": "release signatures",
    "native/tools/registry.ts": "release signatures of the stand-in registry",
    "packages/testkit/src/release.ts": "release signatures",
    "packages/npx/test/helpers/release.ts": "release signatures",
    "apps/paperboard/tests/platform/app/craneSelfUpdate.test.ts": "release signatures",
    "services/origami/test/panels.test.ts": "registry publisher signatures",
    "services/issues/src/worker/access.ts": "Cloudflare Access tokens",
    "services/issues/test/helpers/worker.ts": "Cloudflare Access tokens",
};

// `crypto.subtle.<op>(` for these is hashing, ciphers and keys; anything else on `subtle` signs or aliases it
const SUBTLE_OK = /^\s*\.\s*(digest|encrypt|decrypt|importKey|exportKey|deriveKey|deriveBits|generateKey|wrapKey|unwrapKey)\s*\(/;
const RAW_SIGNING = [
    /\bcredentials\b[^;\n]*=\s*(globalThis\s*\.\s*)?navigator\b/,
    /navigator\s*(\?\.|\.)\s*credentials/,
    /navigator\s*(\?\.)?\s*\[\s*["'`]credentials["'`]\s*\]/,
    /\[\s*["'`]subtle["'`]\s*\]/,
    // `{ subtle } = crypto`, `{ subtle: s, … } = …`, `import { subtle } from …`
    /\{\s*(?:[\w$]+(?:\s*:\s*[\w$]+)?\s*,\s*)*subtle\b(?:\s*:\s*[\w$]+)?\s*(?:,\s*[\w$]+(?:\s*:\s*[\w$]+)?\s*)*,?\s*\}\s*(=|from\b)/,
    /\b(createHmac|createSign|createVerify|webcrypto)\b/,
    /\bcrypto\s*\.\s*(sign|verify)\s*\(/,
    /import\s*\{[^}]*\b(sign|verify)\b[^}]*\}\s*from\s*["'](node:)?crypto["']/,
    /\{[^}]*\b(sign|verify)\b[^}]*\}\s*=\s*(await\s+import|require)\s*\(\s*["'](node:)?crypto["']/,
    /["'](@noble\/(curves|ed25519|ed448|secp256k1)|@noble\/hashes\/hmac|@noble\/post-quantum\/(ml-dsa|slh-dsa)|tweetnacl)[^"']*["']/,
    /\b(verifyWebAuthnAssertion|verifyWebAuthnRegistration)\s*\(/,
];
// node:crypto under any name: `import * as c from "node:crypto"`, `import c from "crypto"`, `const c = require("crypto")`, `await import(…)`
const CRYPTO_NAME = /(?:\bimport\s+(?:\*\s+as\s+)?([\w$]+)\s+from|\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:await\s+import|require)\s*\()\s*["'](?:node:)?crypto["']/g;
const VERIFIED_CAST = /\bas\s+(unknown\s+as\s+)?Verified\w*\b/;
const CLOUD_JSON = /\.json\s*\(\s*\)|\bJSON\s*\.\s*parse\s*\(|\bas\s+unknown\s+as\b|\bas\s+any\b/;
const JSON_CAST = /(?:\bJSON\s*\.\s*parse\s*\([^;\n]*\)|\.json\s*\(\s*\)\s*\)?|\bparseJson\s*\([^;\n]*\)|\breadJsonResponse\s*\([^;\n]*\)\s*\)?)\s+as\b/;
const TRUST_FILE = /\bCLOUD_TRUST_FILE\b|cloud_trust\.json/;
const IMPORTS_CLOUD = /["']@mileniumhq\/paperapi\/cloud(\/trust)?["']/;
// an import or re-export of a file inside the trust module rather than its index
const TRUST_INTERNALS = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'][^"']*\bcloud\/trust\/(?!index(?:\.ts)?["'])[^"']+["']|(?:\bfrom\s*|\bimport\s*\(?\s*)["']\.\/trust\/(?!index(?:\.ts)?["'])[^"']+["']/;
const TRUST_DIR = "packages/paperapi/src/cloud/trust/";
// Paperboard Cloud code that may not import the cloud API itself: the
// daemon's and paperapi's cloud folders, the Account menu, and the app's
// Cloud client. Anything else that talks to Cloud imports the cloud API.
const CLOUD_PATHS = [
    /^apps\/daemon\/src\/cloud\//,
    /^packages\/paperapi\/src\/cloud\//,
    /^apps\/paperboard\/src\/renderer\/src\/components\/account\//,
    /^apps\/paperboard\/src\/main\/communication\/cloud\.ts$/,
];

const isTest = (f: string) => /(^|\/)(tests?|testkit)\/|\.test\.[cm]?[jt]sx?$/.test(f) || f.startsWith("packages/testkit/");
const isCode = (f: string) => /\.(ts|tsx|js|mjs|cjs)$/.test(f) && !/\.d\.ts$/.test(f) && !/(^|\/)(node_modules|vendor|dist|out|build|coverage)\//.test(f);

/** 1-based line numbers of every match of `re` in `text` */
function linesOf(text: string, re: RegExp): number[] {
    const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    const found: number[] = [];
    for (const m of text.matchAll(global)) found.push(text.slice(0, m.index).split("\n").length);
    return found;
}

function rawSigningLines(text: string): number[] {
    const found = RAW_SIGNING.flatMap((re) => linesOf(text, re));
    for (const m of text.matchAll(CRYPTO_NAME)) {
        const name = (m[1] ?? m[2])!.replace(/\$/g, "\\$");
        if (name !== "crypto") found.push(...linesOf(text, new RegExp(`(?<![\\w$.])${name}\\s*\\.\\s*(sign|verify)\\s*\\(`)));
    }
    for (const m of text.matchAll(/\.\s*subtle\b/g)) {
        if (!SUBTLE_OK.test(text.slice(m.index + m[0].length))) found.push(text.slice(0, m.index).split("\n").length);
    }
    return found;
}

interface Scope {
    root: string;
    files: string[];
    cloudFacing: (file: string, text: string) => boolean;
    otherDomains: Record<string, string>;
}

function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (name === "node_modules" || name.startsWith(".")) return [];
        const stat = lstatSync(path);
        if (stat.isSymbolicLink()) return [];
        return stat.isDirectory() ? walk(path) : [path];
    });
}

function repoScope(): Scope {
    const root = join(import.meta.dir, "../..");
    const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8" })
        .split("\n")
        .filter((f) => isCode(f) && f !== "scripts/gate/check-trust-door.ts" && existsSync(join(root, f)));
    const cloudFacing = (f: string, text: string) =>
        !isTest(f) &&
        !f.startsWith("packages/paperapi/src/cloud/trust/") &&
        f !== "packages/paperapi/src/cloud/webauthn.ts" &&
        (CLOUD_PATHS.some((re) => re.test(f)) || IMPORTS_CLOUD.test(text));
    return { root, files, cloudFacing, otherDomains: OTHER_DOMAINS };
}

function dirScope(args: string[]): Scope {
    const root = process.cwd();
    const dirs: string[] = [];
    const allowed: Record<string, string> = {};
    for (let i = 0; i < args.length; i += 2) {
        const [flag, value] = [args[i], args[i + 1]];
        if (!value || (flag !== "--dir" && flag !== "--allow")) throw new Error(`Usage: check-trust-door.ts --dir <dir>… [--allow <file>…] (got ${flag})`);
        if (!existsSync(join(root, value))) throw new Error(`${value} doesn't exist`);
        if (flag === "--dir") dirs.push(value);
        else allowed[relative(root, join(root, value))] = "allowed on the command line";
    }
    if (dirs.length === 0) throw new Error("Usage: check-trust-door.ts --dir <dir>… [--allow <file>…]");
    const files = dirs.flatMap((d) => walk(join(root, d)).map((f) => relative(root, f))).filter(isCode);
    return { root, files, cloudFacing: (f) => !isTest(f), otherDomains: allowed };
}

const scope = process.argv.length > 2 ? dirScope(process.argv.slice(2)) : repoScope();
const hits: string[] = [];

for (const file of scope.files) {
    const text = readFileSync(join(scope.root, file), "utf8");
    const rules: Array<[string, () => number[], boolean, string]> = [
        ["raw-signing", () => rawSigningLines(text), file in scope.otherDomains, "sign and check Cloud data only through the signing door (packages/paperapi/src/cloud/trust/door.ts)"],
        ["verified-cast", () => linesOf(text, VERIFIED_CAST), file === DOOR, "a Verified value comes only from a door check; never cast to one"],
        ["cloud-json", () => linesOf(text, CLOUD_JSON), !scope.cloudFacing(file, text), "read Cloud's answers as Untrusted (readJsonResponse/parseJson) and decode them with a codec"],
        ["json-cast", () => linesOf(text, JSON_CAST), !scope.cloudFacing(file, text), "decode parsed JSON through a codec instead of casting with `as`"],
        ["trust-file", () => linesOf(text, TRUST_FILE), file === "apps/daemon/src/cloud/trustStore.ts" || file.startsWith("apps/daemon/test/"), "change Cloud trust only through the trust store's mutators"],
        ["trust-internals", () => linesOf(text, TRUST_INTERNALS), file.startsWith(TRUST_DIR) || file.startsWith("packages/paperapi/test/"), "import Cloud trust only through @mileniumhq/paperapi/cloud/trust (its index)"],
    ];
    for (const [rule, find, allowed, why] of rules) {
        if (allowed) continue;
        const lines = [...new Set(find())].sort((a, b) => a - b);
        if (lines.length === 0) continue;
        for (const line of lines) hits.push(`${file}:${line}: ${rule}: ${why}`);
    }
}

for (const file of Object.keys(scope.otherDomains)) {
    if (!existsSync(join(scope.root, file))) hits.push(`scripts/gate/check-trust-door.ts: stale-allowlist: ${file} is gone; delete its OTHER_DOMAINS entry`);
}

for (const hit of hits) console.error(hit);
process.exit(hits.length ? 1 : 0);
