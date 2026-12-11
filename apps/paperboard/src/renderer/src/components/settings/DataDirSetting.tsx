import { createEffect, createSignal, on, Show } from "solid-js";
import { createRead, PaperButton, PaperCheckbox, PaperFlex, PaperInput, PaperModal, PaperSettingItem, showError } from "@mileniumhq/paperui";
import { shellIpc } from "../../lib/shell";
import { t } from "../../../../shared/lang";

/**
 * Settings › General's Paperboard folder: the folder its data is in, and
 * Change, which restarts Paperboard in another folder, moving the data there
 * or not. Change shows only where the folder is this app's own to move.
 */
export default function DataDirSetting() {
    const state = createRead(() => shellIpc().invoke("data-dir"));
    const [open, setOpen] = createSignal(false);
    return (
        <>
            <PaperSettingItem title={t("dataDir.title")} description={state.value()?.dir ?? state.error() ?? ""}>
                <Show when={state.value()?.movable}>
                    <PaperButton variant="outline" aria-label={t("dataDir.changeLabel")} onClick={() => setOpen(true)}>
                        {t("dataDir.change")}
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
        const why = dir() === props.current ? t("dataDir.inUse") : await shellIpc().invoke("data-dir-check", { dir: dir(), migrate: migrate() });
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
                void check().catch((err) => showError(t("dataDir.checkFailed"), err));
            },
            { defer: true },
        ),
    );

    async function choose() {
        try {
            const picked = await shellIpc().invoke("pick-folder", { title: t("dataDir.title"), defaultPath: dir() || props.current });
            if (picked) setDir(picked);
        } catch (err) {
            showError(t("dataDir.pickerFailed"), err);
        }
    }

    async function restart() {
        // Enter while a restart is on its way
        if (restarting()) return;
        setRestarting(true);
        try {
            if (await check()) return;
            await shellIpc().invoke("data-dir-change", { dir: dir(), migrate: migrate() });
        } catch (err) {
            showError(t("dataDir.changeFailed"), err);
        } finally {
            setRestarting(false);
        }
    }

    return (
        <PaperModal
            open={props.open}
            onClose={props.onClose}
            title={t("dataDir.title")}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={props.onClose}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperButton variant="primary" disabled={restarting()} onClick={() => void restart()}>
                        {t("dataDir.restart")}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="full" fullWidth>
                <PaperInput
                    label={t("dataDir.folder")}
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
                    action={<PaperButton variant="outline" onClick={() => void choose()}>{t("dataDir.choose")}</PaperButton>}
                />
                <PaperCheckbox label={t("dataDir.migrate")} description={t("dataDir.migrateHint")} checked={migrate()} onChange={setMigrate} />
            </PaperFlex>
        </PaperModal>
    );
}
