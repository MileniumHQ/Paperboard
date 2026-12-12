import { For, Show } from "solid-js";
import {
    PaperBadge,
    PaperButton,
    PaperCard,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperInput,
    PaperLink,
    PaperMediaCard,
    PaperMediaCardGroup,
    PaperStagger,
    PaperText,
} from "@mileniumhq/paperui";
import type { AddonHit, AddonKind, AddonListing, InstalledAddon } from "../../lib/addons/kind";
import type { createAddonSearch } from "./state";
import { LoadingBar } from "../LoadingBar";
import PictureAvatar from "../PictureAvatar";
import { capitalize } from "@mileniumhq/paperapi/strings";
import { t } from "../../lang";

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);

/** The list of what the server already has. */
export function AddonInstalledList<Meta>(props: {
    kind: AddonKind<Meta>;
    listing: AddonListing<Meta>;
    busy: boolean;
    onOpen(item: InstalledAddon): void;
    onAction(item: InstalledAddon, does: "install" | "remove"): void;
}) {
    const actionsOf = (item: InstalledAddon) => props.kind.itemActions?.filter((a) => a.does !== "install" || item.project) ?? [];
    return (
        <Show when={props.listing.items.length > 0}>
            <PaperFlex direction="column" gap="half">
                <PaperText size={5} weight={700}>
                    {props.kind.installedTitle}
                </PaperText>
                <Show when={props.listing.note}>
                    <PaperText size={2} color="text-subtle">
                        {props.listing.note}
                    </PaperText>
                </Show>
                <PaperStagger as={PaperMediaCardGroup} minCardWidth="card-min" delay={80}>
                    <For each={props.listing.items}>
                        {(item) => (
                            <PaperMediaCard
                                data-addon={item.id}
                                icon={<PictureAvatar from={props.kind.source.pictures} url={item.iconUrl} shape="square" size="large" fallbackIcon={props.kind.glyph} />}
                                title={item.title}
                                // a file name has no spaces to wrap at; it breaks where it must
                                subtitle={[item.subtitle, item.footer].filter(Boolean).join(" · ") || undefined}
                                badge={<PaperBadge variant={item.badge.variant}>{item.badge.label}</PaperBadge>}
                                onClick={props.kind.itemClick === "none" ? undefined : () => props.onOpen(item)}
                                footerRight={
                                    <Show when={actionsOf(item).length > 0}>
                                        <PaperFlex direction="row" gap="half" align="center">
                                            <For each={actionsOf(item)}>
                                                {(action) => (
                                                    <PaperButton
                                                        size="tiny"
                                                        variant={action.variant}
                                                        disabled={props.busy || action.disabled?.()}
                                                        onClick={() => props.onAction(item, action.does)}
                                                    >
                                                        <PaperIcon aria-hidden="true">{action.icon}</PaperIcon>
                                                        {action.label}
                                                    </PaperButton>
                                                )}
                                            </For>
                                        </PaperFlex>
                                    </Show>
                                }
                            />
                        )}
                    </For>
                </PaperStagger>
            </PaperFlex>
        </Show>
    );
}

/** The search box. */
export function AddonSearchCard<Meta>(props: { kind: AddonKind<Meta>; search: ReturnType<typeof createAddonSearch> }) {
    return (
        <PaperCard>
            <PaperFlex direction="column" gap="half" padding="full">
                <PaperInput
                    fullWidth
                    icon="search"
                    placeholder={capitalize(props.kind.noun)}
                    value={props.search.query()}
                    onInput={(e) => props.search.type(e.currentTarget.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") void props.search.run();
                    }}
                />
                <PaperText size={2} color="text-subtle">
                    {t.parts("addons.cards.provided", {
                        scope: props.kind.searchScope(),
                        source: (
                            <PaperLink href={props.kind.source.url} target="_blank">
                                {props.kind.source.name}
                            </PaperLink>
                        ),
                    })}
                </PaperText>
                <For each={props.kind.source.notices?.() ?? []}>
                    {(notice) => (
                        <PaperText size={1} color="text-subtle">
                            {notice.text}
                            <Show when={notice.link}>
                                {(link) => (
                                    <>
                                        {notice.text ? " " : ""}
                                        <PaperLink href={link().href} target="_blank">
                                            {link().label}
                                        </PaperLink>
                                    </>
                                )}
                            </Show>
                        </PaperText>
                    )}
                </For>
            </PaperFlex>
        </PaperCard>
    );
}

/** The cards of the projects a search found. */
export function AddonResults<Meta>(props: {
    kind: AddonKind<Meta>;
    search: ReturnType<typeof createAddonSearch>;
    installedProjects: Set<string>;
    onOpen(hit: AddonHit): void;
}) {
    return (
        <>
            <Show when={props.search.searching()}>
                <LoadingBar label={t("addons.cards.searching", { source: props.kind.source.name })} />
            </Show>
            <Show when={!props.search.searching() && props.search.error()}>
                {(err) => <PaperError title={t("addons.cards.searchFailedTitle", { source: props.kind.source.name })} error={err()} action={{ label: t("addons.cards.tryAgain"), onClick: () => void props.search.run() }} />}
            </Show>
            <Show when={!props.search.searching() && !props.search.error() && props.search.results()}>
                {(hits) => (
                    <Show
                        when={hits().length > 0}
                        fallback={
                            <PaperFlex padding="full" center>
                                <PaperText size={3} color="text-subtle">
                                    {props.kind.emptySearch()}
                                </PaperText>
                            </PaperFlex>
                        }
                    >
                        <PaperStagger as={PaperMediaCardGroup} minCardWidth="card-min" delay={80}>
                            <For each={hits()}>
                                {(hit) => (
                                    <PaperMediaCard
                                        icon={<PictureAvatar from={props.kind.source.pictures} url={hit.iconUrl} shape="square" size="large" fallbackIcon={props.kind.glyph} />}
                                        title={hit.title}
                                        subtitle={truncate(hit.description, 110)}
                                        badge={
                                            props.installedProjects.has(hit.projectId) ? (
                                                <PaperBadge variant="success">{props.kind.resultBadge}</PaperBadge>
                                            ) : undefined
                                        }
                                        footerLeft={
                                            <PaperText size={2} color="text-subtle">
                                                {hit.stat}
                                            </PaperText>
                                        }
                                        onClick={() => props.onOpen(hit)}
                                    />
                                )}
                            </For>
                        </PaperStagger>
                    </Show>
                )}
            </Show>
        </>
    );
}
