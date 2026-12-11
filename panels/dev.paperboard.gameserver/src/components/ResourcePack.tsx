import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import {
    PaperButton,
    PaperCard,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperQuote,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
    PaperToggle,
    showError,
} from "@mileniumhq/paperui";
import { versionSupports, type CapabilityName } from "../lib/versionProfile";
import { useServer } from "../lib/server";
import { errorMessage } from "../lib/failure";
import { createSaves } from "../lib/saves";
import { resourcePackKind, type PackSettings } from "../lib/addons/resourcepack";
import { isResourcePackId, promptToProperty } from "../core/resourcepack";
import AddonBrowser from "./addons/AddonBrowser";
import { createAddonBrowser } from "./addons/state";
import { t } from "../lang";

const SAVE_DEBOUNCE_MS = 400;

// a value the game would reject is never written: the field says why
const promptProblem = (prompt: string): string => {
    try {
        promptToProperty(prompt);
        return "";
    } catch (err) {
        // the field says why; typing a half-written component is not an error to report
        console.debug("[Resource Pack] prompt not valid yet:", err);
        return errorMessage(err);
    }
};
const idProblem = (id: string): string =>
    isResourcePackId(id) ? "" : t("resourcePack.idInvalid");
const savedId = (id: string): string => id.trim().toLowerCase();
const draftError = (next: PackSettings): string => idProblem(next.id) || promptProblem(next.prompt);

