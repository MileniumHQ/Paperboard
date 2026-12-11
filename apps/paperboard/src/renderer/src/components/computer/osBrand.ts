// How the shell names a computer's system from the identity its daemon
// reports (apps/daemon/src/system/identity.ts names every layer; this file
// only maps the ids it sends to a brand).
import type { ComputerInfo } from "../../lib/shell";
import { t } from "../../../../shared/lang";

interface Brand {
    name: string;
}

// keyed by os-release ID, or by the ids identity.ts gives flavors, machines and operators
// strings: brand names
const BRANDS: Record<string, Brand> = {
    macos: { name: "macOS" },
    windows: { name: "Windows" },
    "windows-server": { name: "Windows Server" },

    ubuntu: { name: "Ubuntu" },
    debian: { name: "Debian" },
    fedora: { name: "Fedora" },
    linuxmint: { name: "Linux Mint" },
    zorin: { name: "Zorin OS" },
    pop: { name: "Pop!_OS" },
    elementary: { name: "elementary OS" },
    neon: { name: "KDE neon" },
    kali: { name: "Kali Linux" },
    parrot: { name: "Parrot OS" },
    deepin: { name: "deepin" },
    vanilla: { name: "Vanilla OS" },
    pika: { name: "PikaOS" },
    anduinos: { name: "AnduinOS" },
    steamos: { name: "SteamOS" },
    nixos: { name: "NixOS" },
    "opensuse-tumbleweed": { name: "openSUSE Tumbleweed" },
    "opensuse-leap": { name: "openSUSE Leap" },
    "opensuse-microos": { name: "openSUSE MicroOS" },
    rocky: { name: "Rocky Linux" },
    rhel: { name: "Red Hat Enterprise Linux" },
    centos: { name: "CentOS Stream" },
    almalinux: { name: "AlmaLinux" },
    ol: { name: "Oracle Linux" },
    amzn: { name: "Amazon Linux" },
    alpine: { name: "Alpine Linux" },
    solus: { name: "Solus" },
    "fedora-asahi-remix": { name: "Fedora Asahi Remix" },
    nobara: { name: "Nobara" },
    bazzite: { name: "Bazzite" },
    bluefin: { name: "Bluefin" },
    aurora: { name: "Aurora" },
    ultramarine: { name: "Ultramarine" },
    "clear-linux-os": { name: "Clear Linux" },
    slackware: { name: "Slackware" },
    haos: { name: "Home Assistant OS" },
    raspbian: { name: "Raspberry Pi OS" },

    arch: { name: "Arch Linux" },
    cachyos: { name: "CachyOS" },
    endeavouros: { name: "EndeavourOS" },
    garuda: { name: "Garuda Linux" },
    artix: { name: "Artix Linux" },
    manjaro: { name: "Manjaro" },
    chimera: { name: "Chimera Linux" },
    gentoo: { name: "Gentoo" },
    void: { name: "Void Linux" },

    // flavors: what is built on the distro
    omarchy: { name: "Omarchy" },
    raspberrypi: { name: "Raspberry Pi OS" },
    proxmox: { name: "Proxmox VE" },
    truenas: { name: "TrueNAS" },
    unraid: { name: "Unraid" },
    synology: { name: "Synology DSM" },

    // machines that are the computer people think of
    chromeos: { name: "ChromeOS" },
    wsl: { name: "WSL" },

    // agents operating the computer
    "claude-duet": { name: "Claude Duet" },
    "claude-code": { name: "Claude Code" },
    "grok-bot": { name: "Grok Bot" },
};

interface Part {
    id: string;
    name: string;
    version?: string;
}

const named = (part: Part) => (part.version ? `${part.name} ${part.version}` : part.name);

/** The OS as the person knows it: "Ubuntu 24.04", "Arch Linux", "macOS 26". */
function osName(comp: ComputerInfo): string {
    const id = (comp.distroId || comp.os || "").toLowerCase();
    const brand = BRANDS[id];
    let version = comp.osVersion?.trim() || "";
    if (id === "macos" || comp.os === "darwin") {
        // The daemon sends the macOS major for Darwin 20 and later
        // (macosVersionFromDarwin) and the raw Darwin release before that,
        // which was macOS 10.x.
        const darwin = parseInt(version.split(".")[0], 10);
        if (version.includes(".") && darwin >= 4 && darwin < 20) version = `10.${darwin - 4}`;
        return version ? `macOS ${version}` : "macOS";
    }
    if (comp.os === "windows" || comp.os === "win32") {
        return named({ id, name: brand?.name ?? "Windows", version });
    }
    if (brand) return version ? `${brand.name} ${version}` : brand.name;
    // a distro with no brand here: its own PRETTY_NAME already carries its version
    if (comp.distroName) return comp.distroName;
    // strings: brand name
    return comp.os === "linux" ? (version ? `Linux ${version}` : "Linux") : comp.os || t("computerFacts.unknownOs");
}

const ARCH_NAMES: Record<string, string> = { x64: "x86-64", arm64: "ARM64", arm: "ARM", ia32: "x86", riscv64: "RISC-V 64", ppc64: "PowerPC 64", s390x: "IBM Z" };

/** The rows of a computer's System section, top to bottom; a layer the daemon didn't detect has none. */
export function computerFacts(comp: ComputerInfo): { title: string; value: string }[] {
    const rows: { title: string; value: string }[] = [];
    if (comp.operator) rows.push({ title: t("computerFacts.operatedBy"), value: named(comp.operator) });
    if (comp.flavor) rows.push({ title: t("computerFacts.system"), value: named(comp.flavor) });
    const isLinux = comp.os === "linux";
    // a distro's PRETTY_NAME is its full name ("Debian GNU/Linux 12 (bookworm)"); macOS adds its name to the version
    const os = isLinux && comp.distroName
        ? comp.distroName
        : comp.os === "macos" && comp.distroName && comp.distroName !== "macOS"
          ? `${comp.distroName} ${comp.osVersion ?? ""}`.trim()
          : osName(comp);
    if (comp.os) rows.push({ title: t("computerFacts.os"), value: os });
    if (comp.machine) rows.push({ title: t("computerFacts.runsIn"), value: named(comp.machine) });
    if (comp.board) rows.push({ title: t("computerFacts.motherboard"), value: comp.board });
    if (comp.arch) rows.push({ title: t("computerFacts.architecture"), value: ARCH_NAMES[comp.arch] ?? comp.arch });
    return rows;
}
