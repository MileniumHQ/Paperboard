#!/usr/bin/env bun
// Builds the Android app: `bun apps/android/build.ts [arm64-v8a|x86_64]`. It needs Linux with ANDROID_HOME (platform
// 35, build tools and the NDK below), a JDK, zip, dpkg-deb, patchelf and tar with xz, and the Rust target of what it
// builds for.
import { $ } from "bun";
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const NDK = "28.2.13676358";
const API = 29;
/** What runs which Minecraft: before 1.17 takes 8, then 17, from 1.20.5 on 21, and from 26.1 on 25. */
const JAVA = [8, 17, 21, 25];
/** Termux has no Java 8. This is the one that the makers of the Amethyst launcher build for Android. */
const JAVA_8 = {
    from: "https://github.com/AngelAuraMC/angelauramc-openjdk-build/releases/download/download_jre8",
    aarch64: { file: "jre8-android-arm64.tar.xz", sha256: "9a59124d9791957d55c68be664ab76831f336cf2e1e1cd4414220c6fdbf0e06d" },
    x86_64: { file: "jre8-android-x86_64.tar.xz", sha256: "b1fbcef4965c17925894febe8216d089c6dd47b37950b5f945a89616443c1d0e" },
};
/** What Java needs that Android doesn't have, from the same place. */
const BESIDE_JAVA = ["libandroid-shmem", "libandroid-spawn", "libc++", "libiconv", "libjpeg-turbo", "zlib", "littlecms"];
/** What every Android has for programs to use. */
const SYSTEM = ["libc.so", "libm.so", "libdl.so", "liblog.so"];
const TERMUX = "https://packages.termux.dev/apt/termux-main";
const GRADLE = { version: "8.11.1", sha256: "f397b287023acdba1e9f6fc5ea72d22dd63669d59ed4a289a29b1a76eee151c6" };
const PROGRAMS = { daemon: "papercrane", gameserver: "gameserver", terminal: "terminal", drive: "drive" };

const abi = process.argv[2] ?? "arm64-v8a";
const arch = ({ "arm64-v8a": "aarch64", x86_64: "x86_64" } as Record<string, string>)[abi];
if (!arch) throw new Error(`there's no build for ${abi}: arm64-v8a or x86_64`);
const sdk = process.env.ANDROID_HOME;
if (!sdk) throw new Error("ANDROID_HOME doesn't say where the Android SDK is");

const root = join(import.meta.dir, "../..");
const made = join(root, "target/android");
const [assets, libraries, work] = [join(made, "assets"), join(made, "jniLibs", abi), join(made, "work")];
const cache = join(homedir(), ".cache/paperboard-android");
// Only this build's, so that an APK never has another's programs
for (const folder of [join(made, "jniLibs"), assets, join(made, "res"), work]) await rm(folder, { recursive: true, force: true });
for (const folder of [join(assets, "packages"), libraries, join(made, "res/drawable"), work, cache]) await mkdir(folder, { recursive: true });

await programs();
await launcher();
await page();
await panels();
for (const version of JAVA) await java(version);
await cp(join(root, "apps/paperboard/assets/icon.png"), join(made, "res/drawable/icon.png"));
const gradle = await getGradle();
// From clean: an APK that Gradle changes in place keeps the room of what it replaced
await $`${gradle} --no-daemon --console=plain :app:clean :app:assembleDebug`.cwd(import.meta.dir);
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
    await $`cargo build --release --target ${target} ${packages}`.cwd(root).env(env);
    const out = join(process.env.CARGO_TARGET_DIR ?? join(root, "target"), target, "release");
    for (const program of Object.values(PROGRAMS)) await cp(join(out, program), join(libraries, `lib${program}.so`));
}

function tools() {
    return join(sdk!, "ndk", NDK, "toolchains/llvm/prebuilt/linux-x86_64/bin");
}

