#!/usr/bin/env bun
// Builds the Android app: `bun apps/android/build.ts [arm64-v8a|x86_64]`, and with `--check`, which the gate asks for,
// lints it too: its Rust as built for Android, and the app with Android's own linter. It needs Linux with ANDROID_HOME (platform
// 35, build tools and the NDK below), a JDK, zip and dpkg-deb, and the Rust target of what it builds for.
import { $ } from "bun";
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { licenses, type Brought } from "./licenses";

const NDK = "28.2.13676358";
const API = 29;
/**
 * Linux's C library, which the Java that Paperboard's registry has is built for, as Termux builds it for Android.
 * The app brings it, and no Java: that's downloaded as on a desktop (`apps/daemon/src/glibc.rs`). With it come
 * what a Linux computer has anyway and servers ask for: C++, zlib, and OpenSSL, which Geyser's newest way of
 * connecting needs.
 */
const GLIBC = {
    from: "https://packages.termux.dev/apt/termux-glibc/pool/stable",
    aarch64: {
        loader: "ld-linux-aarch64.so.1",
        packages: [
            ["g/glibc/glibc_2.44_aarch64.deb", "5392d254e84c436e96783bcb6ffffe429d6b24c7ad00490f23f06f66c4769fb6"],
            ["g/gcc-libs-glibc/gcc-libs-glibc_14.2.1-1_aarch64.deb", "919c2e80a629d674dd450b0a0edd11378284f1ed9d2a8fd3c9c91d7ac72f041f"],
            ["z/zlib-glibc/zlib-glibc_1.3.2_aarch64.deb", "825d36673420387a31683deb93529bd8cb8fbd6328f061a9a26f779e016aef17"],
            ["o/openssl-glibc/openssl-glibc_3.6.3_aarch64.deb", "f8f1820101aa8e8ff8283ef85edb74290ec3f8b9c9cbbbb0c428de1e5eb379ed"],
        ],
    },
    x86_64: {
        loader: "ld-linux-x86-64.so.2",
        packages: [
            ["g/glibc/glibc_2.44_x86_64.deb", "d5b59a9b4612ee7d3dcf905dcda752abcee1777d475b5cfbc40e04dbe461344e"],
            ["g/gcc-libs-glibc/gcc-libs-glibc_14.2.1-1_x86_64.deb", "2b4a8d1e377b6b619a8c20f5ed0742291f06675ec16c7891a029d10b74008908"],
            ["z/zlib-glibc/zlib-glibc_1.3.2_x86_64.deb", "82a33677b8e1b54500d3a6727c58d5e0140c6be54d3f2bc62fa4ba80ed7d50c1"],
            ["o/openssl-glibc/openssl-glibc_3.6.3_x86_64.deb", "283cd90dfa314e5438398f4f2058d0f999ecd61fd71be91884c6351b242ad46b"],
        ],
    },
};
/**
 * The names that programs ask for libraries by, `<name>.so.<number>`: the others are the same ones again, or say
 * to a compiler where those are. Without what only a program being debugged, or one in Fortran, has.
 */
const ASKED_FOR = /^(?!lib(asan|hwasan|lsan|tsan|ubsan|gfortran|quadmath|itm)\.).+\.so\.\d+$/;
/** Where Termux built it to look, and what it looks at here instead, which the app writes. */
const LOOKS_AT = ["resolv.conf", "hosts"].map((name) => [`/data/data/com.termux/files/usr/glibc/etc/${name}`, `/data/data/dev.paperboard.android/files/${name}`]);
/** The day that what's changed in the library was last different, which its license asks to be told with it. */
const LOOKS_AT_SINCE = "2026-12-31";
const GRADLE = { version: "8.11.1", sha256: "f397b287023acdba1e9f6fc5ea72d22dd63669d59ed4a289a29b1a76eee151c6" };
const PROGRAMS = { daemon: "papercrane", gameserver: "gameserver", terminal: "terminal", drive: "drive" };

