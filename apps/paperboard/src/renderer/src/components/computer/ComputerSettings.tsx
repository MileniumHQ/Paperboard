import { type Component, createEffect, Index, on, Show } from "solid-js";
import {
    createRead,
    PaperButton,
    PaperCopyButton,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperPage,
    PaperPageHeader,
    PaperSectionHeader,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
} from "@mileniumhq/paperui";
import { systemApi } from "@mileniumhq/paperapi";
import type { ComputerInfo } from "../../lib/shell";
import { createReachCheck } from "../../lib/reachCheck";
import ComputerPorts from "./ComputerPorts";
import ComputerState, { computerState, EARLIER_PAPERBOARD, needsPairing } from "./ComputerState";
import { computerFacts } from "./osBrand";

export interface ComputerSettingsProps {
    computer?: ComputerInfo;
    compact?: boolean;
    /** the page is in view: what it shows is read again each time it comes into view */
    shown: boolean;
    /** opens the Remove dialog */
    onForget: () => void;
    onChangeName: () => void;
    /** opens Add Computer, where one an earlier Paperboard paired is set up again */
    onSetUpAgain: () => void;
}

// where it answers: each address is one to copy
function addresses(computer: ComputerInfo): { title: string; value: string }[] {
    if (computer.via) return [{ title: "Reached through", value: computer.via }];
    if (computer.isLocal) return computer.networkAddress ? [{ title: "IP address", value: computer.networkAddress }] : [];
    const isName = /[a-z]/i.test(computer.host) && !computer.host.includes(":");
    return [
        { title: isName ? "Name on the network" : "IP address", value: computer.host },
        ...(computer.address ? [{ title: "IP address", value: computer.address }] : []),
        { title: "Port", value: String(computer.port) },
    ];
}

// what only the computer itself knows, read once it's connected
function Running(props: { computerId: string }) {
    const read = createRead(() => systemApi.getInfo(props.computerId));
    return (
        <>
            <Show when={read.error()}>
                {(why) => <PaperError title="Couldn't read more about this computer" error={why()} action={{ label: "Try again", disabled: read.loading(), onClick: () => void read.reload() }} />}
            </Show>
            <Show when={read.value()}>
                {(info) => (
                    <>
                        <PaperSettingItem title="Paperboard Server"><PaperText preset="label">{info().version}</PaperText></PaperSettingItem>
                        <PaperSettingItem title="Computer name"><PaperText preset="label">{info().hostname}</PaperText></PaperSettingItem>
                        <Show when={info().username}>
                            {(user) => <PaperSettingItem title="Runs as"><PaperText preset="label">{user()}</PaperText></PaperSettingItem>}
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

    return (
        <PaperPage padding={props.compact ? "full" : undefined}>
            <Show when={props.computer}>
                {(computer) => (
                    <>
                        <PaperPageHeader icon={computer().icon} title={computer().name} subtitle={<ComputerState computer={computer()} />}>
                            <PaperButton onClick={() => props.onChangeName()}>
                                <PaperIcon>edit</PaperIcon>
                                Change Name
                            </PaperButton>
                        </PaperPageHeader>

                        <PaperFlex direction="column" gap="double" fullWidth>
                            <Show when={needsPairing(computer())}>
                                <PaperError
                                    title={`${computer().name} needs to be set up again`}
                                    error={EARLIER_PAPERBOARD}
                                    action={{ label: "Add Computer", onClick: () => props.onSetUpAgain() }}
                                />
                            </Show>

                            <Show when={state() === "unavailable" && !needsPairing(computer())}>
                                <PaperError
                                    title={computer().status.versionMismatch ? `${computer().name} needs an update to connect` : `${computer().name} can't be reached`}
                                    error={reach.error() ?? undefined}
                                    action={{ label: reach.checking() ? "Checking…" : "Try again", disabled: reach.checking(), onClick: () => void reach.check(computer()) }}
                                />
                            </Show>

                            <PaperFlex direction="column" gap="half" fullWidth>
                                <PaperSectionHeader icon="info" title="System" />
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
                                    <PaperSectionHeader icon="lan" title="Address" />
                                    <PaperSettingList autoHeight>
                                        <Index each={addresses(computer())}>
                                            {(row) => (
                                                <PaperSettingItem title={row().title}>
                                                    <PaperFlex direction="row" align="center" gap="half">
                                                        <PaperText preset="label">{row().value}</PaperText>
                                                        <PaperCopyButton text={row().value} aria-label={`Copy ${row().title}`} />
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

                            <Show when={!computer().isLocal}>
                                <PaperFlex direction="row" justify="flex-start">
                                    <PaperButton variant="danger" onClick={() => props.onForget()}>
                                        Remove Computer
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