/** What `bin/java` is in every Java that's unpacked. */
async function launcher() {
    const clang = join(tools(), `${arch}-linux-android${API}-clang`);
    await $`${clang} -O2 -Wall -Wextra -Werror -s -o ${join(libraries, "libjavashim.so")} ${join(import.meta.dir, "launcher/java.c")}`;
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

/**
 * A Java for Android. It's put where Paperboard keeps the packages that panels share, so that Game Server has it
 * without asking the registry, which has none. Its programs go among the app's libraries, and the app links them
 * where Java has them.
 */
async function java(version: number) {
    const folder = join(work, `java-${version}`);
    if (version === 8) await amethysts(folder);
    else await termuxs(version, folder);

    const programs = [["bin/java", `libjava${version}.so`], ["lib/jspawnhelper", `libjspawnhelper${version}.so`]]
        // Java 8 starts other programs without the second
        .filter(([at]) => existsSync(join(folder, at!)))
        .map(([at, as]) => ({ at: join(folder, at!), as: join(libraries, as!) }));
    for (const { at, as } of programs) await cp(at, as);
    // A server needs no other of its programs
    for (const extra of ["bin", "man", "lib/jspawnhelper", "lib/jexec"]) await rm(join(folder, extra), { recursive: true, force: true });
    // Nor sound, and it draws no letters, which would take a library more
    for (const file of await shared(folder)) if (["libjsound.so", "libfontmanager.so"].includes(basename(file))) await rm(file);
    await complete(folder, programs.map(({ as }) => as));
    await $`zip -qr ${join(assets, "packages", `java-${version}.zip`)} .`.cwd(folder);
}

/** As Termux builds it, made to find its libraries beside itself. */
async function termuxs(version: number, folder: string) {
    const index = await (await ask(`${TERMUX}/dists/stable/main/binary-${arch}/Packages`)).text();
    const unpacked = async (name: string) => {
        const own = index.split("\n\n").find((entry) => entry.startsWith(`Package: ${name}\n`));
        const field = (key: string) => own?.match(new RegExp(`^${key}: (.+)$`, "m"))?.[1];
        const [file, sha256] = [field("Filename"), field("SHA256")];
        if (!file || !sha256) throw new Error(`Termux has no ${name} for ${arch}`);
        const to = join(work, "debs", name);
        await mkdir(to, { recursive: true });
        await $`dpkg-deb -x ${await download(`${TERMUX}/${file}`, sha256)} ${to}`;
        return join(to, "data/data/com.termux/files/usr");
    };
    await cp(join(await unpacked(`openjdk-${version}`), `lib/jvm/java-${version}-openjdk`), folder, { recursive: true, verbatimSymlinks: true });
    // What only someone who writes Java needs
    for (const extra of ["demo", "include", "jmods", "lib/ct.sym"]) await rm(join(folder, extra), { recursive: true, force: true });
    for (const name of BESIDE_JAVA) await $`cp -L ${await unpacked(name)}/lib/*.so* ${join(folder, "lib")}`;
    // Its certificates are a link into Termux
    const certificates = join(folder, "lib/security/cacerts");
    await rm(certificates);
    await cp(join(await unpacked("ca-certificates-java"), "etc/tls/certs/java/cacerts"), certificates);
    for (const file of await shared(folder)) await $`patchelf --set-rpath ${"$ORIGIN:$ORIGIN/.."} ${file}`;
}

async function amethysts(folder: string) {
    const { file, sha256 } = JAVA_8[arch as "aarch64" | "x86_64"];
    await mkdir(folder, { recursive: true });
    await $`tar -xJf ${await download(`${JAVA_8.from}/${file}`, sha256)} -C ${folder}`;
}

/** Every library in it. */
async function shared(folder: string) {
    const all = await readdir(join(folder, "lib"), { recursive: true });
    return all.filter((file) => /\.so(\.|$)/.test(file)).map((file) => join(folder, "lib", file));
}

/** Fails for a Java that needs a library that neither it nor the phone has: it would only say so there. */
async function complete(folder: string, programs: string[]) {
    const own = await shared(folder);
    const there = new Set([...own.map((file) => basename(file)), ...SYSTEM]);
    for (const file of [...own, ...programs]) {
        const missing = (await $`patchelf --print-needed ${file}`.text()).split("\n").filter((name) => name && !there.has(name));
        if (missing.length) throw new Error(`${basename(file)} needs ${missing.join(", ")}, which isn't there`);
    }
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
