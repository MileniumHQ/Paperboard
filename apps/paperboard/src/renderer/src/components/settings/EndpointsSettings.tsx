import { createEffect, createMemo, createSignal, For, Match, on, Show, Switch } from "solid-js";
import {
    createRead,
    PaperButton,
    PaperEmptyState,
    PaperError,
    PaperIcon,
    PaperInput,
    PaperModal,
    PaperPage,
    PaperSectionHeader,
    PaperSettingItem,
    PaperSettingList,
    showError,
} from "@mileniumhq/paperui";
import { createEndpointsApi, endpointUrl, PAPERBOARD_ENDPOINTS_OWNER, type ListedEndpoint, type PanelItem } from "@mileniumhq/paperapi";
import PanelIcon from "../computer/PanelIcon";
import DataDirSetting from "./DataDirSetting";
import paperboardIcon from "../../assets/Paperboard.png";
import iconStyles from "../computer/panelIcon.module.css";

interface Owner {
    /** a panel id, or "paperboard" */
    id: string;
    endpoints: ListedEndpoint[];
}

interface Editing {
    owner: string;
    ownerName: string;
    endpoint: ListedEndpoint;
}

/**
 * Settings' Endpoints page: the online services Paperboard and each panel on
 * `computerId` talk to, and where each one points. Searchable by who uses
 * it, its name and its URL. With `folder`, Paperboard's list ends with the
 * folder its data is in.
 */
export default function EndpointsSettings(props: {
    computerId: string;
    panel: (panelId: string) => PanelItem | undefined;
    compact?: boolean;
    folder?: boolean;
}) {
    const api = () => createEndpointsApi(props.computerId);
    // keyed by owner and endpoint id, a row stays the same row across reloads
    const read = createRead(
        async (computerId: string): Promise<Owner[]> =>
            (await createEndpointsApi(computerId).list()).map((owner) => ({ id: owner.owner, endpoints: owner.endpoints })),
        { source: () => props.computerId },
    );
    const [query, setQuery] = createSignal("");
    const [editing, setEditing] = createSignal<Editing | null>(null);

    const nameOf = (owner: string) => (owner === PAPERBOARD_ENDPOINTS_OWNER ? "Paperboard" : (props.panel(owner)?.name ?? owner));
    const iconOf = (owner: string) =>
        owner === PAPERBOARD_ENDPOINTS_OWNER ? (
            <PaperIcon src={paperboardIcon} alt="" class={iconStyles.rounded} />
        ) : (
            <PanelIcon computerId={props.computerId} panel={props.panel(owner)} />
        );

    // Paperboard's own list ends with its folder, which a search for something else hides
    const folderShown = () => {
        const words = query().trim().toLowerCase();
        return props.folder === true && (!words || "paperboard folder".includes(words));
    };

    // an owner whose name matches shows all of its endpoints; otherwise only the ones that match
    const matching = (owner: Owner): ListedEndpoint[] => {
        const words = query().trim().toLowerCase();
        if (!words || nameOf(owner.id).toLowerCase().includes(words)) return owner.endpoints;
        return owner.endpoints.filter((e) => e.name.toLowerCase().includes(words) || e.url.toLowerCase().includes(words));
    };
    // Paperboard's group stays for its folder when only that matches
    const groupShown = (owner: Owner, endpoints: ListedEndpoint[]) => endpoints.length > 0 || (owner.id === PAPERBOARD_ENDPOINTS_OWNER && folderShown());
    const anyShown = createMemo(() => (read.value() ?? []).some((owner) => groupShown(owner, matching(owner))));
    return (
        <PaperPage padding={props.compact ? "full" : undefined}>
            <PaperInput icon="search" placeholder="Search" aria-label="Search endpoints" type="search" fullWidth value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
            <Show when={read.error()}>
                {(err) => (
                    <PaperError
                        title="Couldn't load the endpoints"
                        error={err()}
                        action={{ label: "Try again", disabled: read.loading(), onClick: () => void read.reload() }}
                    />
                )}
            </Show>
            <Switch>
                <Match when={read.value() === undefined}>{null}</Match>
                <Match when={!anyShown()}>
                    <PaperEmptyState icon="search_off" title="No endpoints match" description={`Nothing is called or points to “${query().trim()}”.`} />
                </Match>
                <Match when={true}>
                    {/* the reconciled owners themselves: a search hides rows, it doesn't rebuild them */}
                    <For each={read.value()}>
                        {(owner) => {
                            const endpoints = createMemo(() => matching(owner));
                            return (
                                <Show when={groupShown(owner, endpoints())}>
                                    <PaperSectionHeader icon={iconOf(owner.id)} title={nameOf(owner.id)} />
                                    <PaperSettingList autoHeight>
                                        <For each={endpoints()}>
                                            {(endpoint) => (
                                                <PaperSettingItem
                                                    title={endpoint.name}
                                                    description={endpoint.url === endpoint.defaultUrl ? endpoint.url : `${endpoint.url} · Default: ${endpoint.defaultUrl}`}
                                                >
                                                    <PaperButton aria-label={`Change ${endpoint.name}`} onClick={() => setEditing({ owner: owner.id, ownerName: nameOf(owner.id), endpoint })}>
                                                        Change
                                                    </PaperButton>
                                                </PaperSettingItem>
                                            )}
                                        </For>
                                        <Show when={owner.id === PAPERBOARD_ENDPOINTS_OWNER && folderShown()}>
                                            <DataDirSetting />
                                        </Show>
                                    </PaperSettingList>
                                </Show>
                            );
                        }}
                    </For>
                </Match>
            </Switch>
            <EndpointModal
                editing={editing()}
                onClose={() => setEditing(null)}
                save={async (url) => {
                    const at = editing()!;
                    await api().set(at.owner, at.endpoint.id, url);
                    setEditing(null);
                    await read.reload();
                }}
            />
        </PaperPage>
    );
}

