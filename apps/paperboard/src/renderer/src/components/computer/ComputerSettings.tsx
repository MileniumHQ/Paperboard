import { type Component, createEffect, Index, on, Show } from "solid-js";
import {
    createRead,
    createSavedValue,
    PaperButton,
    PaperCopyButton,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperPage,
    PaperPageHeader,
    PaperSectionHeader,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
    showError,
} from "@mileniumhq/paperui";
import { systemApi, type PaperSymbol } from "@mileniumhq/paperapi";
import { computersApi, type ComputerInfo } from "../../lib/shell";
import { createReachCheck } from "../../lib/reachCheck";
import ComputerPorts from "./ComputerPorts";
import ComputerState, { computerState, earlierPaperboard, needsPairing } from "./ComputerState";
import { computerFacts } from "./osBrand";
import { t } from "../../../../shared/lang";

export interface ComputerSettingsProps {
    computer?: ComputerInfo;
    compact?: boolean;
    /** the page is in view: what it shows is read again each time it comes into view */
    shown: boolean;
    /** whether the host can rename, re-icon and remove it: else the page only shows it */
    changes: boolean;
    /** opens the Remove dialog */
    onForget: () => void;
    onChangeName: () => void;
    /** opens Add Computer, where one an earlier Paperboard paired is set up again */
    onSetUpAgain: () => void;
}

// where it answers: each address is one to copy
function addresses(computer: ComputerInfo): { title: string; value: string }[] {
    if (computer.via) return [{ title: t("computerSettings.reachedThrough"), value: computer.via }];
    if (computer.isLocal) return computer.networkAddress ? [{ title: t("computerSettings.ipAddress"), value: computer.networkAddress }] : [];
    const isName = /[a-z]/i.test(computer.host) && !computer.host.includes(":");
    return [
        { title: isName ? t("computerSettings.networkName") : t("computerSettings.ipAddress"), value: computer.host },
        ...(computer.address ? [{ title: t("computerSettings.ipAddress"), value: computer.address }] : []),
        { title: t("computerSettings.port"), value: String(computer.port) },
    ];
}

// what only the computer itself knows, read once it's connected
function Running(props: { computerId: string }) {
    const read = createRead(() => systemApi.getInfo(props.computerId));
    return (
        <>
            <Show when={read.error()}>
                {(why) => <PaperError title={t("computerSettings.infoFailed")} error={why()} action={{ label: t("common.tryAgain"), disabled: read.loading(), onClick: () => void read.reload() }} />}
            </Show>
            <Show when={read.value()}>
                {(info) => (
                    <>
                        <PaperSettingItem title={t("computerSettings.server")}><PaperText preset="label">{info().version}</PaperText></PaperSettingItem>
                        <PaperSettingItem title={t("computerSettings.hostname")}><PaperText preset="label">{info().hostname}</PaperText></PaperSettingItem>
                        <Show when={info().username}>
                            {(user) => <PaperSettingItem title={t("computerSettings.runsAs")}><PaperText preset="label">{user()}</PaperText></PaperSettingItem>}
                        </Show>
                    </>
                )}
            </Show>
        </>
    );
}

