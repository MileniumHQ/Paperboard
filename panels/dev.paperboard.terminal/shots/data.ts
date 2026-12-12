// What the Terminal's screenshots show: a made-up home folder (a small
// project with its history, a Minecraft server's log, notes), the tabs open
// on it, and saved commands with how each last ran. Everything here is made
// up, down to the prompt's user and computer.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { STAGE_COMPUTER } from "shotkit/seed";
import { ago } from "shotkit/standIn";

/** the shell's prompt: who and where, in color, as a set-up shell has it */
export const BASHRC = String.raw`PS1='\[\e[1;32m\]pxlkt@${STAGE_COMPUTER}\[\e[0m\]:\[\e[1;34m\]\w\[\e[0m\]\$ '
alias ls='ls --color=auto'
alias grep='grep --color=auto'
export GIT_PAGER=cat
`;

// ── lantern: a small static site generator, with a history to show ──

interface Change {
    /** before the stage's now, as ago() takes it */
    at: string;
    message: string;
    files: Record<string, string>;
}

// short lines: the store's split shows about 35 columns a side
const WATCH_BEFORE = `import { watch } from "node:fs";
import { build } from "./build";

// builds again on every change
export function watchSite(dir) {
  let timer;
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => build(dir), 100);
  };
  watch(dir, { recursive: true },
    changed);
}
`;

const WATCH_AFTER = `import { watch } from "node:fs";
import { build } from "./build";
import { reload } from "./reload";

// one build per burst of changes;
// a failed one keeps the old site
export function watchSite(dir) {
  let timer;
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      reload(await build(dir));
    } catch (err) {
      console.error(err);
    } finally {
      busy = false;
    }
  };
  const changed = (_, file) => {
    if (file.startsWith("dist"))
      return;
    clearTimeout(timer);
    timer = setTimeout(run, 150);
  };
  watch(dir, { recursive: true },
    changed);
}
`;

/** lantern's history, oldest first; each is on main unless it names a branch merged after it */
const HISTORY: Array<Change & { branch?: string }> = [
    { at: "41d", message: "Start lantern", files: { "README.md": "# lantern\n\nMarkdown in, pages out.\n", "src/build.ts": "export async function build(dir: string) {\n    return [] as string[];\n}\n" } },
    { at: "40d 3h", message: "feat: front matter", files: { "src/markdown.ts": "export const render = (text: string) => text;\n" } },
    { at: "38d", message: "feat: layouts", files: { "src/layout.ts": "export const layout = (body: string) => body;\n" } },
    { at: "36d 5h", message: "fix: nav order", files: { "src/layout.ts": "export const layout = (body: string, nav: string[] = []) => body;\n" } },
    { at: "33d", message: "feat: watch and rebuild", files: { "src/watch.js": WATCH_BEFORE } },
    { at: "31d", message: "feat: feeds", branch: "feeds", files: { "src/feed.ts": "export const feed = (posts: string[]) => posts.join(\"\\n\");\n" } },
    { at: "30d 20h", message: "fix: UTC dates in feeds", branch: "feeds", files: { "src/feed.ts": "export const feed = (posts: string[]) => posts.sort().join(\"\\n\");\n" } },
    { at: "29d", message: "docs: layouts", files: { "docs/layouts.md": "# Layouts\n\nA layout wraps a page.\n" } },
    { at: "26d 4h", message: "feat: static files", files: { "src/static.ts": "export const copyStatic = () => {};\n" } },
    { at: "24d", message: "perf: parallel builds", branch: "parallel", files: { "src/build.ts": "export async function build(dir: string) {\n    return Promise.all([] as Promise<string>[]);\n}\n" } },
    { at: "23d 6h", message: "fix: one bad page is ok", branch: "parallel", files: { "src/build.ts": "export async function build(dir: string) {\n    return (await Promise.allSettled([] as Promise<string>[])).flatMap((r) => (r.status === \"fulfilled\" ? [r.value] : []));\n}\n" } },
    { at: "21d", message: "feat: highlight code", files: { "src/highlight.ts": "export const highlight = (code: string) => code;\n" } },
    { at: "18d 2h", message: "fix: accented anchors", files: { "src/markdown.ts": "export const render = (text: string) => text.normalize(\"NFC\");\n" } },
    { at: "15d", message: "feat: drafts", branch: "drafts", files: { "src/drafts.ts": "export const isDraft = (front: { draft?: boolean }) => front.draft === true;\n" } },
    { at: "14d 9h", message: "test: drafts", branch: "drafts", files: { "test/drafts.test.ts": "// drafts are left out\n" } },
    { at: "12d", message: "chore: update deps", files: { "package.json": "{\n  \"name\": \"lantern\",\n  \"version\": \"0.4.0\"\n}\n" } },
    { at: "9d 3h", message: "feat: sized images", files: { "src/images.ts": "export const sized = (src: string) => src;\n" } },
    { at: "7d", message: "fix: sitemap repeats", files: { "src/sitemap.ts": "export const sitemap = (pages: string[]) => [...new Set(pages)];\n" } },
    { at: "5d 6h", message: "feat: live reload", branch: "reload", files: { "src/reload.ts": "export const reload = (pages: string[]) => pages;\n" } },
    { at: "4d 22h", message: "fix: one build", branch: "reload", files: { "src/watch.js": WATCH_AFTER } },
    { at: "3d", message: "docs: live reload", files: { "docs/reload.md": "# Live reload\n\nOpen pages reload after each build.\n" } },
    { at: "1d 4h", message: "chore: release 0.5.0", files: { "package.json": "{\n  \"name\": \"lantern\",\n  \"version\": \"0.5.0\"\n}\n" } },
    { at: "2h", message: "fix: titles", files: { "src/layout.ts": "export const layout = (body: string, nav: string[] = [], title = \"\") => body;\n" } },
];

