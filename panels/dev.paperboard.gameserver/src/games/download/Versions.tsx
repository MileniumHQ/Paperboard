import { createSignal, Show } from "solid-js";
import { createRead, PaperButton, PaperCard, PaperFlex, PaperIcon, PaperModal, PaperPageHeader, PaperQuote, PaperText } from "@mileniumhq/paperui";
import InstallNotices from "../../components/InstallNotices";
import InstallProgressModal from "../../components/InstallProgressModal";
import { errorMessage } from "../../lib/failure";
import { useServer } from "../../lib/server";
import { createDownloadInstall } from "./installRows";
import ReleaseSelector from "./ReleaseSelector";
import { softwareOf, type DownloadGame } from "./types";

/** what installing the picked release does to the server: the first install, the same release again, a newer one or an older one */
type Change = "install" | "reinstall" | "update" | "switch";

const ACTION: Record<Change, { icon: string; verb: string; failed: string }> = {
    install: { icon: "download", verb: "Install", failed: "Install failed" },
    reinstall: { icon: "build", verb: "Reinstall", failed: "Reinstall failed" },
    update: { icon: "update", verb: "Update to", failed: "Update failed" },
    switch: { icon: "swap_vert", verb: "Switch to", failed: "Switch failed" },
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
            return error === null ? undefined : { title: `Couldn't check ${game.name}`, error, retry: () => void status.reload(), retrying: status.loading() };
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
                <PaperPageHeader icon="deployed_code" title="Versions" />

                <InstallNotices game={name()} stopFor="reinstall or change its version" loadFailure={loadFailure()} host={host()} />

                <PaperCard>
                    <PaperFlex direction="column" gap="half" padding="full">
                        <PaperFlex direction="row" justify="space-between" align="center" fullWidth wrap>
                            <PaperText size={3} weight={700}>{name()} version</PaperText>
                            <PaperText size={2} color="text-subtle">Installed: {installed() ? `${name()} ${installed()}` : "none"}</PaperText>
                        </PaperFlex>
                        <ReleaseSelector software={software()} value={selected()} onChange={setPicked} />
                    </PaperFlex>
                </PaperCard>

                <PaperFlex direction="row" justify="flex-end" fullWidth>
                    <PaperButton variant="success" disabled={!canInstall() || !status.value()} onClick={() => setConfirmOpen(true)}>
                        <PaperIcon>{ACTION[change()].icon}</PaperIcon>
                        {ACTION[change()].verb} {name()} {selected()}
                    </PaperButton>
                </PaperFlex>

                <PaperModal
                    open={confirmOpen()}
                    onClose={() => setConfirmOpen(false)}
                    title={`${ACTION[change()].verb} ${name()} ${selected()}?`}
                    size="small"
                    footer={
                        <>
                            <PaperButton variant="text" onClick={() => setConfirmOpen(false)}>Cancel</PaperButton>
                            <PaperButton variant={change() === "switch" ? "danger" : "success"} onClick={() => void run()}>
                                {change() === "switch" ? "Switch anyway" : ACTION[change()].verb.replace(/ to$/, "")}
                            </PaperButton>
                        </>
                    }
                >
                    <PaperFlex direction="column" gap="half">
                        <PaperText preset="body">
                            {change() === "reinstall"
                                ? `This downloads ${name()} ${selected()} again and replaces the server's program files. ${game.keeps} are kept.`
                                : `This replaces the server's program files with ${name()} ${selected()}. ${game.keeps} are kept, and if the install fails the server stays as it was.`}
                        </PaperText>
                        <Show when={change() === "update" || change() === "switch"}>
                            <PaperQuote variant="warning" icon="warning" title="Back up first">
                                {game.backUp}
                            </PaperQuote>
                        </Show>
                    </PaperFlex>
                </PaperModal>

                <InstallProgressModal
                    open={installOpen()}
                    rows={install.rows(software().id, selected())}
                    failure={install.error() ? { title: ACTION[change()].failed, message: install.error() } : undefined}
                    onDismiss={() => { setInstallOpen(false); install.reset(); }}
                />
            </>
        );
    };
}
