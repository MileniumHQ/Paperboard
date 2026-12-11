import { createMemo, For, Show, type ParentProps } from "solid-js";
import { getVarCss } from "../../utils/theme";
import { keepUnchanged } from "../../utils/keepUnchanged";
import { PaperFlex } from "../../templates/PaperFlex";
import { PaperButton } from "../../components/PaperButton";
import type { PaperComputerOption } from "../PaperComputerSelect";
import { PaperEmptyState } from "../../components/PaperEmptyState";
import { PaperError } from "../../components/PaperError";
import { PaperIcon } from "../../components/PaperIcon";
import { PaperPresence } from "../../motion/PaperPresence";
import { PaperQuote } from "../../components/PaperQuote";
import { t } from "../../lang";

/** A paired computer's service as a panel mirrors it (PaperAPI's everywhere()). */
export interface PaperComputerService extends PaperComputerOption {
    isThis: boolean;
    /** why it isn't connected */
    error?: string;
}

export interface PaperComputerAwayReason {
    title: string;
    message: string;
}

/** Why a panel's service on a computer can't be asked, or null when it can (or is about to be). */
export function computerAway(computer: PaperComputerService | undefined, panel: string): PaperComputerAwayReason | null {
    if (!computer) return null;
    const { name, status, error, isThis } = computer;
    switch (status) {
        case "connected":
            return null;
        case "off":
            return isThis
                ? { title: t("computerAway.notAnswering", { panel }), message: error ?? t("computerAway.keepsTrying") }
                : { title: t("computerAway.unreachable", { computer: name }), message: t("computerAway.unreachableHint") };
        case "outdated":
            return { title: t("computerAway.outdated", { computer: name, panel }), message: t("computerAway.outdatedHint", { panel }) };
        case "missing":
            return { title: t("computerAway.missing", { computer: name, panel }), message: t("computerAway.missingHint") };
        case "disabled":
            return { title: t("computerAway.disabled", { panel, computer: name }), message: t("computerAway.disabledHint", { panel }) };
        case "connecting":
            return error === undefined ? null : { title: t("computerAway.askFailed", { computer: name }), message: error };
    }
}

export interface PaperComputerAwayLeave {
    label: string;
    onClick: () => void;
}

export interface PaperComputerAwayProps {
    /** why the open thing's computer can't be asked; null while it can */
    why: PaperComputerAwayReason | null;
    /** the way back to the list, where the page has no other */
    leave?: PaperComputerAwayLeave;
}

/** Over something open whose computer is away: it stays as it was last seen, and nothing in it can be pressed until it's back. */
export function PaperComputerAway(props: ParentProps<PaperComputerAwayProps>) {
    // its words stay while it goes
    const said = createMemo<PaperComputerAwayReason | null>((last) => props.why ?? last, null);
    return (
        <PaperFlex direction="column" fullWidth fullHeight>
            {/* there before its words are, so they are read out as they come */}
            <div role="status">
                <PaperPresence when={props.why !== null} motion="fade">
                    <PaperFlex padding="half" fullWidth>
                        <PaperQuote variant="warning" icon="cloud_off" title={said()?.title} style={{ width: "100%" }}>
                            <PaperFlex direction="row" align="center" justify="space-between" gap="half" wrap>
                                {said()?.message}
                                <Show when={props.leave}>
                                    {(leave) => <PaperButton size="small" onClick={() => leave().onClick()}>{leave().label}</PaperButton>}
                                </Show>
                            </PaperFlex>
                        </PaperQuote>
                    </PaperFlex>
                </PaperPresence>
            </div>
            <PaperFlex direction="column" flex minHeight={0} fullWidth inert={props.why !== null} style={{ opacity: props.why ? getVarCss("opacity-disabled") : undefined }}>
                {props.children}
            </PaperFlex>
        </PaperFlex>
    );
}

/** In place of something whose computer is away, and which was never seen. */
export function PaperComputerAwayPage(props: PaperComputerAwayProps & { why: PaperComputerAwayReason }) {
    return (
        <PaperFlex direction="column" fullWidth fullHeight align="center" justify="center">
            <PaperEmptyState icon="cloud_off" title={props.why.title} description={props.why.message}>
                <Show when={props.leave}>
                    {(leave) => (
                        <PaperButton onClick={() => leave().onClick()}>
                            <PaperIcon>arrow_back</PaperIcon>
                            {leave().label}
                        </PaperButton>
                    )}
                </Show>
            </PaperEmptyState>
        </PaperFlex>
    );
}

export interface PaperComputerNotesProps<C extends PaperComputerService> {
    computers: readonly C[];
    /** the panel's name */
    panel: string;
    /** what the list is of, in the plural: "servers" */
    what: string;
    /** why a computer that answered couldn't read what it has */
    problem?: (computer: C) => string | null | undefined;
    /** has a computer read what it has again, offered beside its problem */
    onRetry?: (computer: C) => void;
    /** whether something of it is in the list anyway, as it was last seen */
    listed: (computer: C) => boolean;
}

interface Note extends PaperComputerAwayReason {
    id: string;
    failed: boolean;
    /** it answered, and couldn't read what it has */
    unread?: true;
}

/** The computers whose things can't be listed, each with why. One that is listed as it was last seen isn't among them. */
export function computerNotes<C extends PaperComputerService>(props: PaperComputerNotesProps<C>): Note[] {
    const several = props.computers.length > 1;
    return props.computers.flatMap((computer): Note[] => {
        const { id, name, status } = computer;
        const problem = props.problem?.(computer);
        if (problem) return [{ id, failed: true, unread: true, title: several ? t("computerNotes.readFailedOn", { what: props.what, computer: name }) : t("computerNotes.readFailed", { what: props.what }), message: problem }];
        const why = computerAway(computer, props.panel);
        if (!why || status === "missing" || status === "disabled" || props.listed(computer)) return [];
        return status === "connecting"
            ? [{ id, failed: true, title: several ? t("computerNotes.loadFailedOn", { what: props.what, computer: name }) : t("computerNotes.loadFailed", { what: props.what }), message: why.message }]
            : [{ id, failed: false, title: why.title, message: why.message }];
    });
}

/** Says computerNotes above a list. */
export function PaperComputerNotes<C extends PaperComputerService>(props: PaperComputerNotesProps<C>) {
    // a note that says the same again keeps its place
    const notes = createMemo<Note[]>((prev) => keepUnchanged(prev, computerNotes(props)), []);
    return (
        <For each={notes()}>
            {(note) => note.failed
                ? (
                    <PaperError
                        title={note.title}
                        error={note.message}
                        action={
                            note.unread && props.onRetry
                                ? { label: t("common.tryAgain"), onClick: () => {
                                    const computer = props.computers.find(({ id }) => id === note.id);
                                    if (computer) props.onRetry!(computer);
                                } }
                                : undefined
                        }
                    />
                )
                : <PaperQuote variant="monochrome" icon="cloud_off" title={note.title}>{note.message}</PaperQuote>}
        </For>
    );
}
