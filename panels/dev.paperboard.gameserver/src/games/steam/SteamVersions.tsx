import { createSignal, Show, type JSX } from "solid-js";
import {
    PaperBadge,
    createRead,
    PaperButton,
    PaperCard,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperLoader,
    PaperPageHeader,
    PaperTable,
    PaperText,
} from "@mileniumhq/paperui";
import InstallNotices from "../../components/InstallNotices";
import InstallProgressModal from "../../components/InstallProgressModal";
import { useServer } from "../../lib/server";
import { errorMessage } from "../../lib/failure";
import { createSteamInstall, type SteamInstallInfo, type SteamUpdateStatus } from "./installRows";
import { t } from "../../lang";

/**
 * Versions for a Steam dedicated server: Steam serves one current build, so
 * the tab shows what is installed, asks Steam whether it is the newest, and
 * updates it in place.
 */
export default function SteamVersions(props: { name: string }) {
    const { calls, serverStatus, serverVersion, onChanged } = useServer();
    const [installOpen, setInstallOpen] = createSignal(false);
    const install = createSteamInstall();
    const read = createRead((): Promise<SteamInstallInfo> => calls.steamInfo(), { changed: onChanged, message: errorMessage });
    const info = read.value;
    const loadFailed = () => !read.loading() && !!read.error();
    // asked again once another version is installed; a check waits behind a download in progress, and asks Steam over the network
    const latest = createRead((): Promise<SteamUpdateStatus> => calls.steamLatest(), { source: () => [serverVersion()], message: errorMessage });
    const checking = latest.loading;
    // a failed check knows nothing of the newest build
    const status = () => (latest.error() ? undefined : latest.value());
    // checking again reads the install again too, when it could not be read
    const check = () => {
        if (loadFailed()) void read.reload();
        return latest.reload();
    };

    /** what the install says, once it is read; until then it is being read, or could not be */
    const installed = (fact: (read: SteamInstallInfo) => JSX.Element) => (
        <Show when={info()} fallback={loadFailed() ? t("games.steam.versions.notRead") : <PaperLoader loaderStatus="indeterminate" size="small" label={t("games.steam.versions.reading")} />}>
            {(read) => fact(read())}
        </Show>
    );

    const canUpdate = () => serverStatus() === "offline" && info()?.host.supported === true && !install.running();
    const update = async () => {
        setInstallOpen(true);
        const ok = await install.run();
        await read.reload();
        if (ok) {
            setInstallOpen(false);
            await check();
        }
    };

    return (
        <>
            <PaperPageHeader icon="update" title={t("games.shared.tabs.updates")} />

            <InstallNotices game={props.name} stopFor={t("games.steam.versions.stopFor")} host={info()?.host ?? null} />

            <Show when={read.error()}>
                {(err) => (
                    <PaperError
                        title={t("games.steam.versions.readFailed", { name: props.name })}
                        error={err()}
                        action={{ label: t("games.shared.tryAgain"), disabled: read.loading(), onClick: () => void read.reload() }}
                    />
                )}
            </Show>
            <Show when={latest.error()}>
                {(err) => <PaperError title={t("games.steam.versions.checkFailed", { name: props.name })} error={err()} action={{ label: t("games.shared.tryAgain"), disabled: checking(), onClick: () => void check() }} />}
            </Show>

            <PaperCard>
                <PaperFlex direction="column" gap="half" padding="full">
                    <PaperText size={3} weight={700}>{t("games.steam.versions.serverTitle", { name: props.name })}</PaperText>
                    <PaperText preset="body" color="text-subtle">
                        {t("games.steam.versions.about")}
                    </PaperText>
                    <PaperTable>
                        <tbody>
                            <tr>
                                <th>{t("games.steam.versions.version")}</th>
                                <td>{installed((read) => read.version ?? t("games.steam.versions.shownAfterStart"))}</td>
                            </tr>
                            <tr>
                                <th>{t("games.steam.versions.steamBuild")}</th>
                                <td>{installed((read) => read.build ?? t("games.steam.versions.notInstalled"))}</td>
                            </tr>
                            <tr>
                                <th>{t("games.steam.versions.latestBuild")}</th>
                                <td>
                                    <Show when={!checking()} fallback={<PaperLoader loaderStatus="indeterminate" size="small" label={t("games.steam.versions.checkingSteam")} />}>
                                        {status()?.latest ?? t("games.steam.versions.notChecked")}
                                    </Show>
                                </td>
                            </tr>
                            <tr>
                                <th>{t("games.steam.versions.status")}</th>
                                <td>
                                    <Show when={status() && !checking()} fallback={t("games.steam.versions.notChecked")}>
                                        <Show when={status()!.installed === null} fallback={
                                            <Show when={status()!.updateAvailable} fallback={<PaperBadge variant="success" icon="check_circle">{t("games.steam.versions.upToDate")}</PaperBadge>}>
                                                <PaperBadge variant="warning" icon="update">{t("games.steam.versions.updateAvailable")}</PaperBadge>
                                            </Show>
                                        }>
                                            {t("games.steam.versions.notInstalled")}
                                        </Show>
                                    </Show>
                                </td>
                            </tr>
                        </tbody>
                    </PaperTable>
                </PaperFlex>
            </PaperCard>

            <PaperFlex direction="row" justify="flex-end" gap="full" fullWidth>
                <PaperButton variant="outline" disabled={checking() || install.running()} onClick={() => void check()}>
                    <PaperIcon>refresh</PaperIcon>
                    {checking() ? t("games.steam.versions.checking") : t("games.steam.versions.checkForUpdates")}
                </PaperButton>
                <PaperButton variant="success" disabled={!canUpdate()} onClick={() => void update()}>
                    <PaperIcon>update</PaperIcon>
                    {t("games.steam.versions.update", { name: props.name })}
                </PaperButton>
            </PaperFlex>

            <InstallProgressModal
                open={installOpen()}
                rows={install.rows(props.name)}
                failure={install.error() ? { title: t("games.steam.versions.updateFailed", { name: props.name }), message: install.error() } : undefined}
                onDismiss={() => { setInstallOpen(false); install.reset(); }}
            />
        </>
    );
}
