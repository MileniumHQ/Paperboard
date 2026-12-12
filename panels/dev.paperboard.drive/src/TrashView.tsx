// What was deleted on every computer, until it's put back, emptied, or 30
// days have passed.
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import {
    formatBytes,
    PaperButton,
    PaperContextMenu,
    PaperContextMenuHeader,
    PaperContextMenuItem,
    PaperEmptyState,
    PaperFileView,
    PaperFlex,
    PaperModal,
    PaperQuote,
    PaperText,
    showError,
    showToast,
    useContextMenuState,
    type PaperFileViewEntry,
    type PaperFileViewRef,
    type PaperFileViewSort,
} from "@mileniumhq/paperui";
import { driveOn } from "./client";
import { what } from "./drops";
import { isMac } from "./keys";
import { t } from "./lang";
import { parentOf, shortName } from "./lib/contract";
import type { Places } from "./places";
import { placeKey, whereOf } from "./places";
import type { TrashedHere, TrashState } from "./trash";
import ViewBar, { type ViewMode } from "./ViewBar";
import styles from "./Browser.module.css";

export default function TrashView(props: { places: Places; trash: TrashState; mode: ViewMode; onMode: (mode: ViewMode) => void }) {
    let view: PaperFileViewRef | undefined;
    const [selection, setSelection] = createSignal<string[]>([]);
    const [sort, setSort] = createSignal<PaperFileViewSort>({ key: "modified", dir: -1 });
    const items = () => props.trash.items();
    const total = createMemo(() => items().reduce((sum, item) => sum + item.size, 0));
    const where = (item: TrashedHere) => {
        const place = props.places.find(placeKey(item.computer, item.place));
        return place ? whereOf(place, item.path) : parentOf(item.path).split("/").filter(Boolean).join(" › ");
    };
    const asEntry = (item: TrashedHere): PaperFileViewEntry => ({ name: item.name, path: item.key, kind: item.kind, size: item.size, modified: item.deleted, where: where(item) });
    createEffect(
        on(
            () => items().map(({ key, size }) => `${key} ${size}`).join("\n"),
            () => {
                setSelection((keys) => keys.filter((key) => items().some((item) => item.key === key)));
                void view?.reload();
            },
            { defer: true },
        ),
    );
    const at = (keys: readonly string[]) => keys.flatMap((key) => items().find((item) => item.key === key) ?? []);

    /** each place is asked for its own, and one that fails doesn't hold back the rest */
    async function each(chosen: readonly TrashedHere[], failed: (what: string) => string, act: (computer: string, place: string, ids: string[]) => Promise<unknown>) {
        const byPlace = Map.groupBy(chosen, (item) => placeKey(item.computer, item.place));
        for (const some of byPlace.values()) {
            try {
                await act(some[0].computer, some[0].place, some.map(({ id }) => id));
            } catch (err) {
                showError(failed(what(some.map(({ name }) => name))), err);
            }
        }
        await props.trash.reload();
        view?.focus();
    }
    async function putBack(chosen: readonly TrashedHere[]) {
        let back = 0;
        await each(chosen, (items) => t("trash.putBackFailed", { what: items }), async (computer, place, ids) => {
            back += (await driveOn(computer).calls.putBack({ place, ids })).paths.length;
        });
        if (back > 0) showToast({ title: back === 1 && chosen.length === 1 ? t("trash.putBackNamed", { name: shortName(chosen[0].name) }) : t("trash.putBack", { count: back }), icon: "undo", variant: "success" });
    }

    const [removing, setRemoving] = createSignal<TrashedHere[]>([]);
    const removingShown = createMemo<TrashedHere[]>((last) => (removing().length > 0 ? removing() : last), []);
    const askRemove = (chosen: TrashedHere[]) => chosen.length > 0 && setRemoving(chosen);
    async function remove() {
        const chosen = removing();
        setRemoving([]);
        await each(chosen, (items) => t("files.deleteFailed", { what: items }), (computer, place, ids) => driveOn(computer).calls.trashRemove({ place, ids }));
    }
    const isAll = () => removingShown().length > 1 && removingShown().length >= items().length;

    const menu = useContextMenuState();
    const [menuOn, setMenuOn] = createSignal<TrashedHere[]>([]);

    return (
        <PaperFlex direction="column" fullWidth fullHeight minHeight={0} class={styles.app}>
            <ViewBar crumbs={[{ path: "", label: t("sidebar.trash") }]} onGo={() => {}} mode={props.mode} onMode={props.onMode} sort={sort()} onSort={setSort} dateLabel={t("trash.date")}>
                <Show when={items().length > 0}>
                    <PaperText preset="caption" color="text-muted" class={styles.wideOnly}>
                        {t("trash.summary", { count: items().length, size: formatBytes(total()) })}
                    </PaperText>
                    <PaperButton size="small" onClick={() => askRemove([...items()])}>
                        {t("trash.empty")}
                    </PaperButton>
                </Show>
            </ViewBar>
            <Show when={props.trash.failed().length > 0}>
                <PaperFlex padding="half" fullWidth>
                    <PaperQuote variant="warning" icon="cloud_off" title={t("trash.failed")}>
                        <For each={props.trash.failed()}>{({ why }) => <PaperText preset="body">{why}</PaperText>}</For>
                    </PaperQuote>
                </PaperFlex>
            </Show>
            <PaperFlex direction="column" flex minHeight={0}>
                <PaperFileView
                    aria-label={t("sidebar.trash")}
                    folder=""
                    flat
                    list={async () => items().map(asEntry)}
                    mode={props.mode}
                    selection={selection()}
                    onSelectionChange={setSelection}
                    onOpen={(entry) => {
                        showToast({ title: t("trash.openTitle", { name: shortName(entry.name) }), message: t("trash.openNote"), icon: "delete", action: { label: t("trash.putBackAction"), onClick: () => void putBack(at([entry.path])) } });
                    }}
                    onDelete={(entries) => askRemove(at(entries.map(({ path }) => path)))}
                    onContextMenu={(e, entry) => {
                        setMenuOn(entry ? at(selection()) : []);
                        menu.openAtMouse(e);
                    }}
                    sort={sort()}
                    onSortChange={setSort}
                    dateLabel={t("trash.date")}
                    empty={
                        <Show when={!props.trash.loading()}>
                            <PaperEmptyState icon="delete" title={t("trash.emptyTitle")} description={t("trash.emptyNote")} />
                        </Show>
                    }
                    ref={(v) => (view = v)}
                />
            </PaperFlex>

            <PaperContextMenu open={menu.isOpen()} target={menu.target()} placement={menu.placement()} onClose={menu.close}>
                <Show
                    when={menuOn().length > 0}
                    fallback={
                        <PaperContextMenuItem icon="delete_forever" danger disabled={items().length === 0} onClick={() => askRemove([...items()])}>
                            {t("trash.emptyTrash")}
                        </PaperContextMenuItem>
                    }
                >
                    <PaperContextMenuHeader>{menuOn().length === 1 ? menuOn()[0].name : t("files.items", { count: menuOn().length })}</PaperContextMenuHeader>
                    <PaperContextMenuItem icon="undo" onClick={() => void putBack(menuOn())}>
                        {t("trash.putBackAction")}
                    </PaperContextMenuItem>
                    <PaperContextMenuItem icon="delete_forever" danger keybind={isMac() ? "⌘⌫" : "Delete"} /* strings: key name */ onClick={() => askRemove(menuOn())}>
                        {t("trash.deleteNow")}
                    </PaperContextMenuItem>
                </Show>
            </PaperContextMenu>

            <PaperModal
                open={removing().length > 0}
                onClose={() => setRemoving([])}
                title={isAll() ? t("trash.emptyAsk") : t("files.deleteForGoodTitle", { what: what(removingShown().map(({ name }) => name)) })}
                size="small"
                footer={
                    <>
                        <PaperButton variant="text" onClick={() => setRemoving([])}>
                            {t("common.cancel")}
                        </PaperButton>
                        <PaperButton variant="danger" autofocus onClick={() => void remove()}>
                            {isAll() ? t("trash.empty") : t("common.delete")}
                        </PaperButton>
                    </>
                }
            >
                <PaperText preset="body">
                    {isAll() ? t("trash.emptyBody", { count: removingShown().length }) : removingShown().length === 1 ? t("trash.deleteOneBody") : t("trash.deleteManyBody")}
                </PaperText>
            </PaperModal>
        </PaperFlex>
    );
}
