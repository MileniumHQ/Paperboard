import { createSignal, For, Show } from "solid-js";
import { PaperButton, PaperIcon, PaperSectionHeader, PaperSettingItem, PaperSettingList, showError } from "@mileniumhq/paperui";
import { t } from "../../../../shared/lang";

/** A group a host adds to the top of Settings, such as the account
 * it is signed in to. Each item is a line with one action. */
export interface HostSettingsGroup {
    title: string;
    items: HostSettingsItem[];
    /** true: one of the items signs the person out of the host, so browser
     * mode's own Sign out isn't shown beside it. Default false. */
    signsOut?: boolean;
}

export interface HostSettingsItem {
    title: string;
    description?: string;
    action: { label: string; icon?: string; onClick: () => void | Promise<void> };
}

// a line of the host's group; its action's failure is a toast that says why
function HostItem(props: { item: HostSettingsItem }) {
    const [busy, setBusy] = createSignal(false);
    const run = async () => {
        setBusy(true);
        try {
            await props.item.action.onClick();
        } catch (err) {
            showError(t("hostSettings.actionFailed", { action: props.item.action.label.toLowerCase() }), err);
        } finally {
            setBusy(false);
        }
    };
    return (
        <PaperSettingItem title={props.item.title} description={props.item.description}>
            <PaperButton disabled={busy()} onClick={() => void run()}>
                <Show when={props.item.action.icon}>
                    <PaperIcon>{props.item.action.icon}</PaperIcon>
                </Show>
                {props.item.action.label}
            </PaperButton>
        </PaperSettingItem>
    );
}

/** The host's own group. */
export default function HostSettings(props: { group: HostSettingsGroup }) {
    return (
        <>
            <PaperSectionHeader title={props.group.title} />
            <PaperSettingList autoHeight>
                <For each={props.group.items}>{(item) => <HostItem item={item} />}</For>
            </PaperSettingList>
        </>
    );
}
