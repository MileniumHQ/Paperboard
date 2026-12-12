import { For, Match, onCleanup, Show, Switch } from "solid-js";
import {
    createRead,
    createSavedValue,
    PaperError,
    PaperSectionHeader,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
    PaperToggle,
    showError,
} from "@mileniumhq/paperui";
import { panelPermissionsApi } from "../../lib/shell";
import type { PanelPermission } from "../../../../shared/panelPermissions";
import { t } from "../../../../shared/lang";

function permissionTitle(permission: PanelPermission): string {
    switch (permission) {
        case "microphone":
            return t("permissionSettings.microphone");
        case "camera":
            return t("permissionSettings.camera");
        case "screen":
            return t("permissionSettings.screen");
    }
}

function permissionLabel(panel: string, permission: PanelPermission): string {
    switch (permission) {
        case "microphone":
            return t("permissionSettings.letMicrophone", { panel });
        case "camera":
            return t("permissionSettings.letCamera", { panel });
        case "screen":
            return t("permissionSettings.letScreen", { panel });
    }
}

// Every answer you've given a panel that asked for your microphone, camera
// or screen, and a switch to change it.
export default function PanelPermissionSettings(props: { panelName: (panelId: string) => string }) {
    // Every change reloads the whole list. Reconciled by panel and
    // permission, a row stays the same row, and keeps its switch, across
    // reloads.
    const permissions = createRead(
        async () => (await panelPermissionsApi.list()).map((entry) => ({ ...entry, key: `${entry.panelId}\n${entry.permission}` })),
        { key: "key" },
    );
    const entries = () => permissions.value() ?? [];
    onCleanup(panelPermissionsApi.onChanged(() => void permissions.reload()));

    return (
        <>
            <PaperSectionHeader icon="privacy_tip" title={t("permissionSettings.title")} />
            <Show when={permissions.error()}>
                {(err) => (
                    <PaperError
                        title={t("permissionSettings.loadFailed")}
                        error={err()}
                        action={{ label: t("common.tryAgain"), disabled: permissions.loading(), onClick: () => void permissions.reload() }}
                    />
                )}
            </Show>
            <Switch>
                {/* a first read that failed has no list to show under its failure */}
                <Match when={permissions.value() === undefined && permissions.error()}>{null}</Match>
                <Match when={entries().length === 0}>
                    <PaperText preset="hint" inset>{t("permissionSettings.empty")}</PaperText>
                </Match>
                <Match when={true}>
                    <PaperSettingList autoHeight>
                        <For each={entries()}>
                            {(entry) => {
                                // the switch flips at once; a reload brings what is saved
                                const allowed = createSavedValue(
                                    () => entry.answer === "allowed",
                                    (next) => panelPermissionsApi.set(entry.panelId, entry.permission, next ? "allowed" : "denied"),
                                );
                                return (
                                    <PaperSettingItem title={props.panelName(entry.panelId)} description={permissionTitle(entry.permission)}>
                                        <PaperToggle
                                            checked={allowed.value()}
                                            aria-label={permissionLabel(props.panelName(entry.panelId), entry.permission)}
                                            onChange={(checked) => allowed.set(checked).catch((err) => showError(t("permissionSettings.changeFailed"), err))}
                                        />
                                    </PaperSettingItem>
                                );
                            }}
                        </For>
                    </PaperSettingList>
                </Match>
            </Switch>
        </>
    );
}
