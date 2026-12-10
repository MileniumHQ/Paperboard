import { createEffect, createSignal, For, on, onMount, Show } from "solid-js";
import {
    createRead,
    formatBytes,
    PaperButton,
    PaperCenteredInterface,
    PaperEmptyState,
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
import InstallLoaders from "../../components/InstallLoaders";
import { UnsupportedHost } from "../../components/InstallNotices";
import { errorMessage } from "../../lib/failure";
import { useServer } from "../../lib/server";
import { createDownloadInstall } from "./installRows";
import ReleaseSelector from "./ReleaseSelector";
import { softwareOf, type DownloadGame, type DownloadStatus } from "./types";

const RUNNING = ["preparing", "downloading", "verifying", "installing"];

/**
 * Setup for a game Paperboard downloads from its publisher. A game with a
 * choice of software or release asks for it, then installs as its last step
 * opens. A game with none offers its one download, follows an install already
 * running, and finishes at once when the server has it.
 */
export function downloadSetup<S extends string>(game: DownloadGame<S>) {
    const choosesSoftware = game.software.length > 1;
    const chooses = choosesSoftware || game.software.some((s) => s.releases.length > 1);
    const versionIndex = choosesSoftware ? 1 : 0;
    const installIndex = chooses ? versionIndex + 1 : 0;

    function InstallStep(props: { software: S; version: string; status: Read<DownloadStatus<S>> }) {
        const { installProgress } = useServer();
        const install = createDownloadInstall(game);
        const { run, wizard } = createWizardInstall(() => install.run(props.software, props.version));
        const [started, setStarted] = createSignal(false);
        const download = () => {
            setStarted(true);
            void run();
        };
        const host = () => props.status.value()?.hosts[props.software] ?? null;
        const installed = () => props.status.value()?.installed ?? null;

        onMount(() => {
            if (chooses) download();
            else wizard?.setOptionsShown(false);
        });
        // with nothing to choose, what the server has decides what this step offers
        if (!chooses) {
            createEffect(
                on(
                    () => props.status.value(),
                    (status) => {
                        if (!status || started() || !status.hosts[props.software].supported) return;
                        if (status.installed) {
                            // setup opened again after its download goes on, not to a second download
                            install.finished();
                            wizard?.setCanProceed(true);
                            wizard?.setOptionsShown(true);
                        } else if (RUNNING.includes(installProgress()?.stage ?? "")) {
                            // an install already running is followed, not started again
                            download();
                        }
                    },
                ),
            );
        }

        const steps = (
            <InstallStepView
                rows={install.rows(props.software, installed() && !started() ? installed()! : props.version)}
                error={install.error()}
                onRetry={() => void run()}
                actions={chooses ? <PaperButton onClick={() => { install.reset(); wizard?.setCurrentStep(versionIndex); }}>Change version</PaperButton> : undefined}
            />
        );
        if (chooses) return steps;

        const software = () => softwareOf(game, props.software);
        const size = () => software().releases.find((r) => r.version === props.version)?.size ?? 0;
        return (
            <PaperCenteredInterface>
                <Show when={props.status.error()}>
                    {(err) => <PaperError fill title={`Couldn't check ${game.name}`} error={err()} action={{ label: "Try again", onClick: () => void props.status.reload() }} />}
                </Show>
                <UnsupportedHost game={game.name} host={host()} />
                <Show when={!props.status.error() && !props.status.value()}>
                    <InstallLoaders items={[{ label: `Checking ${game.name}`, done: "", percent: () => 0, status: () => "indeterminate" }]} />
                </Show>
                <Show when={host()?.supported}>
                    <Show
                        when={started() || installed()}
                        fallback={
                            <PaperEmptyState icon="download" title={`${game.name} isn't downloaded yet`} description={game.about(props.software, formatBytes(size()))}>
                                <PaperButton onClick={download}>Download {software().name} {props.version}</PaperButton>
                            </PaperEmptyState>
                        }
                    >
                        {steps}
                    </Show>
                </Show>
            </PaperCenteredInterface>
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
        const size = () => chosen().releases.find((r) => r.version === version())?.size ?? 0;

        return (
            <PaperWizard showProgress={false} hideBack={true} finishLabel="Finish Setup" finishVariant="success" onComplete={props.onComplete}>
                {choosesSoftware && (
                    <PaperWizardStep name="Server Software" index={0}>
                        <PaperCenteredInterface size="large" height="100%">
                            <PaperFlex direction="column" gap="half">
                                <PaperText preset="title">Server Software</PaperText>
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
                    <PaperWizardStep name="Choose Version" index={versionIndex} canProceed={host()?.supported === true}>
                        <PaperCenteredInterface size="large" height="100%">
                            <PaperFlex direction="column" gap="half">
                                <PaperText preset="title">Choose Version</PaperText>
                                <PaperText preset="body">
                                    Select a release for your {chosen().name} dedicated server. {game.about(software(), formatBytes(size()))}
                                </PaperText>
                                <Show when={status.error()}>
                                    {(err) => (
                                        <PaperError
                                            title={`Couldn't check ${game.name}`}
                                            error={err()}
                                            action={{ label: "Try again", disabled: status.loading(), onClick: () => void status.reload() }}
                                        />
                                    )}
                                </Show>
                                <UnsupportedHost game={chosen().name} host={host()} />
                                <ReleaseSelector software={chosen()} value={version()} onChange={setVersion} />
                            </PaperFlex>
                        </PaperCenteredInterface>
                    </PaperWizardStep>
                )}

                <PaperWizardStep name="Install" index={installIndex}>
                    <InstallStep software={software()} version={version()} status={status} />
                </PaperWizardStep>
            </PaperWizard>
        );
    };
}
