import { createSignal, Show } from "solid-js";
import { createRead, PaperButton, PaperCard, PaperFlex, PaperIcon, PaperModal, PaperPageHeader, PaperQuote, PaperText } from "@mileniumhq/paperui";
import InstallNotices from "../../components/InstallNotices";
import InstallProgressModal from "../../components/InstallProgressModal";
import { errorMessage } from "../../lib/failure";
import { useServer } from "../../lib/server";
import { createDownloadInstall } from "./installRows";
import ReleaseSelector from "./ReleaseSelector";
import { softwareOf, type DownloadGame } from "./types";
import { t } from "../../lang";

/** what installing the picked release does to the server: the first install, the same release again, a newer one or an older one */
type Change = "install" | "reinstall" | "update" | "switch";

/** the words of each change: its button, the question that confirms it, the confirming button and its failure */
const action = (change: Change, name: string, version: string): { icon: string; button: string; title: string; confirm: string; failed: string } => {
    switch (change) {
        case "install": return { icon: "download", button: t("games.download.versions.install.button", { name, version }), title: t("games.download.versions.install.title", { name, version }), confirm: t("games.download.versions.install.confirm"), failed: t("games.download.versions.install.failed") };
        case "reinstall": return { icon: "build", button: t("games.download.versions.reinstall.button", { name, version }), title: t("games.download.versions.reinstall.title", { name, version }), confirm: t("games.download.versions.reinstall.confirm"), failed: t("games.download.versions.reinstall.failed") };
        case "update": return { icon: "update", button: t("games.download.versions.update.button", { name, version }), title: t("games.download.versions.update.title", { name, version }), confirm: t("games.download.versions.update.confirm"), failed: t("games.download.versions.update.failed") };
        case "switch": return { icon: "swap_vert", button: t("games.download.versions.switch.button", { name, version }), title: t("games.download.versions.switch.title", { name, version }), confirm: t("games.download.versions.switch.confirm"), failed: t("games.download.versions.switch.failed") };
    }
};

/**
 * Versions for a game Paperboard downloads from its publisher: the release
 * installed, and the server software's releases to reinstall, update or
 * switch to. A server keeps the software it was made with.
 */
export function downloadVersions<S extends string>(game: DownloadGame<S>) {
    return function DownloadVersions() {
        const server = useServer();
        const { serverStatus, onChanged } = server;
        const status = createRead(() => game.status(server), { source: serverStatus, changed: onChanged, message: errorMessage });
        const loadFailure = () => {
            const error = status.error();
            return error === null ? undefined : { title: t("games.download.checkFailed", { game: game.name }), error, retry: () => void status.reload(), retrying: status.loading() };
        };
        const software = () => softwareOf(game, status.value()?.software ?? game.software[0]!.id);
        const host = () => status.value()?.hosts[software().id] ?? null;
        const installed = () => status.value()?.installed ?? null;
        const [picked, setPicked] = createSignal<string | null>(null);
        // the installed release while it's still offered; past it, the newest, as an update
        const offered = () => {
            const from = installed();
            return from !== null && software().releases.some((r) => r.version === from) ? from : null;
        };
        const selected = () => picked() ?? offered() ?? software().releases[0]!.version;
        const change = (): Change => {
            const from = installed();
            if (from === null) return "install";
            if (from === selected()) return "reinstall";
            const at = (version: string) => software().releases.findIndex((r) => r.version === version);
            // releases are newest first; one no longer offered is older than every one that is
            return at(from) === -1 || at(selected()) < at(from) ? "update" : "switch";
        };
        const [confirmOpen, setConfirmOpen] = createSignal(false);
        const [installOpen, setInstallOpen] = createSignal(false);
        const install = createDownloadInstall(game);
        const canInstall = () => serverStatus() === "offline" && host()?.supported === true && !install.running();
        const name = () => software().name;

        const run = async () => {
            setConfirmOpen(false);
            setInstallOpen(true);
            const ok = await install.run(software().id, selected());
            await status.reload();
            if (ok) {
                setPicked(null);
                setInstallOpen(false);
            }
        };

        return (
            <>
                <PaperPageHeader icon="deployed_code" title={t("games.shared.tabs.versions")} />

                <InstallNotices game={name()} stopFor={t("games.download.versions.stopFor")} loadFailure={loadFailure()} host={host()} />

                <PaperCard>
                    <PaperFlex direction="column" gap="half" padding="full">
                        <PaperFlex direction="row" justify="space-between" align="center" fullWidth wrap>
                            <PaperText size={3} weight={700}>{t("games.download.versions.version", { name: name() })}</PaperText>
                            <PaperText size={2} color="text-subtle">{installed() ? t("games.download.versions.installed", { release: `${name()} ${installed()}` }) : t("games.download.versions.installedNone")}</PaperText>
                        </PaperFlex>
                        <ReleaseSelector software={software()} value={selected()} onChange={setPicked} />
                    </PaperFlex>
                </PaperCard>

                <PaperFlex direction="row" justify="flex-end" fullWidth>
                    <PaperButton variant="success" disabled={!canInstall() || !status.value()} onClick={() => setConfirmOpen(true)}>
                        <PaperIcon>{action(change(), name(), selected()).icon}</PaperIcon>
                        {action(change(), name(), selected()).button}
                    </PaperButton>
                </PaperFlex>

                <PaperModal
                    open={confirmOpen()}
                    onClose={() => setConfirmOpen(false)}
                    title={action(change(), name(), selected()).title}
                    size="small"
                    footer={
                        <>
                            <PaperButton variant="text" onClick={() => setConfirmOpen(false)}>{t("common.cancel")}</PaperButton>
                            <PaperButton variant={change() === "switch" ? "danger" : "success"} onClick={() => void run()}>
                                {action(change(), name(), selected()).confirm}
                            </PaperButton>
                        </>
                    }
                >
                    <PaperFlex direction="column" gap="half">
                        <PaperText preset="body">
                            {change() === "reinstall"
                                ? t("games.download.versions.reinstallBody", { name: name(), version: selected(), keeps: game.keeps })
                                : t("games.download.versions.changeBody", { name: name(), version: selected(), keeps: game.keeps })}
                        </PaperText>
                        <Show when={change() === "update" || change() === "switch"}>
                            <PaperQuote variant="warning" icon="warning" title={t("games.download.versions.backUpFirst")}>
                                {game.backUp}
                            </PaperQuote>
                        </Show>
                    </PaperFlex>
                </PaperModal>

                <InstallProgressModal
                    open={installOpen()}
                    rows={install.rows(software().id, selected())}
                    failure={install.error() ? { title: action(change(), name(), selected()).failed, message: install.error() } : undefined}
                    onDismiss={() => { setInstallOpen(false); install.reset(); }}
                />
            </>
        );
    };
}
