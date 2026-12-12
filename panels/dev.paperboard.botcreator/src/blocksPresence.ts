// A bot does what its project in Blocks says, so without Blocks on its
// computer a bot does nothing. The computer is asked whether it has Blocks,
// and again whenever its panels change.
import { createEffect, createSignal, on, onCleanup } from "solid-js";
import { panelsApi } from "@mileniumhq/paperapi";
import { showError } from "@mileniumhq/paperui";
import { t } from "./lang";

export const BLOCKS_PANEL_ID = "dev.paperboard.blocks";

/** Whether the computer has Blocks; undefined until it answers, or while there's no computer to ask. */
export function createHasBlocks(computer: () => string | undefined): () => boolean | undefined {
    const [has, setHas] = createSignal<boolean>();
    createEffect(on(computer, (id) => {
        setHas(undefined);
        if (!id) return;
        // only the newest read of this computer's panels says what it has
        let asked = 0;
        const read = () => {
            const mine = ++asked;
            panelsApi.list(id).then(
                (panels) => { if (mine === asked) setHas(panels.some((panel) => panel.id === BLOCKS_PANEL_ID)); },
                (err) => { if (mine === asked) showError(t("blocksPresence.checkFailed"), err); },
            );
        };
        read();
        onCleanup(panelsApi.onChanged(read, id));
        onCleanup(() => { asked++; });
    }));
    return has;
}
