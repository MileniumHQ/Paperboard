#!/usr/bin/env bun
// Backstop for AGENTS.md "Security invariants": a hacked Cloud must not be
// able to change what a computer trusts, so the code that could let it is
// kept in one place.
// Usage: bun scripts/gate/check-trust-door.ts
// Prints `path:line: <rule>: <why>` per hit and exits 1 on any hit or stale
// allowlist entry, 0 when clean.
//
// Rules (over every tracked or new .ts/.tsx/.js/.mjs/.cjs file):
//  raw-signing   WebAuthn (`navigator.credentials`), WebCrypto `sign`/`verify`,
//                node:crypto signing and HMAC, and the old WebAuthn/hello
//                verifiers are used only in the signing door
//                (packages/paperapi/src/cloud/trust/door.ts). Everything that
//                signs or checks data crossing Cloud goes through its
//                purpose-bound API.
//  verified-cast `as Verified…` / `as unknown as Verified…` outside the door:
//                a Verified value is only ever minted by a check.
//  trust-file    the daemon's Cloud trust file is named only by its store
//                (apps/daemon/src/cloud/trustStore.ts) and daemon tests:
//                trust changes only through the store's mutators.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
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
    "packages/testkit/src/release.ts": "release signatures",
    "packages/npx/test/helpers/release.ts": "release signatures",
    "apps/paperboard/tests/platform/app/craneSelfUpdate.test.ts": "release signatures",
    "services/origami/test/panels.test.ts": "registry publisher signatures",
    "services/issues/src/worker/access.ts": "Cloudflare Access tokens",
    "services/issues/test/helpers/worker.ts": "Cloudflare Access tokens",
};

// Old Cloud code that signs outside the door. Each owner deletes its entry
// when it moves to the door; an entry that no longer matches fails the gate.
const LEGACY: Record<string, string[]> = {
    "apps/daemon/src/cloud/mcpGrant.ts": ["raw-signing"],
    "apps/daemon/src/cloud/relayClient.ts": ["raw-signing"],
    "apps/daemon/src/cloud/trustStore.ts": ["raw-signing"],
    "apps/daemon/src/cloud/index.ts": ["trust-file"],
    "apps/daemon/test/cloud.test.ts": ["raw-signing"],
    "apps/paperboard/src/renderer/src/components/account/passkeys.ts": ["raw-signing"],
    "packages/paperapi/src/cloud/e2e.ts": ["raw-signing"],
    "packages/paperapi/test/cloud.test.ts": ["raw-signing"],
};

const RAW_SIGNING = [
    /navigator\s*\.\s*credentials/,
    /\bsubtle\s*\.\s*(sign|verify)\s*\(/,
    /\b(createHmac|createSign|createVerify)\s*\(/,
    /\bcrypto\s*\.\s*(sign|verify)\s*\(/,
    /import\s*\{[^}]*\b(sign|verify|createHmac|createSign|createVerify)\b[^}]*\}\s*from\s*["'](node:)?crypto["']/,
    /\b(verifyWebAuthnAssertion|verifyWebAuthnRegistration|signDaemonHello|verifyDaemonHello)\s*\(/,
];
const VERIFIED_CAST = /\bas\s+(unknown\s+as\s+)?Verified\w*\b/;
const TRUST_FILE = /\bCLOUD_TRUST_FILE\b|cloud_trust\.json/;

const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(ts|tsx|js|mjs|cjs)$/.test(f) && !/\.d\.ts$/.test(f) && !/(^|\/)(node_modules|vendor|dist|out|build|coverage)\//.test(f))
    .filter((f) => f !== "scripts/gate/check-trust-door.ts" && existsSync(join(ROOT, f)));

const hits: string[] = [];
const legacyUsed = new Set<string>();

for (const file of files) {
    const lines = readFileSync(join(ROOT, file), "utf8").split("\n");
    const rules: Array<[string, (line: string) => boolean, (file: string) => boolean, string]> = [
        ["raw-signing", (l) => RAW_SIGNING.some((re) => re.test(l)), (f) => f in OTHER_DOMAINS, "sign and check Cloud data only through the signing door (packages/paperapi/src/cloud/trust/door.ts)"],
        ["verified-cast", (l) => VERIFIED_CAST.test(l), (f) => f === DOOR, "a Verified value comes only from a door check; never cast to one"],
        ["trust-file", (l) => TRUST_FILE.test(l), (f) => f === "apps/daemon/src/cloud/trustStore.ts" || f.startsWith("apps/daemon/test/"), "change Cloud trust only through the trust store's mutators"],
    ];
    for (const [rule, matches, allowed, why] of rules) {
        if (allowed(file)) continue;
        lines.forEach((line, i) => {
            if (!matches(line)) return;
            if (LEGACY[file]?.includes(rule)) {
                legacyUsed.add(`${file}#${rule}`);
                return;
            }
            hits.push(`${file}:${i + 1}: ${rule}: ${why}`);
        });
    }
}

for (const [file, rules] of Object.entries(LEGACY)) {
    for (const rule of rules) {
        if (!legacyUsed.has(`${file}#${rule}`)) hits.push(`scripts/gate/check-trust-door.ts: stale-allowlist: ${file} no longer breaks ${rule}; delete its LEGACY entry`);
    }
}
for (const file of Object.keys(OTHER_DOMAINS)) {
    if (!existsSync(join(ROOT, file))) hits.push(`scripts/gate/check-trust-door.ts: stale-allowlist: ${file} is gone; delete its OTHER_DOMAINS entry`);
}

for (const hit of hits) console.error(hit);
process.exit(hits.length ? 1 : 0);
