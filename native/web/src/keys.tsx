// The keys a phone's keyboard doesn't have, over it while a terminal is typed in. Ctrl and Alt wait
// for the next key.
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { createPaperMobile, PaperButton, PaperFlex, PaperIcon } from "@mileniumhq/paperui";
import { bytesOfKey, NOTHING, typedWith, type Held, type Named } from "./typed";
import { say } from "./words";
import type { View } from "./view";

// What fits a phone without scrolling is what a shell needs most
const KEYS: { does: Named | keyof Held | "paste" | "copy"; icon?: string }[] = [
    { does: "esc" },
    { does: "tab" },
    { does: "ctrl" },
    { does: "left", icon: "arrow_back" },
    { does: "down", icon: "arrow_downward" },
    { does: "up", icon: "arrow_upward" },
    { does: "right", icon: "arrow_forward" },
    { does: "paste", icon: "content_paste" },
    { does: "copy", icon: "content_copy" },
    { does: "alt" },
];
const TYPED = { "|": "pipe", "~": "tilde", "/": "slash", "-": "dash" };
const LAST: Named[] = ["home", "end", "pageUp", "pageDown"];

export function Keys(props: { view: View }) {
    const mobile = createPaperMobile();
    const [typing, setTyping] = createSignal(false);
    const [covered, setCovered] = createSignal(0);
    const [held, setHeld] = createSignal(NOTHING);
    const shown = () => mobile() && typing();
    const read = () => {
        const field = document.activeElement;
        setTyping(!!field?.classList.contains("xterm-helper-textarea") && [...props.view.screens.values()].some((own) => own.host.contains(field)));
    };
    // The keyboard is as tall as the page has room that isn't seen
    const measure = () => setCovered(Math.max(0, Math.round(innerHeight - visualViewport!.offsetTop - visualViewport!.height)));
    onMount(() => {
        // Between two of them, neither has it for a moment
        const lost = () => setTimeout(read);
        document.addEventListener("focusin", read);
        document.addEventListener("focusout", lost);
        visualViewport!.addEventListener("resize", measure);
        visualViewport!.addEventListener("scroll", measure);
        onCleanup(() => {
            document.removeEventListener("focusin", read);
            document.removeEventListener("focusout", lost);
            visualViewport!.removeEventListener("resize", measure);
            visualViewport!.removeEventListener("scroll", measure);
        });
        read();
        measure();
    });
    createEffect(on(shown, (now) => now || setHeld(NOTHING)));
    props.view.turn = (text) => {
        const turned = typedWith(text, held());
        if (turned !== undefined) setHeld(NOTHING);
        return turned ?? text;
    };

    const press = (does: (typeof KEYS)[number]["does"]) => {
        const screen = props.view.front;
        if (does === "ctrl" || does === "alt") setHeld((now) => ({ ...now, [does]: !now[does] }));
        else if (does === "paste") void screen?.pasteCopied();
        else if (does === "copy") void (screen?.term.hasSelection() ? screen.copy() : screen?.copyOutput());
        else {
            screen?.term.input(bytesOfKey(does, screen.term.modes.applicationCursorKeysMode, held()));
            setHeld(NOTHING);
        }
        screen?.term.focus();
    };
    const key = (label: string, name: string, onClick: () => void, icon?: string, isHeld?: () => boolean) => (
        <PaperButton size="small" variant={isHeld?.() ? "primary" : "outline"} icon={!!icon} aria-label={name} aria-pressed={isHeld?.()} title={name} style={{ "flex-shrink": 0 }} onClick={onClick}>
            {icon ? <PaperIcon symbol={icon} /> : label}
        </PaperButton>
    );
    return (
        <Show when={shown()}>
            <PaperFlex
                direction="row"
                align="center"
                gap="half"
                padding="half"
                fullWidth
                background="surface-sunken"
                role="toolbar"
                aria-label={say("paperui", "phoneKeys.label")}
                // The keyboard goes when a press takes the cursor from the screen
                onMouseDown={(event: MouseEvent) => event.preventDefault()}
            >
                <PaperFlex direction="row" align="center" gap="half" flex minWidth={0} overflowX="auto">
                    <For each={KEYS}>
                        {({ does, icon }) =>
                            key(
                                icon ? "" : say("paperui", `phoneKeys.${does}`),
                                say("paperui", does === "paste" ? "terminal.paste" : `phoneKeys.${["esc", "ctrl", "copy"].includes(does) ? `${does}Name` : does}`),
                                () => press(does),
                                icon,
                                does === "ctrl" || does === "alt" ? () => held()[does] : undefined,
                            )
                        }
                    </For>
                    <For each={Object.entries(TYPED)}>
                        {([char, name]) =>
                            key(char, say("paperui", `phoneKeys.${name}`), () => {
                                props.view.front?.term.input(char);
                                props.view.front?.term.focus();
                            })
                        }
                    </For>
                    <For each={LAST}>
                        {(does) => key(say("paperui", `phoneKeys.${does}`), say("paperui", `phoneKeys.${does.startsWith("page") ? `${does}Name` : does}`), () => press(does))}
                    </For>
                </PaperFlex>
                {key("", say("paperui", "phoneKeys.hide"), () => (document.activeElement as HTMLElement).blur(), "keyboard_hide")}
            </PaperFlex>
            <div style={{ height: `${covered()}px`, "flex-shrink": 0 }} />
        </Show>
    );
}