/** Changes one endpoint's URL, or puts the default back. */
function EndpointModal(props: { editing: Editing | null; onClose: () => void; save: (url: string | null) => Promise<void> }) {
    const [value, setValue] = createSignal("");
    const [invalid, setInvalid] = createSignal<string | null>(null);
    const [saving, setSaving] = createSignal(false);
    const opened = () => props.editing;
    // each opening starts from what the endpoint uses now
    createEffect(
        on(opened, (at) => {
            if (!at) return;
            setValue(at.endpoint.url);
            setInvalid(null);
        }),
    );

    async function save(url: string | null) {
        let kept: string | null = null;
        if (url !== null) {
            try {
                kept = endpointUrl(url);
            } catch (err) {
                setInvalid((err as Error).message);
                return;
            }
        }
        setSaving(true);
        try {
            await props.save(kept);
        } catch (err) {
            showError(`Couldn't change ${opened()?.endpoint.name ?? "the endpoint"}`, err);
        } finally {
            setSaving(false);
        }
    }

    const changed = () => opened() !== null && opened()!.endpoint.url !== opened()!.endpoint.defaultUrl;
    return (
        <PaperModal
            open={opened() !== null}
            onClose={props.onClose}
            title={opened() ? `${opened()!.ownerName} · ${opened()!.endpoint.name}` : ""}
            size="small"
            footer={
                <>
                    <Show when={changed()}>
                        <PaperButton variant="text" disabled={saving()} onClick={() => void save(null)}>
                            Use Default
                        </PaperButton>
                    </Show>
                    <PaperButton variant="text" onClick={props.onClose}>
                        Cancel
                    </PaperButton>
                    <PaperButton variant="primary" disabled={saving()} onClick={() => void save(value())}>
                        Save
                    </PaperButton>
                </>
            }
        >
            <PaperInput
                label="URL"
                type="url"
                fullWidth
                value={value()}
                error={invalid() ?? undefined}
                invalid={invalid() !== null}
                onInput={(e) => {
                    setValue(e.currentTarget.value);
                    setInvalid(null);
                }}
                onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    void save(value());
                }}
            />
        </PaperModal>
    );
}