const words = process.argv.slice(2);
const check = words.includes("--check");
const [abi = "arm64-v8a", ...more] = words.filter((word) => word !== "--check");
if (more.length) throw new Error(`one kind of phone at a time, not also ${more.join(" ")}`);
const arch = ({ "arm64-v8a": "aarch64", x86_64: "x86_64" } as Record<string, string>)[abi];
if (!arch) throw new Error(`there's no build for ${abi}: arm64-v8a or x86_64`);
const sdk = process.env.ANDROID_HOME;
if (!sdk) throw new Error("ANDROID_HOME doesn't say where the Android SDK is");

const root = join(import.meta.dir, "../..");
const made = join(root, "target/android");
const [assets, libraries, work] = [join(made, "assets"), join(made, "jniLibs", abi), join(made, "work")];
const cache = join(homedir(), ".cache/paperboard-android");
// Only this build's, so that an APK never has another's programs
for (const folder of [join(made, "jniLibs"), assets, work]) await rm(folder, { recursive: true, force: true });
for (const folder of [assets, libraries, work, cache]) await mkdir(folder, { recursive: true });

await programs();
await launcher();
await page();
await panels();
await glibc();
const gradle = await getGradle();
// From clean: an APK that Gradle changes in place keeps the room of what it replaced
const tasks = [":app:clean", ...(check ? [":app:lintDebug"] : []), ":app:assembleDebug"];
await $`${gradle} --no-daemon --console=plain ${tasks}`.cwd(import.meta.dir);
const apk = join(made, `paperboard-${abi}.apk`);
await cp(join(import.meta.dir, "app/build/outputs/apk/debug/app-debug.apk"), apk);
console.log(`Built ${apk} (${Math.round((await stat(apk)).size / 1e6)} MB)`);

/** The daemon and the panels. Android only runs what was installed with an app, such as its libraries. */
async function programs() {
    const target = `${arch}-linux-android`;
    const clang = join(tools(), `${target}${API}-clang`);
    const under = target.replaceAll("-", "_");
    const env = {
        ...process.env,
        ANDROID_NDK_ROOT: join(sdk!, "ndk", NDK),
        [`CC_${under}`]: clang,
        [`CXX_${under}`]: `${clang}++`,
        [`AR_${under}`]: join(tools(), "llvm-ar"),
        [`CARGO_TARGET_${under.toUpperCase()}_LINKER`]: clang,
        // Without what makes a release small, which takes most of its time
        CARGO_PROFILE_RELEASE_LTO: "off",
        CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "16",
    };
    const packages = Object.keys(PROGRAMS).flatMap((name) => ["-p", name]);
    // What's only compiled for Android, the other gates never see
    if (check) await $`cargo clippy --locked --release --target ${target} ${packages} -- -D warnings`.cwd(root).env(env);
    await $`cargo build --locked --release --target ${target} ${packages}`.cwd(root).env(env);
    const out = join(process.env.CARGO_TARGET_DIR ?? join(root, "target"), target, "release");
    for (const program of Object.values(PROGRAMS)) await cp(join(out, program), join(libraries, `lib${program}.so`));
}

function tools() {
    return join(sdk!, "ndk", NDK, "toolchains/llvm/prebuilt/linux-x86_64/bin");
}

/** What stands where a downloaded Java has its programs, and what's loaded into it (`apps/android/launcher`). */
async function launcher() {
    const clang = join(tools(), `${arch}-linux-android${API}-clang`);
    const source = (name: string) => join(import.meta.dir, "launcher", name);
    await $`${clang} -O2 -Wall -Wextra -Werror -s -o ${join(libraries, "libjavashim.so")} ${source("java.c")}`;
    // Loaded by Linux's loader, which knows nothing of how Android packs what it relocates
    await $`${clang} -O2 -Wall -Wextra -Werror -s -shared -fPIC -nostdlib -fno-builtin -Wl,--pack-dyn-relocs=none -o ${join(libraries, "libwhereami.so")} ${source("whereami.c")}`;
}

