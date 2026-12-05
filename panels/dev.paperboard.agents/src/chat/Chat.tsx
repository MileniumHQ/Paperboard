import { For, Show, createComputed, createEffect, createMemo, createSignal, on, onCleanup, onMount, type JSX, type Signal } from "solid-js";
import { PAPER_PANEL_COMPACT_WIDTH, PaperButton, PaperContextMenu, PaperError, PaperContextMenuItem, PaperEmptyState, PaperFlex, PaperIcon, copyText, haptic, PaperMarkdown, useContextMenuState, PaperPresence, PaperProgress, PaperText, getVarCss, showError, type MarkdownImage, type MarkdownLink } from "@mileniumhq/paperui";
import { createStore, reconcile } from "solid-js/store";
import { AGENT_FACE_PX, Face } from "../face/Face";
import { skinFor } from "../face/skins";
import type { FaceController } from "../face/controller";
import type { AccessEntry, SudoEntry, ChatEntry, PageEntry, PromptEntry, SignInEntry, StatusEntry, StatusTone, ToolServerEntry, ToolSignInEntry, WaitingMessage } from "../contract";
import type { Agent } from "../lib/agent";
import PageCard from "../pages/PageCard";
import type { Launcher } from "../pages/launcher";
import Composer from "./Composer";
import { AttachmentList, MediaProvider, renderAgentImage, renderAgentLink } from "./Media";
import { createTray } from "./tray";
import History from "./History";
import { createSwipeReply } from "./swipeReply";
import SignIn, { type SignInDraft } from "./SignIn";
import AccessRequest from "./AccessRequest";
import SudoRequest from "./SudoRequest";
import Prompt from "./Prompt";
import ToolServerRequest from "./ToolServerRequest";
import ToolSignIn from "./ToolSignIn";
import styles from "./Chat.module.css";

/** A message someone can reply to, and be quoted. */
type Said = Extract<ChatEntry, { kind: "user" | "agent" }>;

/** Bubbles from one side this close in time sit together; a longer silence gets a timestamp. */
const GROUP_MS = 2 * 60_000;
const STAMP_MS = 30 * 60_000;
/** rows drawn at first, and added each time the user scrolls up to the top, so a long conversation isn't one huge list */
const PAGE_ROWS = 60;
/** this close to the top, the next rows are drawn */
const MORE_AT_PX = 200;
/** this close to the end, the chat stays at its end as it grows */
const END_PX = 48;

interface Row {
    key: string;
    entry: ChatEntry | null;
    /** a message not yet read by the agent */
    waiting: WaitingMessage | null;
    side: "me" | "them" | "note" | "card" | "access" | "sudo" | "prompt" | "tool-server" | "tool-sign-in" | "app" | "status";
    /** a timestamp to show above this row, if any */
    stamp: number | null;
    joinsPrev: boolean;
}

