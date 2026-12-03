// The message box: a growing text field and a send button, like any messages
// app. Replying to a bubble shows what it answers above the box; files picked
// with the clip, pasted or dropped wait in a tray above it. Everything else
// (the model, the computer) lives in the menu and settings.

import { For, Show, createEffect, createSignal, on, onCleanup } from "solid-js";
import { PaperButton, PaperEffect, PaperIcon, PaperPreviewThumbnail, createPaperMobile, haptic, showError } from "@mileniumhq/paperui";
import { LIMITS, type ChatEntry } from "../contract";
import type { Agent } from "../lib/agent";
import type { Tray } from "./tray";
import styles from "./Composer.module.css";

/** a message said in the chat, which another can answer */
type Said = Extract<ChatEntry, { kind: "user" | "agent" }>;

/** the computers a message is on its way to the agent of */
const sending = new Set<string>();

export default function Composer(props: {
    agent: Agent;
    draft: string;
    onDraft: (text: string) => void;
    /** the bubble being answered */
    replyTo: Said | null;
    /** a message is leaving: the chat goes to its end to show it */
    onSend: () => void;
    replyAuthor: (m: Said) => string;
    onCancelReply: () => void;
    tray: Tray;
}) {
    const name = () => props.agent.name();
    // mobile mode: a phone's keyboard has no Shift+Enter, so Enter breaks the line there
    const mobile = createPaperMobile();

    const [dragging, setDragging] = createSignal(false);
    let field!: HTMLTextAreaElement;
    let sizer!: HTMLTextAreaElement;
    let picker!: HTMLInputElement;

    const tray = () => props.tray;
    const ready = () => !tray().uploading() && !tray().failed() && (!!props.draft.trim() || tray().sendable().length > 0);
    const attach = (files: File[]) => {
        if (!files.length) return;
        const refused = tray().add(files);
        if (refused) showError("Couldn't add every file", refused);
    };

    // One message leaves at a time: a second press (a double tap, Ctrl+Enter held) while one is on its way sends nothing.
    // What was sent is taken off the box once the service has it; what was typed or added meanwhile stays.
    // (kept by computer: another agent shown meanwhile takes the box away, and it comes back with the same text)
    let gone = false;
    onCleanup(() => (gone = true));
    const send = () => {
        if (!ready()) return;
        return deliver(props.draft, props.replyTo, tray().sendable());
    };
    const deliver = async (draft: string, reply: Said | null, sent: { key: string; id: string }[]) => {
        const { computer } = props.agent;
        if (sending.has(computer)) return;
        sending.add(computer);
        // felt as the message leaves, not once the service has it
        haptic("send");
        props.onSend();
        try {
            await props.agent.calls.send({ text: draft.trim(), replyTo: reply?.id, attachments: sent.map((c) => c.id) });
            props.onDraft(props.draft.startsWith(draft) ? props.draft.slice(draft.length).trimStart() : props.draft);
            for (const c of sent) tray().remove(c.key);
            if (props.replyTo === reply) props.onCancelReply();
        } catch (e) {
            // the box that sent it may be gone by then, with its files: the message itself goes again, unless its text went since
            const retry = () => void (!gone ? send() : props.draft === draft ? deliver(draft, reply, sent) : undefined);
            showError("Couldn't send the message", e, { retry });
        } finally {
            sending.delete(computer);
        }
    };

    // Grows with the text up to its max-height, then scrolls; a sent message clears it from outside.
    // The text is measured in the field's twin, which sits outside the layout. Measuring in the field itself means collapsing it first:
    // for that moment the chat above is taller, the browser moves the chat's scroll to fit, and it doesn't come back.
    // The field's height only ever goes from one length to the next, so it can be eased.
    const resize = () => {
        sizer.style.width = getComputedStyle(field).width;
        sizer.value = field.value;
        field.style.height = `${sizer.scrollHeight}px`;
        // typing at the end keeps the end in view, once the field is as tall as it gets
        if (field.selectionEnd === field.value.length) field.scrollTop = field.scrollHeight;
    };
    createEffect(on(() => props.draft, () => queueMicrotask(resize)));
    // A button pressed beside the box leaves the cursor in it, so a phone's keyboard stays up.
    // The cursor moves on mousedown, and a finger's tap makes one too; stopping pointerdown only holds it for a mouse.
    const keepFocus = (e: MouseEvent) => {
        if (document.activeElement === field) e.preventDefault();
    };
    // The clip opens the system's picker, which on a phone takes the whole screen. If the cursor was in the box and the picker took it,
    // it goes back in once the picker has closed, with files or without, and the page is in front again.
    let typing = false;
    const resume = () => field.focus();
    const pick = () => {
        typing = document.activeElement === field;
        picker.click();
    };
    const picked = () => {
        if (!typing) return;
        typing = false;
        // a phone can report its picker closed before the page is in front again
        if (document.hasFocus()) resume();
        else window.addEventListener("focus", resume, { once: true });
    };
    onCleanup(() => window.removeEventListener("focus", resume));
    // choosing to reply puts the cursor in the box
    createEffect(on(() => props.replyTo, (to) => to && field.focus()));

    return (
        <div class={styles.Composer}>
            <Show when={props.replyTo}>
                {(to) => (
                    <div class={styles.reply}>
                        <PaperIcon class={styles.replyIcon}>reply</PaperIcon>
                        <div class={styles.replyBody}>
                            <span class={styles.replyWho}>Replying to {props.replyAuthor(to())}</span>
                            <span class={styles.replyText}>{to().text}</span>
                        </div>
                        <PaperButton icon size="tiny" variant="text" aria-label="Cancel reply" title="Cancel reply" onClick={props.onCancelReply}>
                            close
                        </PaperButton>
                    </div>
                )}
            </Show>

            <Show when={tray().chips().length}>
                <ul class={styles.tray} aria-label="Files to send">
                    <For each={tray().chips()}>
                        {(chip) => (
                            <li class={styles.chip} classList={{ [styles.chipFailed!]: !!chip.error }} title={chip.error ?? chip.name}>
                                <Show when={!chip.error} fallback={<PaperIcon class={styles.chipIcon}>error</PaperIcon>}>
                                    <PaperPreviewThumbnail class={styles.chipThumb} src={chip.url} name={chip.name} type={chip.type} fit="cover" aria-hidden="true" />
                                </Show>
                                <span class={styles.chipName}>{chip.error ? `${chip.name}: ${chip.error}` : chip.name}</span>
                                <Show when={!chip.file && !chip.error}>
                                    <progress class={styles.chipProgress} value={chip.progress} max={1} aria-label={`Uploading ${chip.name}`} />
                                </Show>
                                <PaperButton icon size="tiny" variant="text" aria-label={`Remove ${chip.name}`} title="Remove" onClick={() => tray().remove(chip.key)}>
                                    close
                                </PaperButton>
                            </li>
                        )}
                    </For>
                </ul>
            </Show>

            <div
                class={styles.box}
                classList={{ [styles.dragging!]: dragging() }}
                onDragOver={(e) => {
                    if (!e.dataTransfer?.types.includes("Files")) return;
                    e.preventDefault();
                    setDragging(true);
                }}
                onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
                }}
                onDrop={(e) => {
                    setDragging(false);
                    if (!e.dataTransfer?.files.length) return;
                    e.preventDefault();
                    attach([...e.dataTransfer.files]);
                }}
            >
                <input
                    ref={picker}
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => {
                        attach([...(e.currentTarget.files ?? [])]);
                        e.currentTarget.value = "";
                        picked();
                    }}
                    on:cancel={picked}
                />
                <PaperButton icon size="small" variant="text" aria-label="Attach files" title="Attach files" onMouseDown={keepFocus} onClick={pick}>
                    attach_file
                </PaperButton>
                <textarea
                    ref={field}
                    class={styles.field}
                    rows={1}
                    value={props.draft}
                    maxLength={LIMITS.message}
                    placeholder={`Message ${name()}`}
                    aria-label={`Message ${name()}`}
                    onInput={(e) => props.onDraft(e.currentTarget.value)}
                    onPaste={(e) => {
                        const files = [...(e.clipboardData?.files ?? [])];
                        if (!files.length) return;
                        e.preventDefault();
                        attach(files);
                    }}
                    onKeyDown={(e) => {
                        // on a desktop Enter sends and Shift+Enter breaks the line; on a phone Enter breaks
                        // the line and the send button sends. Ctrl or Cmd+Enter sends on either
                        if (e.key === "Enter" && !e.isComposing && (e.ctrlKey || e.metaKey || (!mobile() && !e.shiftKey))) {
                            e.preventDefault();
                            void send();
                        }
                        if (e.key === "Escape" && props.replyTo) props.onCancelReply();
                    }}
                />
                <textarea ref={sizer} class={`${styles.field} ${styles.sizer}`} aria-hidden="true" tabIndex={-1} readOnly />
                <PaperEffect variant="primary" disabled={!ready()}>
                    <PaperButton
                        icon
                        size="small"
                        variant="primary"
                        disabled={!ready()}
                        onMouseDown={keepFocus}
                        onClick={() => void send()}
                        aria-label="Send"
                        title={tray().uploading() ? "Waiting for files to upload" : tray().failed() ? "Remove the files that didn't upload" : "Send"}
                    >
                        arrow_upward
                    </PaperButton>
                </PaperEffect>
            </div>

        </div>
    );
}
