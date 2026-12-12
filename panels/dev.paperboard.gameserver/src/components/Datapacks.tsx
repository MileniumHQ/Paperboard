import { createSignal, Show } from "solid-js";
import { PaperButton, PaperEffect, PaperIcon, PaperQuote, PaperText, showError } from "@mileniumhq/paperui";
import { useServer } from "../lib/server";
import { errorMessage } from "../lib/failure";
import { datapacksKind } from "../lib/addons/datapacks";
import AddonBrowser from "./addons/AddonBrowser";
import { createAddonBrowser } from "./addons/state";
import { t } from "../lang";

// Datapacks: the shared add-on browser over the active world's datapacks/
// folder, plus the world note and the reload command only this tab has.
export default function Datapacks(props: { active: boolean }) {
    const server = useServer();
    const { calls, serverStatus } = server;
    const browser = createAddonBrowser({ kind: datapacksKind(server), active: () => props.active });
    const world = () => browser.listing()?.meta;

    const [reloading, setReloading] = createSignal(false);
    const [reloadSent, setReloadSent] = createSignal(false);
    const reload = async () => {
        setReloading(true);
        setReloadSent(false);
        try {
            await calls.runCommand({ command: "reload" });
            setReloadSent(true);
        } catch (err) {
            showError(t("datapacks.reloadFailed"), errorMessage(err));
        } finally {
            setReloading(false);
        }
    };

    return (
        <AddonBrowser
            browser={browser}
            actions={
                <Show when={serverStatus() === "online"}>
                    <PaperEffect variant="primary">
                        <PaperButton busy={reloading()} onClick={() => void reload()}>
                            <PaperIcon aria-hidden="true">refresh</PaperIcon>
                            {t("datapacks.reload")}
                        </PaperButton>
                    </PaperEffect>
                </Show>
            }
            notices={
                <>
                    <Show when={reloadSent()}>
                        <PaperQuote icon="info" title={t("datapacks.reloading.title")}>
                            {t("datapacks.reloading.message")}
                        </PaperQuote>
                    </Show>
                    <Show when={world()}>
                        {(view) => (
                            <PaperQuote icon="info" title={t("datapacks.world.title", { world: view().world })}>
                                <Show
                                    when={view().worldExists}
                                    fallback={<>{t("datapacks.world.notCreated")}</>}
                                >
                                    {t("datapacks.world.created")}
                                </Show>
                            </PaperQuote>
                        )}
                    </Show>
                </>
            }
            installExtras={() => (
                <PaperText size={2} color="text-subtle">
                    {t("datapacks.installsInto", { world: world()?.world ?? t("datapacks.activeWorld") })}
                </PaperText>
            )}
        />
    );
}