async function page() {
    for (const part of ["packages/paperapi", "packages/paperui", "apps/web"]) await $`bun run build`.cwd(join(root, part));
    await $`zip -qr ${join(assets, "web.zip")} .`.cwd(join(root, "apps/web/dist"));
}

/** Each panel's folder without its program, which the app links there. */
async function panels() {
    const folder = join(work, "panels");
    for (const name of await readdir(join(root, "panels"))) {
        const source = join(root, "panels", name);
        if (!existsSync(join(source, "manifest.json"))) continue;
        const { id, icon } = JSON.parse(await readFile(join(source, "manifest.json"), "utf8"));
        await mkdir(join(folder, id), { recursive: true });
        for (const file of ["manifest.json", icon]) await cp(join(source, file), join(folder, id, file));
    }
    await $`zip -qr ${join(assets, "panels.zip")} .`.cwd(folder);
}

/** The loader goes among the app's libraries, as it's run. The rest is only loaded, so it's unpacked into the app's data. */
async function glibc() {
    const { loader, packages } = GLIBC[arch as "aarch64" | "x86_64"];
    const folder = join(work, "glibc");
    await mkdir(folder, { recursive: true });
    const brought: Brought[] = [];
    for (const [file, sha256] of packages) {
        const deb = await download(`${GLIBC.from}/${file}`, sha256!);
        const said = async (field: string) => (await $`dpkg-deb -f ${deb} ${field}`.text()).trim();
        const part: Brought = { name: await said("Package"), version: await said("Version"), files: [] };
        const unpacked = join(work, "glibc-debs", part.name);
        await mkdir(unpacked, { recursive: true });
        await $`dpkg-deb -x ${deb} ${unpacked}`;
        const from = join(unpacked, "data/data/com.termux/files/usr/glibc/lib");
        for (const name of (await readdir(from)).sort()) {
            if (!ASKED_FOR.test(name)) continue;
            await $`cp -L ${join(from, name)} ${folder}`;
            part.files.push(name === loader ? `${name} (libld.so)` : name);
        }
        if (part.name === "glibc") {
            // Without one, Java writes `?` for every letter that English doesn't have
            await cp(join(from, "locale/C.utf8"), join(folder, "locale/C.utf8"), { recursive: true });
            part.files.push("locale/C.utf8");
            part.changed = { file: "libc.so.6", on: LOOKS_AT_SINCE, paths: LOOKS_AT };
        }
        brought.push(part);
    }
    await cp(join(folder, loader), join(libraries, "libld.so"));
    await rm(join(folder, loader));

    const library = join(folder, "libc.so.6");
    const bytes = Buffer.from(await Bun.file(library).arrayBuffer());
    for (const [theirs, ours] of LOOKS_AT) {
        const found = bytes.indexOf(`${theirs}\0`);
        if (found < 0 || ours!.length > theirs!.length) throw new Error(`${library} can't be told to look at ${ours}`);
        for (let at = found; at >= 0; at = bytes.indexOf(`${theirs}\0`)) bytes.write(ours!.padEnd(theirs!.length, "\0"), at);
    }
    await Bun.write(library, bytes);
    await $`zip -qr ${join(assets, "glibc.zip")} .`.cwd(folder);
    await licenses(brought, join(assets, "licenses"), download);
}

async function ask(url: string) {
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
    return answer;
}

/** A file that's kept once it has the sum that it was said to have. */
async function download(url: string, sha256: string) {
    const file = join(cache, sha256);
    if (existsSync(file)) return file;
    const bytes = await (await ask(url)).bytes();
    const got = createHash("sha256").update(bytes).digest("hex");
    if (got !== sha256) throw new Error(`${url} isn't what it was said to be: ${got}`);
    await Bun.write(file, bytes);
    return file;
}

async function getGradle() {
    const folder = join(cache, `gradle-${GRADLE.version}`);
    const zip = await download(`https://services.gradle.org/distributions/gradle-${GRADLE.version}-bin.zip`, GRADLE.sha256);
    if (!existsSync(folder)) await $`unzip -q ${zip} -d ${cache}`;
    return join(folder, "bin/gradle");
}