/** A computer's info: what it is, where it answers, and what its panels use there. */
const ComputerSettings: Component<ComputerSettingsProps> = (props) => {
    const reach = createReachCheck();
    const state = () => (props.computer ? computerState(props.computer) : "connecting");
    // its answer is the last attempt's until it's tried from here
    createEffect(on(() => [props.computer?.id, props.computer?.status.error] as const, ([, error]) => reach.reset(error ?? null)));

    // the icon chosen for it, null while it shows its kind's
    const chosen = createSavedValue<PaperSymbol | null>(
        () => props.computer?.customIcon ?? null,
        async (next) => {
            const id = props.computer?.id;
            if (!id) return false;
            if (!(await computersApi.setIcon(id, next))) {
                throw new Error(t("renameComputer.unknown"));
            }
            return true;
        },
    );
    const shownIcon = (computer: ComputerInfo) => chosen.value() ?? computer.icon;
    const saveIcon = (next: PaperSymbol | null) => {
        if (next === chosen.value()) return;
        void chosen.set(next).catch((err) => showError(t("computerSettings.iconFailed"), err));
    };
    // its icon is kept on the list every paired computer holds: one an earlier Paperboard paired is on none
    const canChooseIcon = (computer: ComputerInfo) => props.changes && (computer.isLocal || computer.sharedId !== undefined);

    return (
        <PaperPage padding={props.compact ? "full" : undefined}>
            <Show when={props.computer}>
                {(computer) => (
                    <>
                        <PaperPageHeader icon={<PaperIcon symbol={shownIcon(computer())} />} title={computer().name} subtitle={<ComputerState computer={computer()} />}>
                            <Show when={props.changes}>
                                <PaperButton onClick={() => props.onChangeName()}>
                                    <PaperIcon>edit</PaperIcon>
                                    {t("computerSettings.changeName")}
                                </PaperButton>
                            </Show>
                        </PaperPageHeader>

                        <PaperFlex direction="column" gap="double" fullWidth>
                            <Show when={needsPairing(computer())}>
                                <PaperError
                                    title={t("computerSettings.setUpAgain", { name: computer().name })}
                                    error={earlierPaperboard()}
                                    action={{ label: t("computers.add"), onClick: () => props.onSetUpAgain() }}
                                />
                            </Show>

                            <Show when={state() === "unavailable" && !needsPairing(computer())}>
                                <PaperError
                                    title={t("computerSettings.unreachable", { name: computer().name })}
                                    error={reach.error() ?? undefined}
                                    action={{ label: reach.checking() ? t("computerSettings.checking") : t("common.tryAgain"), disabled: reach.checking(), onClick: () => void reach.check(computer()) }}
                                />
                            </Show>

                            <Show when={canChooseIcon(computer())}>
                                <PaperSettingList autoHeight>
                                    <PaperSettingItem title={t("computerSettings.icon")} description={t("computerSettings.iconHint")}>
                                        <PaperInput
                                            type="symbol"
                                            aria-label={t("computerSettings.icon")}
                                            fullWidth={props.compact}
                                            value={shownIcon(computer())}
                                            onChange={(e) => saveIcon(e.currentTarget.value)}
                                            action={
                                                chosen.value() !== null ? (
                                                    <PaperButton
                                                        variant="outline"
                                                        title={t("computerSettings.resetIconLabel")}
                                                        aria-label={t("computerSettings.resetIconLabel")}
                                                        onClick={() => saveIcon(null)}
                                                    >
                                                        {t("computerSettings.resetIcon")}
                                                    </PaperButton>
                                                ) : undefined
                                            }
                                        />
                                    </PaperSettingItem>
                                </PaperSettingList>
                            </Show>

                            <PaperFlex direction="column" gap="half" fullWidth>
                                <PaperSectionHeader icon="info" title={t("computerSettings.system")} />
                                <PaperSettingList autoHeight>
                                    <Index each={computerFacts(computer())}>
                                        {(row) => (
                                            <PaperSettingItem title={row().title}>
                                                <PaperText preset="label">{row().value}</PaperText>
                                            </PaperSettingItem>
                                        )}
                                    </Index>
                                    <Show when={state() === "connected" && props.shown}>
                                        <Running computerId={computer().id} />
                                    </Show>
                                </PaperSettingList>
                            </PaperFlex>

                            <Show when={addresses(computer()).length}>
                                <PaperFlex direction="column" gap="half" fullWidth>
                                    <PaperSectionHeader icon="lan" title={t("computerSettings.address")} />
                                    <PaperSettingList autoHeight>
                                        <Index each={addresses(computer())}>
                                            {(row) => (
                                                <PaperSettingItem title={row().title}>
                                                    <PaperFlex direction="row" align="center" gap="half">
                                                        <PaperText preset="label">{row().value}</PaperText>
                                                        <PaperCopyButton text={row().value} aria-label={t("computerSettings.copy", { what: row().title })} />
                                                    </PaperFlex>
                                                </PaperSettingItem>
                                            )}
                                        </Index>
                                    </PaperSettingList>
                                </PaperFlex>
                            </Show>

                            {/* what its panels use there is the computer's own to say */}
                            <Show when={state() === "connected"}>
                                <ComputerPorts computerId={computer().id} shown={props.shown} />
                            </Show>

                            <Show when={props.changes && !computer().isLocal}>
                                <PaperFlex direction="row" justify="flex-start">
                                    <PaperButton variant="danger" onClick={() => props.onForget()}>
                                        {t("computerSettings.remove")}
                                    </PaperButton>
                                </PaperFlex>
                            </Show>
                        </PaperFlex>
                    </>
                )}
            </Show>
        </PaperPage>
    );
};

export default ComputerSettings;
