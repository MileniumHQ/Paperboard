import { createEffect, createSignal, on, Show } from "solid-js";
import { createRead, PaperButton, PaperCheckbox, PaperFlex, PaperInput, PaperModal, PaperSettingItem, showError } from "@mileniumhq/paperui";
import { shellIpc } from "../../lib/shell";

/**
 * The end of Paperboard's endpoints: the folder its data is in, and Change,
 * which restarts Paperboard in another one, moving the data there or not.
 */
export default function DataDirSetting() {
    const state = createRead(() => shellIpc().invoke("data-dir"));
    const [open, setOpen] = createSignal(false);
    const description = () => {
        const now = state.value();
        if (!now) return state.error() ?? "";
        return now.movable ? now.dir : `${now.dir} · ${now.why}`;
    };
    return (
        <>
            <PaperSettingItem title="Paperboard folder" description={description()}>
                <Show when={state.value()?.movable}>
                    <PaperButton aria-label="Change the Paperboard folder" onClick={() => setOpen(true)}>
                        Change
                    </PaperButton>
                </Show>
            </PaperSettingItem>
            <Show when={state.value()}>{(now) => <DataDirModal open={open()} current={now().dir} onClose={() => setOpen(false)} />}</Show>
        </>
    );
}

function DataDirModal(props: { open: boolean; current: string; onClose: () => void }) {
    const [dir, setDir] = createSignal("");
    const [migrate, setMigrate] = createSignal(true);
    const [refusal, setRefusal] = createSignal<string | null>(null);
    const [restarting, setRestarting] = createSignal(false);
    // each opening starts from the folder in use
    createEffect(
        on(
            () => props.open,
            (open) => {
                if (!open) return;
                setDir(props.current);
                setMigrate(true);
                setRefusal(null);
            },
        ),
    );

    // what the folder is checked against is what was typed last: an older answer loses
    let asked = 0;
    async function check(): Promise<string | null> {
        const ask = ++asked;
        const why = dir() === props.current ? "That's the folder Paperboard uses now." : await shellIpc().invoke("data-dir-check", { dir: dir(), migrate: migrate() });
        if (ask === asked) setRefusal(why);
        return why;
    }
    createEffect(
        on(
            [dir, migrate],
            () => {
                if (!props.open) return;
                // back to the folder in use: nothing to say yet, and an answer still on its way is old
                if (dir() === props.current) {
                    asked++;
                    setRefusal(null);
                    return;
                }
                void check().catch((err) => showError("Couldn't check that folder", err));
            },
            { defer: true },
        ),
    );

    async function choose() {
        try {
            const picked = await shellIpc().invoke("pick-folder", { title: "Paperboard folder", defaultPath: dir() || props.current });
            if (picked) setDir(picked);
        } catch (err) {
            showError("Couldn't open the folder picker", err);
        }
    }

    async function restart() {
        setRestarting(true);
        try {
            if (await check()) return;
            await shellIpc().invoke("data-dir-change", { dir: dir(), migrate: migrate() });
        } catch (err) {
            showError("Couldn't change the Paperboard folder", err);
        } finally {
            setRestarting(false);
        }
    }

    return (
        <PaperModal
            open={props.open}
            onClose={props.onClose}
            title="Paperboard folder"
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={props.onClose}>
                        Cancel
                    </PaperButton>
                    <PaperButton variant="primary" disabled={restarting()} onClick={() => void restart()}>
                        Restart
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="full" fullWidth>
                <PaperInput
                    label="Folder"
                    fullWidth
                    value={dir()}
                    error={refusal() ?? undefined}
                    invalid={refusal() !== null}
                    onInput={(e) => setDir(e.currentTarget.value)}
                    onKeyDown={(e) => {
                        if (e.key !== "Enter") return;
                        e.preventDefault();
                        void restart();
                    }}
                    action={<PaperButton onClick={() => void choose()}>Choose…</PaperButton>}
                />
                <PaperCheckbox label="Migrate current directory?" description="This requires a restart." checked={migrate()} onChange={setMigrate} />
            </PaperFlex>
        </PaperModal>
    );
}