// Resource Pack: one pack at a time in the shared add-on browser, plus every
// server.properties key that belongs to the server resource pack and a
// pasted URL, which only this tab has.
export default function ResourcePack(props: { active: boolean }) {
    const server = useServer();
    const supports = (capability: CapabilityName) => versionSupports(server.serverVersion(), capability);
    const browser = createAddonBrowser({ kind: resourcePackKind(server), active: () => props.active });
    const [settings, setSettings] = createSignal<PackSettings | null>(null);

    const [customUrl, setCustomUrl] = createSignal("");
    const [hashing, setHashing] = createSignal(false);

    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    // what was typed and isn't saved yet
    let unsaved: Partial<Pick<PackSettings, "prompt" | "id">> = {};

    // what server.properties holds replaces the draft whenever it is read
    // again, except the fields whose typing isn't saved yet
    // (a copy of each field, so a change to any of them is heard)
    createEffect(
        on(
            () => {
                const stored = browser.listing()?.meta.settings;
                return stored && { ...stored };
            },
            // a field that says the same stays as it was typed: a trailing space isn't taken from someone still typing
            (stored) =>
                stored &&
                setSettings((shown) => ({
                    ...stored,
                    ...(shown && shown.prompt.trim() === stored.prompt.trim() ? { prompt: shown.prompt } : {}),
                    ...(shown && savedId(shown.id) === savedId(stored.id) ? { id: shown.id } : {}),
                    ...unsaved,
                })),
        ),
    );

    const useCustomUrl = async () => {
        if (hashing()) return;
        setHashing(true);
        try {
            await server.calls.selectResourcePack({ url: customUrl() });
            setCustomUrl("");
            await browser.reload();
        } catch (err) {
            showError(t("resourcePack.useFailedTitle"), errorMessage(err));
        } finally {
            setHashing(false);
        }
    };

    const saveFailed = (err: unknown) => showError(t("resourcePack.saveFailedTitle"), errorMessage(err));
    const saves = createSaves({ failed: saveFailed });

    // the fields that were typed in, once typing pauses: the others may have changed in another window
    const persist = () => {
        const typed = unsaved;
        const { prompt, id } = typed;
        saves
            .run(() =>
                server.calls.writeServerProperties({
                    values: {
                        ...(prompt === undefined ? {} : { "resource-pack-prompt": promptToProperty(prompt) }),
                        ...(id === undefined ? {} : { "resource-pack-id": savedId(id) }),
                    },
                }),
            )
            .then(() => {
                // typing meanwhile is still to be saved
                if (unsaved === typed) unsaved = {};
            })
            .catch(saveFailed);
    };

    // an edit still waiting for typing to pause is saved, not dropped, when the tab goes
    onCleanup(() => {
        if (!saveTimer) return;
        clearTimeout(saveTimer);
        saveTimer = null;
        persist();
    });

    const change = (patch: Partial<Pick<PackSettings, "prompt" | "id">>) => {
        const next = { ...settings()!, ...patch };
        setSettings(next);
        unsaved = { ...unsaved, ...patch };
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = null;
        // the field says why a draft isn't saved
        if (draftError(next)) return;
        saveTimer = setTimeout(() => {
            saveTimer = null;
            persist();
        }, SAVE_DEBOUNCE_MS);
    };

    return (
        <AddonBrowser
            browser={browser}
            installExtras={() => (
                <PaperText size={2} color="text-subtle">
                    {t("resourcePack.installNote")}
                </PaperText>
            )}
            notices={
                <>
                    <PaperQuote variant="warning" icon="info" title={t("resourcePack.restartTitle")}>
                        {t("resourcePack.restartBody")}
                    </PaperQuote>
                </>
            }
            extras={
                <>
                    <Show when={settings()}>
                        {(values) => {
                            // what server.properties held when it was last read
                            const required = saves.setting(
                                "require-resource-pack",
                                () => values().require,
                                (on) => server.calls.writeServerProperties({ values: { "require-resource-pack": String(on) } }),
                            );
                            return (
                                <PaperSettingList autoHeight>
                                    <Show when={supports("requireResourcePack")}>
                                        <PaperSettingItem title={t("resourcePack.requireTitle")} description={t("resourcePack.requireDescription")}>
                                            <PaperToggle checked={required.value()} onChange={required.set} />
                                        </PaperSettingItem>
                                    </Show>
                                    <Show when={supports("resourcePackPrompt")}>
                                        <PaperSettingItem
                                            title={t("resourcePack.promptTitle")}
                                            description={t("resourcePack.promptDescription")}
                                        >
                                            <PaperFlex width="field-wide">
                                                <PaperInput
                                                    fullWidth
                                                    placeholder={t("resourcePack.promptPlaceholder")}
                                                    value={values().prompt}
                                                    error={promptProblem(values().prompt) || undefined}
                                                    onInput={(e) => change({ prompt: e.currentTarget.value })}
                                                />
                                            </PaperFlex>
                                        </PaperSettingItem>
                                    </Show>
                                    <Show when={supports("resourcePackId")}>
                                        <PaperSettingItem
                                            title={t("resourcePack.idTitle")}
                                            description={t("resourcePack.idDescription")}
                                        >
                                            <PaperFlex width="field-wide">
                                                <PaperInput
                                                    fullWidth
                                                    placeholder={t("resourcePack.idPlaceholder")}
                                                    value={values().id}
                                                    error={idProblem(values().id) || undefined}
                                                    onInput={(e) => change({ id: e.currentTarget.value })}
                                                />
                                            </PaperFlex>
                                        </PaperSettingItem>
                                    </Show>
                                </PaperSettingList>
                            );
                        }}
                    </Show>

                    <PaperCard>
                        <PaperFlex direction="column" gap="half" padding="full">
                            <PaperText size={5} weight={700}>
                                {t("resourcePack.directUrl")}
                            </PaperText>
                            <PaperInput
                                fullWidth
                                icon="link"
                                placeholder={t("resourcePack.urlPlaceholder")}
                                value={customUrl()}
                                onInput={(e) => setCustomUrl(e.currentTarget.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") void useCustomUrl();
                                }}
                            />
                            <PaperText size={2} color="text-subtle">
                                {t("resourcePack.urlHint")}
                            </PaperText>
                            <PaperFlex>
                                <PaperButton variant="success" disabled={hashing() || !customUrl().trim()} onClick={() => void useCustomUrl()}>
                                    <PaperIcon aria-hidden="true">{hashing() ? "hourglass_top" : "check"}</PaperIcon>
                                    {hashing() ? t("resourcePack.downloading") : t("resourcePack.useUrl")}
                                </PaperButton>
                            </PaperFlex>
                        </PaperFlex>
                    </PaperCard>
                </>
            }
        />
    );
}
