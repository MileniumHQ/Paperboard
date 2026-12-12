import { createEffect, createSignal, For, on, onCleanup, onMount, type Component } from "solid-js";
import { PaperButton, PaperFlex, PaperGrid, PaperMediaCard, PaperModal, PaperText, showError } from "@mileniumhq/paperui";
import { panelPermissionsApi } from "../../lib/shell";
import type { PanelPermission, PermissionAsk, ScreenPick, SystemBlock } from "../../../../shared/panelPermissions";
import { t } from "../../../../shared/lang";

const noun = (permission: PanelPermission): string =>
    ({
        microphone: t("permissions.microphone"),
        camera: t("permissions.camera"),
        screen: t("permissions.screen"),
    })[permission];

/** "microphone", "microphone and camera" */
export function permissionsText(permissions: PanelPermission[]): string {
    const nouns = permissions.map(noun);
    return nouns.length <= 1 ? (nouns[0] ?? "") : t("common.listAnd", { items: nouns.slice(0, -1).join(t("common.listSeparator")), last: nouns[nouns.length - 1]! });
}

const systemPath = (platform: SystemBlock["platform"]): { name: string; settings: (what: string) => string } =>
    ({
        // strings: brand name
        darwin: { name: "macOS", settings: (what: string) => t("permissions.macSettings", { section: what }) },
        // strings: brand name
        win32: { name: "Windows", settings: (what: string) => t("permissions.windowsSettings", { section: what }) },
    })[platform];

const systemSection = (permission: PanelPermission): string =>
    ({
        microphone: t("permissions.sectionMicrophone"),
        camera: t("permissions.sectionCamera"),
        screen: t("permissions.sectionScreen"),
    })[permission];

type Question = { kind: "ask"; ask: PermissionAsk } | { kind: "pick"; pick: ScreenPick } | { kind: "system"; block: SystemBlock };

