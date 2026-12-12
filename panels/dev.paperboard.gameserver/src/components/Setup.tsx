import { createSignal, createEffect, For, onCleanup, on } from "solid-js";
import {
    PaperFlex,
    PaperButton,
    PaperText,
    PaperWizard,
    PaperWizardStep,
    PaperCenteredInterface,
    PaperSelector,
    PaperSelectorItem,
    createAction,
    useWizard,
} from "@mileniumhq/paperui";
import InstallStepView from "./InstallStepView";
import { createInstallRun } from "../lib/installRun";
import {
    SOFTWARE,
    SOFTWARE_IDS,
    SOFTWARE_NAMES,
    type ServerSoftwareType,
} from "../lib/software";
import SoftwareIcon from "./SoftwareIcon";
import VersionPicker from "./VersionPicker";
import { useServer } from "../lib/server";
import { errorMessage } from "../lib/failure";
import { t } from "../lang";

interface VersionStepProps {
    software: ServerSoftwareType;
    selectedVersion: string;
    onSelectVersion: (version: string) => void;
}

function VersionStep(props: VersionStepProps) {
    return (
        <PaperCenteredInterface size="large" height="100%">
            <PaperFlex direction="column" gap="full" fullWidth fullHeight>
                <PaperFlex direction="column" gap="half">
                    <PaperText preset="title">{t("setup.chooseVersion")}</PaperText>
                    <PaperText preset="body">
                        {t("setup.versionBody", { software: SOFTWARE_NAMES[props.software] })}
                    </PaperText>
                </PaperFlex>
                <VersionPicker
                    software={props.software}
                    selectedVersion={props.selectedVersion}
                    onSelectVersion={props.onSelectVersion}
                    fill
                />
            </PaperFlex>
        </PaperCenteredInterface>
    );
}

interface InstallStepProps {
    software: ServerSoftwareType;
    version: string;
}

function InstallStep(props: InstallStepProps) {
    const wizard = useWizard();

    const install = createInstallRun();
    const [error, setError] = createSignal("");
    const [busy, setBusy] = createSignal(false);
    let started = false;
    let disposed = false;
    onCleanup(() => { disposed = true; });

    // the service downloads, installs and records the software; the rows
    // follow its published progress. A game's agreement is asked for when
    // the server is first started (ServerOverview).
    const startInstallation = async () => {
        if (busy() || disposed) return;
        setBusy(true);
        setError("");
        wizard?.setOptionsShown(false);
        wizard?.setCanProceed(false);
        try {
            await install.run(props.software, props.version);
            if (disposed) return;
            wizard?.setCanProceed(true);
        } catch (err) {
            if (disposed) return;
            setError(errorMessage(err));
            wizard?.setCanProceed(false);
        } finally {
            if (!disposed) {
                setBusy(false);
                wizard?.setOptionsShown(true);
            }
        }
    };

    // the install starts as its step opens
    createEffect(
        on(
            () => wizard?.currentStep(),
            (step) => {
                if (step === 2 && !started) {
                    started = true;
                    void startInstallation();
                }
            },
        ),
    );

    return (
        <InstallStepView
            rows={install.rows(props.software)}
            error={error()}
            onRetry={() => void startInstallation()}
            actions={<PaperButton onClick={() => { started = false; setError(""); wizard?.setCurrentStep(0); }}>{t("setup.changeSoftware")}</PaperButton>}
        />
    );
}

export interface SetupProps {
    onComplete?: () => void;
    initialSoftware?: ServerSoftwareType;
    initialVersion?: string;
}

export default function Setup(props: SetupProps) {
    const [serverSoftware, setServerSoftware] =
        createSignal<ServerSoftwareType>(props.initialSoftware || "paper");
    const [serverVersion, setServerVersion] = createSignal<string>(props.initialVersion || "");

    const { updatePanelConfig } = useServer();
    const finishing = createAction({ message: errorMessage });
    const handleFinishSetup = async () => {
        if (finishing.busy()) return;
        await finishing.run(t("setup.finishFailedTitle"), async () => {
            // the install step already recorded software and version; this
            // marks onboarding done, through the service so panel state is live
            await updatePanelConfig({ configured: true });
            props.onComplete?.();
        });
    };

    return (
        <PaperWizard
            showProgress={false}
            hideBack={true}
            finishLabel={t("setup.finish")}
            finishVariant="success"
            onComplete={handleFinishSetup}
        >
            <PaperWizardStep name={t("setup.stepSoftware")} index={0}>
                <PaperCenteredInterface size="large" height="auto">
                    <PaperFlex direction="column" gap="half">
                        <PaperText preset="title">{t("setup.softwareTitle")}</PaperText>
                        <PaperText preset="body">
                            {t("setup.softwareBody")}
                        </PaperText>
                        <PaperSelector
                            name="serverSoftware"
                            value={serverSoftware()}
                            onValueChange={(val) => {
                                setServerSoftware(val as ServerSoftwareType);
                                setServerVersion("");
                            }}
                        >
                            <For each={SOFTWARE_IDS}>
                                {(id) => (
                                    <PaperSelectorItem
                                        value={id}
                                        icon={<SoftwareIcon software={id} />}
                                        description={
                                            SOFTWARE[id].recommended ? (
                                                <>
                                                    {t.parts("setup.recommended", {
                                                        label: <strong>{t("setup.recommendedLabel")}</strong>,
                                                        description: SOFTWARE[id].description,
                                                    })}
                                                </>
                                            ) : (
                                                SOFTWARE[id].description
                                            )
                                        }
                                    >
                                        {SOFTWARE[id].name}
                                    </PaperSelectorItem>
                                )}
                            </For>
                        </PaperSelector>
                    </PaperFlex>
                </PaperCenteredInterface>
            </PaperWizardStep>

            <PaperWizardStep name={t("setup.stepVersion")} index={1} canProceed={Boolean(serverVersion())}>
                <VersionStep
                    software={serverSoftware()}
                    selectedVersion={serverVersion()}
                    onSelectVersion={setServerVersion}
                />
            </PaperWizardStep>

            <PaperWizardStep name={t("setup.stepInstall")} index={2}>
                <InstallStep software={serverSoftware()} version={serverVersion()} />
            </PaperWizardStep>
        </PaperWizard>
    );
}

export { Setup };
