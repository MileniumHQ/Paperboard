import { createSignal, onMount, Show, type JSX } from "solid-js";
import { PaperButton, PaperCenteredInterface, PaperEmptyState, PaperError, PaperModal, PaperText, PaperWizard, PaperWizardStep, formatBytes } from "@mileniumhq/paperui";
import InstallStepView, { createWizardInstall } from "../../components/InstallStepView";
import { UnsupportedHost } from "../../components/InstallNotices";
import { useServer } from "../../lib/server";
import { errorMessage } from "../../lib/failure";
import { createSteamInstall, type SteamInstallInfo } from "./installRows";
import InstallLoaders from "../../components/InstallLoaders";
import { t } from "../../lang";

function InstallStep(props: { name: string }) {
    const { calls, installProgress } = useServer();
    const install = createSteamInstall();
    const { run, wizard, disposed } = createWizardInstall(install.run);
    // what stops the download: a computer the game can't run on, or a check that failed (its words, with SteamCMD's output)
    const [blocked, setBlocked] = createSignal<{ failure?: { title: string; message: string }; host?: SteamInstallInfo["host"] } | null>(null);
    // the download's size, asked of Steam before it starts; the user says when it does
    const [size, setSize] = createSignal<number | null>(null);
    const [asking, setAsking] = createSignal(false);
    const [started, setStarted] = createSignal(false);
    const download = () => {
        setAsking(false);
        setStarted(true);
        void run();
    };

    /** a check that failed: the step says why, with what SteamCMD printed under Details, and offers Try again */
    const failed = (title: string, err: unknown) => {
        if (disposed()) return;
        setBlocked({ failure: { title, message: errorMessage(err) } });
    };

    // the host is checked first, so an unsupported computer is told why instead of downloading
    const check = async () => {
        setBlocked(null);
        let info: SteamInstallInfo;
        try {
            info = await calls.steamInfo();
        } catch (err) {
            failed(t("games.steam.setup.checkFailed", { name: props.name }), err);
            return;
        }
        if (disposed()) return;
        if (!info.host.supported) setBlocked({ host: info.host });
        else if (info.downloaded) {
            // setup left after the download opens at its next question, not at a second download
            install.finished();
            wizard?.setCanProceed(true);
            wizard?.setOptionsShown(true);
            if (wizard && !wizard.isLastStep()) wizard.nextStep();
        } else if (["preparing", "downloading", "verifying", "installing"].includes(installProgress()?.stage ?? "")) {
            // an install already running is followed, not asked about again
            download();
        } else {
            let bytes: number;
            try {
                bytes = await calls.steamSize();
            } catch (err) {
                failed(t("games.steam.setup.sizeFailed", { name: props.name }), err);
                return;
            }
            if (disposed()) return;
            setSize(bytes);
            setAsking(true);
        }
    };
    onMount(() => {
        wizard?.setOptionsShown(false);
        void check();
    });

    return (
        <Show
            when={!blocked()}
            fallback={
                <PaperCenteredInterface height="auto">
                    <UnsupportedHost game={props.name} host={blocked()!.host ?? null} />
                    <Show when={blocked()?.failure}>
                        {(failure) => <PaperError fill title={failure().title} error={failure().message} action={{ label: t("games.shared.tryAgain"), onClick: () => void check() }} />}
                    </Show>
                </PaperCenteredInterface>
            }
        >
            <Show
                when={started()}
                fallback={
                    <PaperCenteredInterface height="auto">
                        <Show
                            when={size()}
                            fallback={<InstallLoaders items={[{ label: t("games.steam.setup.checkingSize", { name: props.name }), done: "", percent: () => 0, status: () => "indeterminate" }]} />}
                        >
                            {(bytes) => (
                                <PaperEmptyState icon="download" title={t("games.steam.setup.notDownloaded", { name: props.name })} description={t("games.steam.setup.serverSize", { size: formatBytes(bytes()) })}>
                                    <PaperButton onClick={() => setAsking(true)}>{t("common.download")}</PaperButton>
                                </PaperEmptyState>
                            )}
                        </Show>
                    </PaperCenteredInterface>
                }
            >
                <InstallStepView rows={install.rows(props.name)} error={install.error()} onRetry={() => void run()} />
            </Show>
            <PaperModal
                open={asking()}
                onClose={() => setAsking(false)}
                title={t("games.steam.setup.downloadTitle", { name: props.name })}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setAsking(false)}>{t("common.cancel")}</PaperButton>
                        <PaperButton onClick={download}>{t("games.steam.setup.downloadSize", { size: formatBytes(size() ?? 0) })}</PaperButton>
                    </>
                }
            >
                <PaperText preset="body">
                    {t("games.steam.setup.downloadBody", { name: props.name, size: formatBytes(size() ?? 0) })}
                </PaperText>
            </PaperModal>
        </Show>
    );
}

/**
 * Setup for a game whose dedicated server comes from Steam: the download
 * starts once the user has seen its size and said so. Steam always serves the current build, so there is no
 * version to pick. A game can follow it with its own steps (`steps`, each a
 * PaperWizardStep from index 1, the first with `hideBack` since the download
 * is done), and `save` keeps what they asked once Finish Setup is pressed;
 * setup only finishes when that saved.
 */
export default function SteamSetup(props: {
    name: string;
    steps?: JSX.Element;
    save?: () => Promise<boolean>;
    onComplete(): void;
}) {
    const finish = async () => {
        if (!props.save || (await props.save())) props.onComplete();
    };
    return (
        <PaperWizard showProgress={false} finishLabel={t("games.shared.finishSetup")} finishVariant="success" onComplete={() => void finish()}>
            <PaperWizardStep name={t("common.install")} index={0}>
                <InstallStep name={props.name} />
            </PaperWizardStep>
            {props.steps}
        </PaperWizard>
    );
}