// What panels ask of you: whether one may use your microphone, camera or
// screen (asked once per panel, the answer kept), what screen to share, and
// when the system itself blocks Paperboard. One question at a time, in
// order. A permission Paperboard couldn't decide is refused, and a toast
// says why.
const PanelPermissionPrompt: Component<{ panelName: (computerId: string, panelId: string) => string }> = (props) => {
    const [queue, setQueue] = createSignal<Question[]>([]);
    const [busy, setBusy] = createSignal(false);
    const current = () => queue()[0] ?? null;
    const push = (q: Question) => setQueue((list) => [...list, q]);
    const next = () => setQueue((list) => list.slice(1));

    onMount(() => {
        const offs = [
            panelPermissionsApi.onAsk((ask) => push({ kind: "ask", ask })),
            panelPermissionsApi.onScreenPick((pick) => push({ kind: "pick", pick })),
            panelPermissionsApi.onSystemBlock((block) => push({ kind: "system", block })),
            panelPermissionsApi.onFailure((failure) =>
                showError(
                    t("permissions.failedTitle", { name: name(failure), what: permissionsText(failure.permissions) }),
                    t("permissions.failedMessage", { reason: failure.message }),
                ),
            ),
        ];
        onCleanup(() => offs.forEach((off) => off()));
    });

    // a question leaves the queue once, by its id: an answer that lands after
    // the dialog was closed must not take the next question with it
    const settle = (askId: string) => setQueue((list) => list.filter((q) => q.kind === "system" || (q.kind === "ask" ? q.ask.askId : q.pick.askId) !== askId));

    // one answer per question: a dialog closed while its answer is on the
    // way (Escape after Allow) must not send a second one. One that didn't
    // go through keeps the question open, to answer again, or to close.
    const answer = async (askId: string, value: string | null) => {
        if (busy()) return;
        setBusy(true);
        try {
            await panelPermissionsApi.answer(askId, value);
            settle(askId);
        } catch (err) {
            showError(t("permissions.answerFailed"), err);
        } finally {
            setBusy(false);
        }
    };

    // Closing is never held up by an answer: the question goes at once, and
    // main is told it went unanswered (nothing is remembered, and the panel
    // is refused this time). If that doesn't go through, a toast says so.
    const close = async (askId: string) => {
        settle(askId);
        if (busy()) return;
        try {
            await panelPermissionsApi.answer(askId, null);
        } catch (err) {
            showError(t("permissions.closeFailed"), err);
        }
    };

    const openSettings = async (permission: PanelPermission) => {
        try {
            await panelPermissionsApi.openSystemSettings(permission);
            next();
        } catch (err) {
            showError(t("permissions.settingsFailed"), err);
        }
    };

    const name = (q: { computerId: string; panelId: string } | null) => (q ? props.panelName(q.computerId, q.panelId) : "");

    // each modal stays mounted and keeps showing its last question while it
    // fades out; open says whether that question is the current one
    const asking = () => {
        const q = current();
        return q?.kind === "ask" ? q.ask : null;
    };
    const picking = () => {
        const q = current();
        return q?.kind === "pick" ? q.pick : null;
    };
    const blocked = () => {
        const q = current();
        return q?.kind === "system" ? q.block : null;
    };
    const [ask, setAsk] = createSignal<PermissionAsk | null>(null);
    const [pick, setPick] = createSignal<ScreenPick | null>(null);
    const [block, setBlock] = createSignal<SystemBlock | null>(null);
    createEffect(on(asking, (q) => q && setAsk(q)));
    createEffect(on(picking, (q) => q && setPick(q)));
    createEffect(on(blocked, (q) => q && setBlock(q)));
    const system = () => systemPath(block()?.platform ?? "darwin");
    const blockedNoun = () => noun(block()?.permission ?? "microphone");

    return (
        <>
            <PaperModal
                open={asking() !== null}
                size="small"
                title={t("permissions.askTitle", { name: name(ask()), what: permissionsText(ask()?.permissions ?? []) })}
                onClose={() => void close(ask()!.askId)}
                footer={
                    <>
                        <PaperButton variant="text" disabled={busy()} onClick={() => void answer(ask()!.askId, "denied")}>
                            {t("permissions.dontAllow")}
                        </PaperButton>
                        <PaperButton disabled={busy()} onClick={() => void answer(ask()!.askId, "allowed")}>
                            {t("permissions.allow")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="text">{t("permissions.remembers", { name: name(ask()) })}</PaperText>
            </PaperModal>

            <PaperModal
                open={picking() !== null}
                size="large"
                title={t("permissions.shareTitle", { name: name(pick()) })}
                onClose={() => void close(pick()!.askId)}
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => void close(pick()!.askId)}>
                            {t("common.cancel")}
                        </PaperButton>
                    </>
                }
            >
                <PaperFlex direction="column" gap="full">
                    <PaperText preset="text">{t("permissions.shareHint", { name: name(pick()) })}</PaperText>
                    <PaperGrid>
                        <For each={pick()?.sources ?? []}>
                            {(source) => (
                                <PaperMediaCard
                                    banner={source.thumbnail}
                                    bannerAlt=""
                                    title={source.name}
                                    interactive
                                    disabled={busy()}
                                    onClick={() => void answer(pick()!.askId, source.id)}
                                />
                            )}
                        </For>
                    </PaperGrid>
                </PaperFlex>
            </PaperModal>

            <PaperModal
                open={blocked() !== null}
                size="small"
                title={t("permissions.blockedTitle", { system: system().name, what: blockedNoun() })}
                onClose={next}
                footer={
                    <>
                        <PaperButton variant="text" onClick={next}>
                            {t("common.close")}
                        </PaperButton>
                        <PaperButton onClick={() => void openSettings(block()!.permission)}>{t("permissions.openSettings")}</PaperButton>
                    </>
                }
            >
                <PaperText preset="text">
                    {t("permissions.blockedMessage", {
                        name: name(block()),
                        what: blockedNoun(),
                        system: system().name,
                        settings: system().settings(systemSection(block()?.permission ?? "microphone")),
                    })}
                </PaperText>
            </PaperModal>
        </>
    );
};

export default PanelPermissionPrompt;