const stampText = (at: number) => {
    const d = new Date(at);
    const time = d.toLocaleTimeString([], { timeStyle: "short" });
    return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { dateStyle: "medium" })}, ${time}`;
};

/** what was typed to each computer's agent and not sent: a message that goes through after another agent is shown leaves it too */
const unsent = new Map<string, Signal<string>>();
const draftTo = (computer: string) => unsent.get(computer) ?? unsent.set(computer, createSignal("")).get(computer)!;

/** One conversation, like texting a friend. */
export default function Chat(props: { agent: Agent; face: FaceController; pages: Launcher; switcher?: JSX.Element; onMenu: () => void }) {
    const name = () => props.agent.name();

    // thinking while the agent is on it, working or writing
    createEffect(on(() => props.agent.state.chat.busy, (busy) => props.face.ponder(busy)));

    const status = () => {
        const c = props.agent.state.computer;
        if (c.userControl) return "Waiting while you use its computer";
        return (
            {
                none: "No computer yet",
                unsupported: "No computer on this machine",
                installing: "Setting up its computer…",
                starting: "Starting its computer…",
                ready: undefined,
                stopping: "Turning its computer off…",
                stopped: "Its computer is off",
                failed: "Its computer stopped with a problem",
            } as const
        )[c.phase];
    };

    const [replyTo, setReplyTo] = createSignal<Said | null>(null);
    // kept while another agent is shown
    const [draft, setDraft] = draftTo(props.agent.computer);
    const tray = createTray(props.agent);
    const [historyOpen, setHistoryOpen] = createSignal(false);
    const [startingNew, setStartingNew] = createSignal(false);
    const canStartNew = () => !startingNew() && props.agent.entries.length > 0;
    const startNew = () => {
        setStartingNew(true);
        props.agent.calls
            .newConversation()
            .catch((e) => showError("Couldn't start a new conversation", e))
            .finally(() => setStartingNew(false));
    };
    // the header's buttons fold into one menu when the chat is narrow: a phone, or a page open beside it
    const headerMenu = useContextMenuState();
    let header!: HTMLDivElement;
    const [compact, setCompact] = createSignal(false);
    onMount(() => {
        const measure = new ResizeObserver(() => setCompact(header.clientWidth < PAPER_PANEL_COMPACT_WIDTH));
        measure.observe(header);
        onCleanup(() => measure.disconnect());
    });
    // a bubble's menu, on a right click: answer it, or copy what's selected in it (or all of it)
    const menu = useContextMenuState();
    const [menuOn, setMenuOn] = createSignal<{ said: Said | null; text: string } | null>(null);
    const openMenu = (e: MouseEvent, said: Said | null, text: string, bubble: HTMLElement) => {
        const sel = getSelection();
        const picked = sel && !sel.isCollapsed && bubble.contains(sel.anchorNode) && bubble.contains(sel.focusNode) ? sel.toString() : "";
        setMenuOn({ said, text: picked || text });
        menu.openAtMouse(e);
    };
    const copy = (text: string) => {
        copyText(text).then(
            (ok) => !ok && showError("Couldn't copy the message", "The clipboard refused it."),
            (e) => showError("Couldn't copy the message", e),
        );
    };
    const byId = (id: string) => props.agent.entries.find((e): e is Said => e.id === id && (e.kind === "user" || e.kind === "agent"));

    // a waiting sign-in's or prompt's typed values outlive the row redraws; the card drops them when it's answered
    const drafts = new Map<string, SignInDraft>();
    const draftOf = (id: string) => drafts.get(id) ?? drafts.set(id, { values: [], image: null }).get(id)!;

    // another conversation became current: a reply or a sign-in draft from the last one has nothing to point at
    const entryIds = createMemo(() => new Set(props.agent.entries.map((e) => e.id)));
    createEffect(
        on([replyTo, entryIds], ([r, ids]) => {
            if (r && !ids.has(r.id)) setReplyTo(null);
            for (const id of drafts.keys()) if (!ids.has(id)) drafts.delete(id);
        }),
    );

    // every entry is shown: old transcripts' tool-call entries never get this far (readTranscript drops them)
    const rows = createMemo<Row[]>(() => {
        const items: Pick<Row, "key" | "entry" | "waiting" | "side">[] = [
            ...props.agent.entries.map((entry) => ({ key: entry.id, entry, waiting: null, side: sideOf(entry) })),
            ...props.agent.state.chat.waiting.map((w) => ({ key: w.id, entry: null, waiting: w, side: "me" as const })),
        ];
        const gap = (a: (typeof items)[number], b: (typeof items)[number]) => (a.entry && b.entry ? b.entry.at - a.entry.at : 0);
        const near = (a: (typeof items)[number] | undefined, b: (typeof items)[number] | undefined) =>
            !!a && !!b && a.side === b.side && (a.side === "me" || a.side === "them") && gap(a, b) < GROUP_MS;
        return items.map((r, i) => {
            const prev = items[i - 1];
            return {
                ...r,
                stamp: r.entry && (!prev?.entry || r.entry.at - prev.entry.at > STAMP_MS) ? r.entry.at : null,
                joinsPrev: near(prev, r),
            };
        });
    });
    // Each row stays one object for as long as it's in the conversation, its fields updated in place, so the list keeps its bubble
    // (and a bubble popping in finishes) instead of drawing it again whenever anything in the conversation changes.
    const [kept, setKept] = createStore<Row[]>([]);
    createComputed(() => setKept(reconcile(rows(), { key: "key" })));

    // Rows are drawn from this one on: the latest at first, and scrolling up to the top draws the ones before them.
    // It counts from the conversation's start, so a row arriving at the end takes none away at the top, where someone may be reading.
    const [from, setFrom] = createSignal(0);
    const visible = createMemo(() => kept.slice(from()));
    // Rows that arrive while the chat is open pop in. A conversation loading (every row new at once) and older rows drawn above don't:
    // the older ones are already in rows(), only drawn later, so they are never new.
    let seen = new Set<string>();
    const arriving = createMemo(() => {
        const keys = rows().map((r) => r.key);
        const fresh = keys.filter((k) => !seen.has(k));
        seen = new Set(keys);
        return new Set(fresh.length === keys.length && keys.length > 1 ? [] : fresh);
    });

    // The chat is held in one of two places: at its end, or at the row someone scrolled up to read.
    let list!: HTMLDivElement;
    let messages!: HTMLDivElement;
    let pinned = true;
    /** the row at the top of the view while someone reads, and how far down the view it sits */
    let reading: { row: Element; top: number } | null = null;

    // A conversation only grows at its end, so another first row is another conversation (or this one's history arriving):
    // it is drawn from its end again, and shown there.
    const firstRow = createMemo(() => rows()[0]?.key);
    createComputed(
        on(firstRow, () => {
            setFrom(Math.max(0, rows().length - PAGE_ROWS));
            pinned = true;
            reading = null;
        }),
    );

    // The typing bubble sits at the end, grouped with the agent's last bubble when that was just now.
    const typingJoins = () => {
        const last = rows().at(-1);
        return !!last && last.side === "them" && !!last.entry && Date.now() - last.entry.at < GROUP_MS;
    };

    // a reply that arrives while the chat is open is felt once, like a text coming in; a conversation loading (every id new) is not a reply
    let known = new Set<string>();
    createEffect(
        on(entryIds, (ids) => {
            const fresh = props.agent.entries.filter((e) => !known.has(e.id));
            if (known.size > 0 && fresh.length < ids.size && fresh.some((e) => e.kind === "agent")) haptic("receive");
            known = ids;
        }),
    );

    // Whatever changes size (a bubble arriving or leaving, a picture loading in one, the message box growing, the keyboard rising,
    // older rows drawn above) the chat is put back in its place before the frame is painted: the end stays at the bottom,
    // or the row being read stays where it was. Nothing else moves the chat, so nothing has to know what might resize.
    /** the sizes the chat was last placed for */
    let viewHeight = 0;
    let contentHeight = 0;
    const resized = () => list.getBoundingClientRect().height !== viewHeight || messages.getBoundingClientRect().height !== contentHeight;
    const look = () => {
        pinned = list.scrollHeight - list.scrollTop - list.clientHeight < END_PX;
        reading = null;
        if (pinned) return;
        const top = list.getBoundingClientRect().top;
        for (const row of messages.children) {
            const box = row.getBoundingClientRect();
            if (box.bottom <= top) continue;
            reading = { row, top: box.top - top };
            break;
        }
    };
    const place = () => {
        const height = list.getBoundingClientRect().height;
        const shrank = height < viewHeight;
        viewHeight = height;
        contentHeight = messages.getBoundingClientRect().height;
        if (pinned) return void (list.scrollTop = list.scrollHeight);
        // only a row that moved is put back: setting the same place again would stop a jump on its way to a quoted message
        const moved = reading?.row.isConnected ? reading.row.getBoundingClientRect().top - list.getBoundingClientRect().top - reading.top : 0;
        if (moved) list.scrollTop += moved;
        // the keyboard rose over a field in the conversation (a sign-in's, a question's): it stays in view
        if (shrank && list.contains(document.activeElement)) document.activeElement?.scrollIntoView({ block: "nearest" });
        look();
    };
    onMount(() => {
        const watch = new ResizeObserver(() => resized() && place());
        watch.observe(list);
        watch.observe(messages);
        onCleanup(() => watch.disconnect());
    });

    // more rows above; what's on screen stays where it was
    const drawMore = (count = PAGE_ROWS) => {
        setFrom((n) => Math.max(0, n - count));
        place();
    };

    const jumpTo = (id: string) => {
        // a quoted message not drawn yet is drawn first, with a few around it
        const i = kept.findIndex((r) => r.key === id);
        if (i >= 0 && i < from()) drawMore(from() - i + PAGE_ROWS / 4);
        const el = messages.querySelector<HTMLElement>(`[data-message="${CSS.escape(id)}"]`);
        // in the middle of the view, or from its first line when it's taller than the view
        el?.scrollIntoView({
            block: el.offsetHeight > list.clientHeight ? "start" : "center",
            behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
    };

    return (
        <MediaProvider files={props.agent.files}>
        <div class={styles.page}>
            {/* the conversation is being compacted: it goes on, and what's sent meanwhile waits for it */}
            <Show when={props.agent.state.chat.compacting}>
                <PaperProgress class={styles.compacting} aria-label={`${name()} is compacting the conversation`} title="Compacting the conversation to save space" />
            </Show>

            <PaperContextMenu open={headerMenu.isOpen()} target={headerMenu.target()} placement={headerMenu.placement()} onClose={() => headerMenu.close()}>
                <PaperContextMenuItem
                    icon="history"
                    onClick={() => {
                        headerMenu.close();
                        setHistoryOpen(true);
                    }}
                >
                    Past conversations
                </PaperContextMenuItem>
                <PaperContextMenuItem
                    icon="add"
                    disabled={!canStartNew()}
                    onClick={() => {
                        headerMenu.close();
                        startNew();
                    }}
                >
                    New conversation
                </PaperContextMenuItem>
            </PaperContextMenu>

            {/* who this is, in the middle, and tapping their name opens their computer and settings; the conversation's buttons on the right,
                folded into one menu when the chat is narrow */}
            <div class={styles.header} ref={header}>
                <div class={styles.start}>{props.switcher}</div>
                <Face class={styles.face} face={props.face} size={AGENT_FACE_PX} frame="sphere" hologram color={props.agent.state.settings?.color} skin={skinFor(props.agent.state.settings?.name)} />
                <div class={styles.who}>
                    <PaperButton variant="text" size="small" class={styles.name} aria-label={`${name()}: computer and settings`} title="Computer and settings" onClick={() => props.onMenu()}>
                        <span class={styles.nameText}>{name()}</span>
                        <PaperIcon>chevron_right</PaperIcon>
                    </PaperButton>
                    <Show when={[props.agent.on(), status()].filter(Boolean).join(" · ")}>
                        {(line) => <PaperText preset="hint">{line()}</PaperText>}
                    </Show>
                </div>
                <div class={styles.side}>
                    <Show
                        when={!compact()}
                        fallback={
                            <PaperButton icon variant="text" aria-label="Conversation menu" title="Conversation menu" onClick={(e) => headerMenu.openBelow(e.currentTarget, { align: "right" })}>
                                more_horiz
                            </PaperButton>
                        }
                    >
                        <PaperButton icon variant="text" aria-label="Past conversations" title="Past conversations" onClick={() => setHistoryOpen(true)}>
                            history
                        </PaperButton>
                        <PaperButton icon variant="text" aria-label="New conversation" title="New conversation" disabled={!canStartNew()} onClick={startNew}>
                            add
                        </PaperButton>
                    </Show>
                </div>
            </div>
            <div
                class={styles.list}
                ref={list}
                onScroll={() => {
                    // a size changed and the chat is about to be placed for it: this is the browser fitting the scroll to the new size, not the reader
                    if (resized()) return;
                    look();
                    if (list.scrollTop < MORE_AT_PX && from() > 0) drawMore();
                }}
            >
                <div class={styles.messages} ref={messages} aria-live="polite">
                    <Show when={rows().length === 0}>
                        <PaperFlex flex center>
                            <PaperEmptyState title={`Say hi to ${name()}`} />
                        </PaperFlex>
                    </Show>
                    <For each={visible()}>
                        {(row) => (
                            <>
                                <Show when={row.stamp !== null}>
                                    <PaperFlex align="center" paddingY="half">
                                        <PaperText preset="hint">
                                            {stampText(row.stamp!)}
                                        </PaperText>
                                    </PaperFlex>
                                </Show>
                                {/* a turn that failed is part of the conversation: its card stays with it, as the requests' do */}
                                <Show when={row.side === "note"}>
                                    <FailedTurn entry={row.entry as Extract<ChatEntry, { kind: "error" }>} />
                                </Show>
                                <Show when={row.side === "card"}>
                                    <SignIn
                                        agent={props.agent}
                                        entry={row.entry as SignInEntry}
                                        name={name()}
                                        draft={draftOf(row.key)}
                                        onDone={() => drafts.delete(row.key)}
                                    />
                                </Show>
                                <Show when={row.side === "access"}>
                                    <AccessRequest agent={props.agent} entry={row.entry as AccessEntry} name={name()} />
                                </Show>
                                <Show when={row.side === "sudo"}>
                                    <SudoRequest agent={props.agent} entry={row.entry as SudoEntry} name={name()} draft={draftOf(row.key)} onDone={() => drafts.delete(row.key)} />
                                </Show>
                                <Show when={row.side === "prompt"}>
                                    <Prompt agent={props.agent} entry={row.entry as PromptEntry} name={name()} draft={draftOf(row.key)} onDone={() => drafts.delete(row.key)} />
                                </Show>
                                <Show when={row.side === "tool-server"}>
                                    <ToolServerRequest agent={props.agent} entry={row.entry as ToolServerEntry} name={name()} />
                                </Show>
                                <Show when={row.side === "tool-sign-in"}>
                                    <ToolSignIn agent={props.agent} entry={row.entry as ToolSignInEntry} name={name()} />
                                </Show>
                                <Show when={row.side === "app"}>
                                    <PageCard entry={row.entry as PageEntry} pages={props.pages} />
                                </Show>
                                <Show when={row.side === "status"}>
                                    <PaperPresence when appear={arriving().has(row.key)} motion="pop">
                                        <StatusLine entry={row.entry as StatusEntry} />
                                    </PaperPresence>
                                </Show>
                                <Show when={row.side === "me" || row.side === "them"}>
                                    <PaperPresence when appear={arriving().has(row.key)} motion="pop">
                                        <Bubble
                                            renderImage={renderAgentImage}
                                            renderLink={renderAgentLink}
                                            row={row}
                                            quoted={(id) => byId(id)}
                                            nameOf={(m) => (m.kind === "user" ? "You" : name())}
                                            onReply={(m) => setReplyTo(m)}
                                            onJump={jumpTo}
                                            onMenu={openMenu}
                                        />
                                    </PaperPresence>
                                </Show>
                            </>
                        )}
                    </For>
                    {/* only while it writes a text or a card: thinking and working show on its face, not as typing */}
                    {/* it pops in like a bubble, and goes at once: the reply it turns into takes its place */}
                    <PaperPresence when={props.agent.state.chat.typing} appear motion="pop" exitClass="">
                        <div class={styles.row} classList={{ [styles.them!]: true, [styles.joinsPrev!]: typingJoins() }} role="status" aria-label={`${name()} is typing`}>
                            <div class={`${styles.bubble} ${styles.typing}`} classList={{ [styles.joinsPrev!]: typingJoins() }} aria-hidden="true">
                                <span class={styles.dot} />
                                <span class={styles.dot} />
                                <span class={styles.dot} />
                            </div>
                        </div>
                    </PaperPresence>
                </div>
            </div>


            <Composer
                agent={props.agent}
                draft={draft()}
                onDraft={setDraft}
                replyTo={replyTo()}
                replyAuthor={(m) => (m.kind === "user" ? "yourself" : name())}
                onCancelReply={() => setReplyTo(null)}
                onSend={() => {
                    // what's sent is shown, even to someone who had scrolled up to read
                    pinned = true;
                    reading = null;
                    place();
                }}
                tray={tray}
            />
            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={() => menu.close()}>
                <Show when={menuOn()?.said}>
                    <PaperContextMenuItem
                        icon="reply"
                        onClick={() => {
                            setReplyTo(menuOn()!.said);
                            menu.close();
                        }}
                    >
                        Reply
                    </PaperContextMenuItem>
                </Show>
                <PaperContextMenuItem
                    icon="content_copy"
                    onClick={() => {
                        copy(menuOn()!.text);
                        menu.close();
                    }}
                >
                    Copy
                </PaperContextMenuItem>
            </PaperContextMenu>
            <History
                agent={props.agent}
                open={historyOpen()}
                onClose={() => setHistoryOpen(false)}
            />
        </div>
        </MediaProvider>
    );
}

const SIDES: Partial<Record<ChatEntry["kind"], Row["side"]>> = { user: "me", agent: "them", "sign-in": "card", access: "access", sudo: "sudo", prompt: "prompt", "tool-server": "tool-server", "tool-sign-in": "tool-sign-in", app: "app", status: "status" };
const sideOf = (e: ChatEntry): Row["side"] => SIDES[e.kind] ?? "note";

/**
 * A turn that failed, as the chat keeps it: a PaperError in the column the agent's requests take, with what went
 * wrong, said every time the chat is opened (a region, not an alert). One kept from before turns had titles is its words alone.
 */
function FailedTurn(props: { entry: Extract<ChatEntry, { kind: "error" }> }) {
    return (
        <PaperFlex direction="row">
            <PaperFlex maxWidth="panel-small" data-message={props.entry.id}>
                <PaperError title={props.entry.title ?? props.entry.text} error={props.entry.title ? props.entry.text : undefined} />
            </PaperFlex>
        </PaperFlex>
    );
}

const TONES: Record<StatusTone, { icon: string; color: string; label: string }> = {
    done: { icon: "check_circle", color: "success-ink", label: "Done" },
    failed: { icon: "cancel", color: "danger-ink", label: "Failed" },
    info: { icon: "info", color: "primary", label: "Info" },
    warning: { icon: "warning", color: "warning", label: "Warning" },
};

/** A status line from the agent: its icon and a few words, outside the bubbles. */
function StatusLine(props: { entry: StatusEntry }) {
    const tone = () => TONES[props.entry.tone];
    return (
        <PaperFlex direction="row" align="center" gap="half" class={styles.status} data-message={props.entry.id}>
            <PaperIcon label={tone().label} style={{ color: getVarCss(tone().color) }}>
                {tone().icon}
            </PaperIcon>
            <PaperText preset="hint">{props.entry.text}</PaperText>
        </PaperFlex>
    );
}

function Bubble(props: {
    row: Row;
    quoted: (id: string) => Said | undefined;
    nameOf: (m: Said) => string;
    onReply: (m: Said) => void;
    onJump: (id: string) => void;
    /** a right click on the bubble: its message, if it's been read, and its text */
    onMenu: (e: MouseEvent, said: Said | null, text: string, bubble: HTMLElement) => void;
    renderImage: (image: MarkdownImage) => JSX.Element | undefined;
    renderLink: (link: MarkdownLink) => JSX.Element | undefined;
}) {
    const entry = () => props.row.entry as Said | null;
    const text = () => entry()?.text ?? props.row.waiting!.text;
    const replyId = () => entry()?.replyTo ?? props.row.waiting?.replyTo;
    const quote = () => (replyId() ? props.quoted(replyId()!) : undefined);
    const me = () => props.row.side === "me";
    // a finger drags a bubble toward the middle to answer it
    const swipe = createSwipeReply({
        toward: () => (me() ? -1 : 1),
        enabled: () => !!entry(),
        onArm: () => haptic("light"),
        onReply: () => props.onReply(entry()!),
    });
    // the files sent with the text: the user's, or the agent's from send_message
    const attachments = () => (entry() ? entry()!.attachments : props.row.waiting?.attachments) ?? [];

    return (
        <div
            class={styles.row}
            classList={{ [styles.me!]: me(), [styles.them!]: !me(), [styles.joinsPrev!]: props.row.joinsPrev }}
            data-message={props.row.key}
            data-paper-no-swipe-back
            {...swipe.handlers}
        >
            <Show when={swipe.active()}>
                <PaperIcon class={styles.swipeIcon} style={{ opacity: swipe.progress() }} aria-hidden="true">
                    reply
                </PaperIcon>
            </Show>
            <div class={styles.bubbleWrap} classList={{ [styles.swiping!]: swipe.active() }} style={{ transform: `translateX(${swipe.offset()}px)` }}>
                <div
                    class={styles.bubble}
                    data-selectable="true"
                    onContextMenu={(e) => props.onMenu(e, entry(), text(), e.currentTarget)}
                    classList={{ [styles.joinsPrev!]: props.row.joinsPrev }}>
                    <Show when={replyId()}>
                        <button
                            type="button"
                            class={styles.quote}
                            disabled={!quote()}
                            onClick={() => quote() && props.onJump(quote()!.id)}
                            aria-label={quote() ? `Replying to ${props.nameOf(quote()!)}: ${quote()!.text}` : "Replying to an earlier message"}
                        >
                            <span class={styles.quoteWho}>{quote() ? props.nameOf(quote()!) : "Earlier message"}</span>
                            <span class={styles.quoteText}>{quote()?.text ?? ""}</span>
                        </button>
                    </Show>
                    <Show
                        when={me()}
                        fallback={
                            <>
                                <PaperMarkdown class={styles.markdown} text={text()} renderImage={props.renderImage} renderLink={props.renderLink} />
                                <Show when={attachments().length}>
                                    <AttachmentList class={styles.attachments} list={attachments()} />
                                </Show>
                            </>
                        }
                    >
                        <Show when={attachments().length}>
                            <AttachmentList class={styles.attachments} list={attachments()} />
                        </Show>
                        <Show when={text()}>
                            <PaperText preset="body" class={styles.plain}>
                                {text()}
                            </PaperText>
                        </Show>
                    </Show>
                </div>
                <Show when={entry()}>
                    <PaperButton icon size="tiny" variant="text" class={styles.replyButton} aria-label="Reply" title="Reply" onClick={() => props.onReply(entry()!)}>
                        reply
                    </PaperButton>
                </Show>
            </div>
        </div>
    );
}