/** lantern as a git repository with its history, the same commits on every stage */
export function writeLantern(home: string): void {
    const dir = path.join(home, "lantern");
    fs.mkdirSync(dir, { recursive: true });
    const git = (at: string | null, ...args: string[]) => {
        const date = at ? `${Math.floor(ago(at) / 1000)} -0800` : undefined;
        execFileSync("git", args, {
            cwd: dir,
            stdio: "ignore",
            env: {
                PATH: process.env.PATH,
                HOME: home,
                GIT_CONFIG_NOSYSTEM: "1",
                GIT_AUTHOR_NAME: "pxlkt",
                GIT_AUTHOR_EMAIL: "pxlkt@example.com",
                GIT_COMMITTER_NAME: "pxlkt",
                GIT_COMMITTER_EMAIL: "pxlkt@example.com",
                ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
            },
        });
    };
    git(null, "init", "--quiet", "--initial-branch=main");
    // the store's split shows about 37 columns a side: a short command, and
    // messages short enough that a line of the graph fits
    git(null, "config", "alias.lg", "log --graph --oneline");
    let i = 0;
    while (i < HISTORY.length) {
        const branch = HISTORY[i]!.branch;
        if (branch) git(null, "checkout", "--quiet", "-b", branch);
        let last = HISTORY[i]!;
        for (; i < HISTORY.length && HISTORY[i]!.branch === branch; i++) {
            last = HISTORY[i]!;
            for (const [file, text] of Object.entries(last.files)) {
                fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
                fs.writeFileSync(path.join(dir, file), text);
            }
            git(last.at, "add", "--all");
            git(last.at, "commit", "--quiet", "-m", last.message);
        }
        if (branch) {
            git(null, "checkout", "--quiet", "main");
            git(last.at, "merge", "--quiet", "--no-ff", branch, "-m", `Merge branch '${branch}'`);
        }
    }
}

// ── a Minecraft server's log, with made-up players ──

export const PLAYERS = ["pxlkt", "Fenwick", "Marrowby", "KatPilot", "Shade_Otter", "Bramblecap"];

