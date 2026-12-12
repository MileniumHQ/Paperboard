import { createEffect, createSignal, For, on, Show } from "solid-js";
import { PaperButton, PaperEffect, PaperError, PaperIcon, PaperQuote, PaperText, showError } from "@mileniumhq/paperui";
import { errorMessage } from "../../lib/failure";
import { listAdded } from "../../lib/addons/upload";
import { changeMessage, workshopMods, type ModChange } from "../../lib/addons/workshop";
import AddonBrowser from "../../components/addons/AddonBrowser";
import type { InstallExtrasProps } from "../../components/addons/AddonModals";
import { createAddonBrowser } from "../../components/addons/state";
import { useServer } from "../../lib/server";
import type { WorkshopItem } from "../steam/modscan";
import { t } from "../../lang";

// What installing a mod also installs: the Workshop items it requires, and
// what those require. The service skips the ones already installed, and
// checks each file's own references before anything is placed.
function RequiredMods(props: InstallExtrasProps & { requiredChain(ids: string[]): Promise<WorkshopItem[]> }) {
    const [titles, setTitles] = createSignal<string[] | null>(null);
    // the install waits until they are resolved, so a failure holds it
    const [error, setError] = createSignal("");
    const required = () => props.target.dependencies ?? [];

    const resolve = () => {
        const ids = required();
        setTitles(null);
        setError("");
        props.report({ ready: ids.length === 0, payload: ids });
        if (ids.length === 0) return;
        const own = props.target.projectId;
        props.requiredChain(ids)
            .then((items) => {
                if (props.target.projectId !== own) return;
                setTitles(items.map((i) => i.title));
                props.report({ ready: true, payload: ids });
            })
            .catch((err) => {
                if (props.target.projectId !== own) return;
                setError(errorMessage(err));
            });
    };
    createEffect(on(() => props.target.projectId, resolve));

    return (
        <>
            <Show when={required().length > 0 && !titles() && !error()}>
                <PaperText size={2} color="text-subtle">
                    {t("games.terraria.mods.resolving")}
                </PaperText>
            </Show>
            <Show when={error()}>
                {(err) => <PaperError title={t("games.terraria.mods.resolveFailed")} error={err()} action={{ label: t("games.shared.tryAgain"), onClick: resolve }} />}
            </Show>
            <Show when={titles()?.length}>
                <PaperText size={3} weight={700}>
                    {t("games.terraria.mods.alsoInstalls")}
                </PaperText>
                <For each={titles()!}>{(title) => <PaperText size={3}>{title}</PaperText>}</For>
                <PaperText size={2} color="text-subtle">
                    {t("games.terraria.mods.keptAsTheyAre")}
                </PaperText>
            </Show>
        </>
    );
}

// Mods on a tModLoader server: the shared add-on browser over tModLoader/Mods,
// filled from the Steam Workshop, plus updating every Workshop mod at once.
export default function TerrariaMods(props: { active: boolean }) {
    const server = useServer();
    const mods = workshopMods(server);
    const [notice, setNotice] = createSignal<{ title: string; message: string } | null>(null);
    const browser = createAddonBrowser({
        kind: mods.kind,
        active: () => props.active,
        installed: (outcome) => {
            const { result, restart } = outcome as ModChange<string[]>;
            setNotice({ title: t("games.terraria.mods.installedTitle"), message: changeMessage(t("games.terraria.mods.installedBody", { count: result.length, mods: listAdded(result) }), restart) });
        },
        removed: () => setNotice(null),
    });

    const [updating, setUpdating] = createSignal(false);
    const update = async () => {
        setUpdating(true);
        setNotice(null);
        try {
            const { result, restart } = await server.calls.terrariaModUpdates();
            setNotice(
                result.updated.length > 0
                    ? { title: t("games.terraria.mods.updatedTitle"), message: changeMessage(t("games.terraria.mods.updatedBody", { mods: listAdded(result.updated) }), restart) }
                    : { title: t("games.terraria.mods.upToDateTitle"), message: result.current > 0 ? t("games.terraria.mods.latestUpload") : t("games.terraria.mods.noneInstalled") },
            );
            await browser.reload();
        } catch (err) {
            showError(t("games.terraria.mods.updateFailed"), errorMessage(err));
            // the mods updated before the failure show as they now are
            await browser.reload();
        } finally {
            setUpdating(false);
        }
    };

    return (
        <AddonBrowser
            browser={browser}
            installExtras={(extras) => <RequiredMods {...extras} requiredChain={mods.requiredChain} />}
            actions={
                <PaperEffect variant="primary">
                    <PaperButton busy={updating()} disabled={browser.busy()} onClick={() => void update()}>
                        <PaperIcon>sync</PaperIcon>
                        {t("games.terraria.mods.update")}
                    </PaperButton>
                </PaperEffect>
            }
            notices={
                <Show when={notice()}>
                    {(note) => (
                        <PaperQuote variant="success" icon="check_circle" title={note().title}>
                            {note().message}
                        </PaperQuote>
                    )}
                </Show>
            }
        />
    );
}
