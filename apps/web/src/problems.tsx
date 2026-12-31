// What went wrong in the panels of every computer, on their tiles. Each computer's comes over a line to
// Paperboard's own blocks there, as a flow would use it.
import { PaperBadge, PaperButton, PaperList, PaperListItem, PaperModal, PaperPopover, PaperText, showError } from "@mileniumhq/paperui";
import { batch, createEffect, createSignal, Index, on, Show } from "solid-js";
import { createStore } from "solid-js/store";
import type { Control } from "./link";
import { bytesOf, jsonOf, pack, VIEW, type Frame } from "./wire";
import { lang, say } from "./words";

const PAPERBOARD = "dev.paperboard.self";
const PROBLEMS = "problems";

interface Problem {
    panel: string;
    key: string;
    title: string;
    message: string;
    at: number;
    /** The panel that's gone for good, and whose files are still there. */
    "left-by"?: { id: string; name: string };
}

/** A computer's line, and what it last said. */
interface Line {
    view: number;
    computer: string;
    name: string;
    /** The oldest first. */
    problems: Problem[];
}

type Placed = Problem & Pick<Line, "view" | "name">;

export function followProblems(link: { say(message: object): void; send(bytes: Uint8Array<ArrayBuffer>): void }, newView: () => number) {
    const [lines, setLines] = createStore<Line[]>([]);
    let asked = 0;
    /** What each line was last asked to read. An answer to an earlier one is old. */
    const reads = new Map<number, number>();

    const ask = (view: number, want: object) => {
        link.send(pack(VIEW, view, bytesOf(JSON.stringify({ ask: ++asked, lang, want }))));
        return asked;
    };
    const read = (view: number) => reads.set(view, ask(view, { is: "read", block: PROBLEMS }));
    const know = (view: number, problems: Problem[]) =>
        setLines((line) => line.view === view, "problems", problems);
    const close = (gone: Line[]) => {
        for (const { view } of gone) {
            link.say({ is: "closeView", view });
            reads.delete(view);
        }
    };

    return {
        /** The connection broke, so something may have been missed. `back` is with the views it had. The computers come next. */
        restart(back: boolean) {
            if (back) close(lines);
            reads.clear();
            setLines([]);
        },
        control(message: Control): boolean {
            if (message.is === "computers") {
                const all = [message.own, ...message.others];
                close(lines.filter((line) => !all.some((own) => own.id === line.computer)));
                setLines(all.map(({ id, name }) => {
                    const known = lines.find((line) => line.computer === id);
                    if (known) return { ...known, name };
                    const view = newView();
                    link.say({ is: "openView", view, panel: PAPERBOARD, computer: id, by: "home" });
                    return { view, computer: id, name, problems: [] };
                }));
                return true;
            }
            if (message.is !== "openView" && message.is !== "viewLost") return false;
            if (!lines.some((line) => line.view === message.view)) return false;
            if (message.is === "viewLost") know(message.view, []);
            else {
                ask(message.view, { is: "listen", block: PROBLEMS });
                read(message.view);
            }
            return true;
        },
        frame(frame: Frame): boolean {
            const line = lines.find((line) => line.view === frame.view);
            if (!line) return false;
            const { ask, news } = jsonOf(frame);
            if (news.is === "failed") {
                const message = say("app", reads.get(line.view) === ask ? "problems.notRead" : "problems.notCleared", { computer: line.name });
                console.error(message, news.why);
                showError(message, news.why);
            } else if (news.is === "happened") read(line.view);
            else if (news.is === "done" && reads.get(line.view) === ask) know(line.view, news.value.reverse());
            return true;
        },
        of: (panel: string): Placed[] =>
            lines.flatMap(({ view, name, problems }) => problems.filter((own) => own.panel === panel).map((own) => ({ ...own, view, name }))),
        several: () => lines.length > 1,
        /** This computer's name. */
        here: () => lines[0]?.name ?? "",
        dismiss({ view, name: _, ...problem }: Placed) {
            ask(view, { is: "run", block: "dismiss-problem", inputs: { problem } });
        },
        /** Takes away all that a panel left on that computer. */
        deleteFiles({ view, "left-by": gone }: Placed) {
            ask(view, { is: "run", block: "remove-panel", inputs: { panel: gone!.id, data: true } });
        },
    };
}

/** Counts a panel's problems on its tile, or beside Settings, and opens the list of them. */
export function PanelProblems(props: { name: string; problems: Placed[]; several: boolean; onDismiss(problem: Placed): void; onDeleteFiles(problem: Placed): void }) {
    let button: HTMLButtonElement | undefined;
    const [open, setOpen] = createSignal(false);
    /** Whose files are about to be deleted, if someone says so. It stays while the question fades. */
    const [leaving, setLeaving] = createSignal<Placed>();
    const [asks, setAsks] = createSignal(false);
    const askToDelete = (problem: Placed) =>
        batch(() => {
            setOpen(false);
            setLeaving(problem);
            setAsks(true);
        });
    const count = () => props.problems.length;
    const label = () => say("app", "problems.count", { name: props.name, count: count() });
    createEffect(on(count, (count) => count === 0 && setOpen(false)));
    return (
        <>
            <Show when={count() > 0}>
                <PaperButton ref={button} size="tiny" variant="text" class="problems" title={label()} aria-label={label()} aria-expanded={open()} onClick={() => setOpen(!open())}>
                    <PaperBadge variant="danger">{count()}</PaperBadge>
                </PaperButton>
                <PaperPopover flush open={open()} anchor={button} onClose={() => setOpen(false)} title={props.name}>
                    <PaperList borderless fullWidth selectable={false}>
                        <Index each={props.problems}>
                            {(problem) => (
                                <PaperListItem
                                    value={`${problem().view}/${problem().key}`}
                                    description={[props.several && problem().name, problem().message].filter(Boolean).join(" · ")}
                                    wrapTitle
                                    actions={
                                        <>
                                            <Show when={problem()["left-by"]}>
                                                <PaperButton size="tiny" onClick={() => askToDelete(problem())}>
                                                    {say("app", "problems.deleteFiles")}
                                                </PaperButton>
                                            </Show>
                                            <PaperButton size="tiny" icon aria-label={say("app", "problems.dismiss", { title: problem().title })} onClick={() => props.onDismiss(problem())}>
                                                close
                                            </PaperButton>
                                        </>
                                    }
                                >
                                    {problem().title}
                                </PaperListItem>
                            )}
                        </Index>
                    </PaperList>
                </PaperPopover>
            </Show>
            <PaperModal
                open={asks()}
                size="small"
                title={say("app", "problems.deleteTitle", { name: leaving()?.["left-by"]?.name ?? "" })}
                onClose={() => setAsks(false)}
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setAsks(false)}>
                            {say("app", "problems.cancel")}
                        </PaperButton>
                        <PaperButton
                            variant="danger"
                            onClick={() => {
                                setAsks(false);
                                props.onDeleteFiles(leaving()!);
                            }}
                        >
                            {say("app", "problems.delete")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText>{say("app", "problems.deleteText", { computer: leaving()?.name ?? "" })}</PaperText>
            </PaperModal>
        </>
    );
}
