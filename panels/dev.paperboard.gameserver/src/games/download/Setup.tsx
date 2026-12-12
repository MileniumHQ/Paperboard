import { createEffect, createSignal, For, on, onMount, Show } from "solid-js";
import {
    createRead,
    PaperButton,
    PaperCenteredInterface,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperSelector,
    PaperSelectorItem,
    PaperText,
    PaperWizard,
    PaperWizardStep,
    type Read,
} from "@mileniumhq/paperui";
import InstallStepView, { createWizardInstall } from "../../components/InstallStepView";
import type { InstallLoaderItem } from "../../components/InstallLoaders";
import { UnsupportedHost } from "../../components/InstallNotices";
import { errorMessage } from "../../lib/failure";
import { useServer } from "../../lib/server";
import { createDownloadInstall } from "./installRows";
import ReleaseSelector from "./ReleaseSelector";
import { softwareOf, type DownloadGame, type DownloadStatus } from "./types";
import { t } from "../../lang";

/**
 * Setup for a game Paperboard downloads from its publisher. A game with a
 * choice of software or release asks for it; one with none checks the
 * computer first. Either way the install starts as its step opens, and a
 * server that has the game already is done.
 */
export function downloadSetup<S extends string>(game: DownloadGame<S>) {
    const choosesSoftware = game.software.length > 1;
    const chooses = choosesSoftware || game.software.some((s) => s.releases.length > 1);
    const versionIndex = choosesSoftware ? 1 : 0;
    const installIndex = chooses ? versionIndex + 1 : 0;

    function InstallStep(props: { software: S; version: string; status: Read<DownloadStatus<S>> }) {
        const install = createDownloadInstall(game);
        const { run, wizard } = createWizardInstall(() => install.run(props.software, props.version));
        const [started, setStarted] = createSignal(false);
        const download = () => {
            setStarted(true);
            void run();
        };

        onMount(() => {
            if (chooses) download();
            else wizard?.setOptionsShown(false);
        });
        // with nothing to choose, the check decides: a computer that runs the game downloads it, or follows the install already running
        if (!chooses) {
            createEffect(
                on(
                    () => props.status.value(),
                    (status) => {
                        if (!status || started() || !status.hosts[props.software].supported) return;
                        if (!status.installed) return download();
                        // setup opened again after its download goes on, not to a second download
                        install.finished();
                        wizard?.setCanProceed(true);
                        wizard?.setOptionsShown(true);
                    },
                ),
            );
        }

        const checking: InstallLoaderItem = { label: t("games.download.setup.checking", { game: game.name }), done: "", percent: () => 0, status: () => "indeterminate" };
        const rows = () => {
            if (chooses || started()) return install.rows(props.software, props.version);
            const status = props.status.value();
            if (status?.installed) return install.rows(props.software, status.installed);
            return status || props.status.error() ? [] : [checking];
        };
        return (
            <InstallStepView
                rows={rows()}
                error={install.error()}
                onRetry={() => void run()}
                actions={chooses ? <PaperButton onClick={() => { install.reset(); wizard?.setCurrentStep(versionIndex); }}>{t("games.download.setup.changeVersion")}</PaperButton> : undefined}
            >
                <Show when={props.status.error()}>
                    {(err) => <PaperError title={t("games.download.checkFailed", { game: game.name })} error={err()} action={{ label: t("games.shared.tryAgain"), disabled: props.status.loading(), onClick: () => void props.status.reload() }} />}
                </Show>
                <UnsupportedHost game={softwareOf(game, props.software).name} host={props.status.value()?.hosts[props.software] ?? null} />
            </InstallStepView>
        );
    }

    return function DownloadSetup(props: { onComplete(): void }) {
        const server = useServer();
        const [software, setSoftware] = createSignal<S>(game.software[0]!.id);
        const [version, setVersion] = createSignal(game.software[0]!.releases[0]!.version);
        // what this computer runs: Next waits for it
        const status = createRead(() => game.status(server), { message: errorMessage });
        const host = () => status.value()?.hosts[software()] ?? null;
        const chosen = () => softwareOf(game, software());

        return (
            <PaperWizard showProgress={false} hideBack={true} finishLabel={t("games.shared.finishSetup")} finishVariant="success" onComplete={props.onComplete}>
                {choosesSoftware && (
                    <PaperWizardStep name={t("games.download.setup.softwareStep")} index={0}>
                        <PaperCenteredInterface size="large" height="auto">
                            <PaperFlex direction="column" gap="half">
                                <PaperText preset="title">{t("games.download.setup.softwareTitle")}</PaperText>
                                <Show when={game.pickSoftware}>{(text) => <PaperText preset="body">{text()}</PaperText>}</Show>
                                <PaperSelector
                                    name="downloadSoftware"
                                    value={software()}
                                    onValueChange={(value) => {
                                        const next = softwareOf(game, value as S);
                                        setSoftware(() => next.id);
                                        setVersion(next.releases[0]!.version);
                                    }}
                                >
                                    <For each={game.software}>
                                        {(s) => (
                                            <PaperSelectorItem value={s.id} description={s.description} icon={s.icon ? <PaperIcon src={s.icon} /> : undefined}>
                                                {s.label}
                                            </PaperSelectorItem>
                                        )}
                                    </For>
                                </PaperSelector>
                            </PaperFlex>
                        </PaperCenteredInterface>
                    </PaperWizardStep>
                )}

                {chooses && (
                    <PaperWizardStep name={t("games.download.setup.versionStep")} index={versionIndex} canProceed={host()?.supported === true}>
                        <PaperCenteredInterface size="large" height="auto">
                            <PaperFlex direction="column" gap="half">
                                <PaperText preset="title">{t("games.download.setup.versionTitle")}</PaperText>
                                <PaperText preset="body">
                                    {t("games.download.setup.selectRelease", { name: chosen().name })}{game.versionNote ? ` ${game.versionNote}` : ""}
                                </PaperText>
                                <Show when={status.error()}>
                                    {(err) => (
                                        <PaperError
                                            title={t("games.download.checkFailed", { game: game.name })}
                                            error={err()}
                                            action={{ label: t("games.shared.tryAgain"), disabled: status.loading(), onClick: () => void status.reload() }}
                                        />
                                    )}
                                </Show>
                                <UnsupportedHost game={chosen().name} host={host()} />
                                <ReleaseSelector software={chosen()} value={version()} onChange={setVersion} />
                            </PaperFlex>
                        </PaperCenteredInterface>
                    </PaperWizardStep>
                )}

                <PaperWizardStep name={t("common.install")} index={installIndex}>
                    <InstallStep software={software()} version={version()} status={status} />
                </PaperWizardStep>
            </PaperWizard>
        );
    };
}