export function minecraftLog(): string {
    const lines: string[] = [];
    let t = 6 * 3600 + 2 * 60;
    const say = (text: string, step = 7) => {
        t += step;
        const at = [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map((n) => String(n).padStart(2, "0")).join(":");
        lines.push(`[${at}] [Server thread/INFO]: ${text}`);
    };
    say("Starting minecraft server version 1.21.4", 0);
    say("Loading properties", 1);
    say("Default game type: SURVIVAL", 0);
    say("Preparing level \"world\"", 1);
    say("Preparing spawn area: 0%", 2);
    say("Preparing spawn area: 51%", 1);
    say("Time elapsed: 3104 ms", 1);
    say("Done (4.122s)! For help, type \"help\"", 0);
    const joins: Array<[string, string]> = [
        ["Fenwick", "joined the game"],
        ["<Fenwick> morning! anyone up for the nether trip?", ""],
        ["KatPilot", "joined the game"],
        ["<KatPilot> give me 5, fixing the farm", ""],
        ["Marrowby", "joined the game"],
        ["Marrowby has made the advancement [Hot Stuff]", ""],
        ["<Marrowby> found a bastion past the lava lake", ""],
        ["Shade_Otter", "joined the game"],
        ["Fenwick has made the advancement [We Need to Go Deeper]", ""],
        ["<Shade_Otter> bringing the golden carrots", ""],
        ["KatPilot left the game", ""],
        ["Bramblecap", "joined the game"],
        ["<Bramblecap> who built the bridge?? it's huge", ""],
        ["<Fenwick> that was pxlkt", ""],
        ["pxlkt", "joined the game"],
        ["<pxlkt> server restarts at 04:00 tonight, save your builds", ""],
        ["Shade_Otter was slain by Piglin Brute", ""],
        ["<Shade_Otter> my carrots :(", ""],
        ["KatPilot", "joined the game"],
        ["Marrowby has made the advancement [Those Were the Days]", ""],
        ["Saving the game (this may take a moment!)", ""],
        ["Saved the game", ""],
    ];
    for (const [who, what] of joins) say(what ? `${who} ${what}` : who, 23);
    return `${lines.join("\n")}\n`;
}

// ── tabs ──

/** each session's id, as the tab bar's items are valued by them */
export const TABS = { lantern: "s_lantern", lanternRight: "s_lanternright", top: "s_top", minecraft: "s_minecraft", notes: "s_notes" } as const;

export function tabsFile(home: string) {
    return {
        layout: "vertical",
        activeTabId: TABS.lantern,
        tabs: [
            { id: TABS.lantern, label: "lantern", named: true, cwd: path.join(home, "lantern"), split: { direction: "right", session: { id: TABS.lanternRight, cwd: path.join(home, "lantern") } } },
            { id: TABS.top, label: "Tab 2", cwd: home },
            { id: TABS.minecraft, label: "minecraft", named: true, cwd: path.join(home, "servers/minecraft") },
            { id: TABS.notes, label: "notes", named: true, cwd: path.join(home, "notes") },
        ],
    };
}

export const NOTES = `# this week

- [x] move the photo backup to the new disk
- [x] lantern 0.5.0
- [ ] the router's firmware
- [ ] ask Fenwick about the nether hub
- [ ] Jellyfin keeps losing subtitles?
`;

// ── saved commands, and how each last ran ──

interface Saved {
    id: string;
    label: string;
    command: string;
    run: { ago: string; took: number; exitCode: number; output: string };
}

export const SAVED: Saved[] = [
    {
        id: "cmd_deploy",
        label: "Deploy site",
        command: "bun run deploy",
        run: { ago: "59m", took: 9_400, exitCode: 0, output: "✓ Built 214 pages in 6.1s\n✓ Uploaded 38 changed files\nDeployed to lantern.example.com" },
    },
    {
        id: "cmd_photos",
        label: "Back up photos",
        command: "rsync -a ~/Pictures/ /mnt/t7/Pictures/",
        run: { ago: "7h", took: 84_000, exitCode: 0, output: "sent 1.42G bytes  received 18.2K bytes  16.0M bytes/sec\ntotal size is 48.20G  speedup is 33.94" },
    },
    {
        id: "cmd_update",
        label: "Update packages",
        command: "sudo pacman -Syu --noconfirm",
        run: { ago: "1d 2h", took: 41_000, exitCode: 1, output: "error: failed retrieving file 'linux-7.3.7.arch1-1-x86_64.pkg.tar.zst' from mirror.example.org : Operation too slow\nerror: failed to commit transaction (failed to retrieve some files)" },
    },
    {
        id: "cmd_jellyfin",
        label: "Restart Jellyfin",
        command: "systemctl --user restart jellyfin",
        run: { ago: "3d 5h", took: 1_200, exitCode: 0, output: "" },
    },
    {
        id: "cmd_minecraft",
        label: "Back up the world",
        command: "tar -czf ~/backups/world-$(date +%F).tar.gz -C ~/servers/minecraft world",
        run: { ago: "5d", took: 22_000, exitCode: 0, output: "" },
    },
];

/** the saved commands as every computer shares them, by id, in order */
export function sharedCommands() {
    return Object.fromEntries(SAVED.map((saved, place) => [saved.id, { label: saved.label, command: saved.command, place }]));
}

/** this computer's saved-commands.json: a copy of the list, and how each last ran here */
export function savedCommandsFile() {
    return {
        version: 1,
        commands: SAVED.map(({ id, label, command }) => ({ id, label, command })),
        shared: true,
        lastRuns: Object.fromEntries(SAVED.map((saved) => {
            const startedAt = ago(saved.run.ago);
            const run = { state: "exited", startedAt, endedAt: startedAt + saved.run.took, exitCode: saved.run.exitCode };
            return [saved.id, saved.run.output ? { ...run, output: saved.run.output } : run];
        })),
        running: [],
    };
}
