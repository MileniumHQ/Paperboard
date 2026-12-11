import { For, Show, onCleanup, onMount, type JSX } from "solid-js";
import { PaperIcon, haptic } from "@mileniumhq/paperui";
import { MarketingButton, MarketingSurface, MarketingText, createIconPlay } from "@mileniumhq/paperui/marketing";
import "@mileniumhq/paperui/marketing.css";
import paperboardIcon from "../../assets/Paperboard.png";
import libraryIcon from "../../assets/PanelLibrary.png";
import actionsIcon from "../../assets/welcome/actions.png";
import aiIcon from "../../assets/welcome/ai.png";
import botcreatorIcon from "../../assets/welcome/botcreator.png";
import gameserverIcon from "../../assets/welcome/gameserver.png";
import terminalIcon from "../../assets/welcome/terminal.png";
import { logToMain } from "../../lib/shell";
import styles from "./MobileWelcome.module.css";
import { t } from "../../../../shared/lang";

const ICONS = [paperboardIcon, gameserverIcon, terminalIcon, actionsIcon, botcreatorIcon, libraryIcon, aiIcon];
/** ms between felt impacts, so a pile-up is a patter, not a buzz */
const IMPACT_GAP_MS = 160;
/** px the title is lettered at */
const TITLE_SIZE = 52;

// A phone runs no panels of its own: until it is paired with a computer,
// the whole screen is this welcome, the way an app opens on its sign-in.
// It is a page of the site's own look (PaperUI Marketing), down to the
// paper icons you can fling.
export default function MobileWelcome(props: {
    onAdd: () => void;
    /** the paired computers couldn't be read; they may exist */
    loadFailed?: boolean;
    onRetryLoad?: () => void;
}): JSX.Element {
    let field: HTMLElement | undefined;
    let copy: HTMLDivElement | undefined;
    const icons: HTMLImageElement[] = [];

    onMount(() => {
        if (!field || !copy) return;
        let lastImpact = 0;
        const play = createIconPlay(field, icons, {
            size: icons[0]?.getBoundingClientRect().width || 72,
            avoid: () => (copy ? [copy] : []),
            reduceMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.hasAttribute("data-paperui-motion"),
            onImpact: () => {
                const now = performance.now();
                if (now - lastImpact < IMPACT_GAP_MS) return;
                lastImpact = now;
                haptic("selection");
            },
            onTap: () => haptic("light"),
        });
        play.ready.catch((err) => {
            // quiet: the field says the toy is unavailable and hides the icons; the page still works
            logToMain("warn", "The welcome's icons couldn't be placed:", err);
        });
        onCleanup(play.stop);
    });

    return (
        <MarketingSurface class={styles.surface}>
            <main ref={field} class={styles.welcome} aria-labelledby="mobile-welcome-title">
                <div ref={copy} class={styles.copy}>
                    <div class={styles.heading}>
                        {/* strings: brand name */}
                        <MarketingText as="h1" id="mobile-welcome-title" text="Paperboard" size={TITLE_SIZE} />
                        <p class={styles.subtitle}>{t("mobileWelcome.subtitle")}</p>
                    </div>
                    <Show when={props.loadFailed}>
                        <div class={styles.failure} role="alert">
                            <p>{t("mobileWelcome.loadFailed")}</p>
                            <MarketingButton variant="text" onClick={() => props.onRetryLoad?.()}>
                                <PaperIcon>refresh</PaperIcon>
                                {t("common.tryAgain")}
                            </MarketingButton>
                        </div>
                    </Show>
                    {/* Add Computer stays above a tossed icon, so it can always be tapped */}
                    <MarketingButton size="large" class={styles.action} onClick={() => props.onAdd()}>
                        <PaperIcon>add</PaperIcon>
                        {t("computers.add")}
                    </MarketingButton>
                </div>
                <For each={ICONS}>
                    {(src) => <img ref={(el) => icons.push(el)} class={styles.icon} src={src} alt="" aria-hidden="true" draggable={false}
                        // the browser's own long press (save image) isn't for a toy; touch hold's synthetic one passes
                        onContextMenu={(e) => { if (e.isTrusted) e.preventDefault(); }} />}
                </For>
            </main>
        </MarketingSurface>
    );
}
