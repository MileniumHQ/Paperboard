import { createEffect, createMemo, createSignal, For, Show, untrack, type JSX, on } from "solid-js";
import {
    PaperButton,
    PaperEffect,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperLink,
    PaperMarkdown,
    PaperModal,
    PaperSlidePage,
    PaperTable,
    PaperText,
    usePaperPanel,
    type MarkdownImage,
    createRead,
} from "@mileniumhq/paperui";
import type { AddonKind, AddonProject, AddonTarget, InstalledAddon } from "../../lib/addons/kind";
import type { DetailTarget } from "./state";
import { errorMessage } from "../../lib/failure";
import { createServedPicture } from "../../lib/pictures";
import PictureAvatar from "../PictureAvatar";
import { t } from "../../lang";

/** What a kind adds to its project page: buttons beside Uninstall, and a notice under the header. */
export type DetailExtras = (entry: InstalledAddon, close: () => void) => { actions: JSX.Element; notice: JSX.Element };

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);

/**
 * An image in a project's page, fetched by the service from wherever its
 * author put it; its alt text stands in while it loads, and for an address
 * that isn't on the web. One that fails says why in its place.
 */
function BodyPicture(props: { image: MarkdownImage }) {
    const address = () => (/^https?:\/\//i.test(props.image.src) ? props.image.src : null);
    const picture = createServedPicture(() => "web", address);
    return (
        <Show
            when={picture.src()}
            fallback={
                <Show when={picture.error()} fallback={<PaperText as="span" color="text-subtle">{props.image.alt}</PaperText>}>
                    {(err) => <PaperError title={t("addons.detail.pictureFailedTitle")} error={err()} />}
                </Show>
            }
        >
            <img src={picture.src()} alt={props.image.alt} title={props.image.title ?? undefined} />
        </Show>
    );
}

/** A catalog project's page, with Install, or Uninstall and a kind's own buttons once it is installed. */
export function AddonDetail<Meta>(props: {
    kind: AddonKind<Meta>;
    target: DetailTarget | null;
    /** the installed entry the target is, if any */
    entry: InstalledAddon | null;
    busy: boolean;
    extras?: DetailExtras;
    onClose(): void;
    onInstall(target: AddonTarget): void;
    onRemove(entry: InstalledAddon): void;
}) {

    // what the page shows stays set while it closes, so it doesn't change under its exit
    const [kept, setKept] = createSignal<DetailTarget | null>(null);
    const [keptEntry, setKeptEntry] = createSignal<InstalledAddon | null>(null);
    createEffect(
        on([() => props.target, () => props.entry], ([target, shownEntry]) => {
            if (!target) return;
            setKept(target);
            setKeptEntry(shownEntry);
        }),
    );
    const entry = () => (props.target ? props.entry : keptEntry());
    // a phone shows the page over the list; a modal takes no back swipe
    const panel = usePaperPanel();
    const compact = () => Boolean(panel?.compact?.());

    // only the newest look-up speaks: an earlier project's answer, or its
    // end, never lands on the one opened after it. An add-on on disk has
    // nothing to look up; a closing page keeps what it showed
    const read = createRead((target: DetailTarget) => props.kind.source.project(target), {
        source: () => (props.target && !props.target.local ? props.target : null),
        message: errorMessage,
    });
    const settled = () => !props.target?.local && !read.loading();
    const project = (): AddonProject | null => (settled() && read.error() === null ? (read.value() ?? null) : null);
    const loading = read.loading;
    // the page still shows what the list knows, and says why the rest is missing
    const loadError = () => (settled() ? read.error() : null);

    const page = (target: DetailTarget) => {
            // made once per entry: both pieces share the state the kind creates
            const entryId = createMemo(() => entry()?.id);
            const extras = createMemo(() =>
                entryId() && entry() && props.extras ? untrack(() => props.extras!(entry()!, props.onClose)) : null,
            );
            return (
                <PaperFlex direction="column" gap="full">
                    <PaperFlex direction="row" gap="full" align="center" wrap>
                        <PictureAvatar
                            from={props.kind.source.pictures}
                            url={project()?.iconUrl ?? target.iconUrl}
                            shape="square"
                            size="large"
                            fallbackIcon={props.kind.glyph}
                        />
                        <PaperFlex direction="column" gap="onefourth" flex minWidth="field">
                            <Show when={!target.local}>
                                <PaperLink href={props.kind.source.pageUrl(target)} target="_blank">
                                    {props.kind.source.pageLabel}
                                </PaperLink>
                            </Show>
                            <PaperText size={5} weight={700}>
                                {project()?.title ?? target.title}
                            </PaperText>
                            <PaperText size={2} color="text-subtle">
                                {truncate(target.description || project()?.description || "", 200)}
                            </PaperText>
                        </PaperFlex>
                        <Show
                            when={entry()}
                            keyed
                            fallback={
                                <PaperEffect variant="success">
                                    <PaperButton variant="success" disabled={props.busy} onClick={() => props.onInstall(target)}>
                                        <PaperIcon>{props.busy ? "hourglass_top" : "download"}</PaperIcon>
                                        {t("common.install")}
                                    </PaperButton>
                                </PaperEffect>
                            }
                        >
                            {(entry) => (
                                <PaperFlex direction="row" gap="half">
                                    {extras()?.actions}
                                    <PaperEffect variant="danger">
                                        <PaperButton variant="danger" disabled={props.busy} onClick={() => props.onRemove(entry)}>
                                            <PaperIcon>delete</PaperIcon>
                                            {t("common.uninstall")}
                                        </PaperButton>
                                    </PaperEffect>
                                </PaperFlex>
                            )}
                        </Show>
                    </PaperFlex>

                    {extras()?.notice}

                    <Show
                        when={!target.local}
                        fallback={
                            <PaperFlex direction="column" gap="onefourth">
                                <PaperText size={3} weight={700}>
                                    {t("addons.detail.about")}
                                </PaperText>
                                <PaperText size={2} color="text-subtle">
                                    {target.local?.uploaded
                                        ? t("addons.detail.uploadedNote", { source: props.kind.source.name })
                                        : t("addons.detail.outsideNote", { source: props.kind.source.name })}
                                </PaperText>
                            </PaperFlex>
                        }
                    >
                        <PaperFlex direction="column" gap="onefourth">
                            <PaperText size={3} weight={700}>
                                {t("addons.detail.about")}
                            </PaperText>
                            <Show
                                when={!loading()}
                                fallback={
                                    <PaperText size={2} color="text-subtle">
                                        {t("addons.detail.loading", { source: props.kind.source.name })}
                                    </PaperText>
                                }
                            >
                                <Show
                                    when={project()?.body}
                                    fallback={
                                        <Show when={loadError()} fallback={<PaperText size={2} color="text-subtle">{t("addons.detail.noDescription")}</PaperText>}>
                                            {(err) => (
                                                <PaperError
                                                    title={t("addons.detail.loadFailedTitle")}
                                                    error={err()}
                                                    action={{ label: t("addons.detail.tryAgain"), disabled: read.loading(), onClick: () => void read.reload() }}
                                                />
                                            )}
                                        </Show>
                                    }
                                >
                                    {/* Third-party markdown goes through PaperMarkdown, which renders PaperUI
                                        elements instead of HTML; the source says whether its images show,
                                        and each is fetched by the service, never loaded by the page. */}
                                    <PaperMarkdown
                                        text={project()!.body}
                                        renderImage={project()!.allowImages ? (image) => <BodyPicture image={image} /> : undefined}
                                        allowHtml={project()!.allowHtml}
                                    />
                                </Show>
                            </Show>
                        </PaperFlex>

                        <PaperFlex direction="column" gap="onefourth">
                            <PaperText size={3} weight={700}>
                                {t("addons.detail.information")}
                            </PaperText>
                            <PaperTable>
                                <tbody>
                                    <For each={project()?.info ?? []}>
                                        {(row) => (
                                            <tr>
                                                <th>{row.label}</th>
                                                <td>{row.value}</td>
                                            </tr>
                                        )}
                                    </For>
                                    <tr>
                                        <th>{t("addons.detail.installedVersion")}</th>
                                        <td>
                                            {entry()?.version
                                                ? t("addons.detail.version", { version: entry()!.version! })
                                                : entry()
                                                  ? t("addons.detail.unknownVersion")
                                                  : t("addons.detail.notInstalled")}
                                        </td>
                                    </tr>
                                </tbody>
                            </PaperTable>
                        </PaperFlex>
                    </Show>
                </PaperFlex>
            );
    };

    return (
        <>
            <Show when={!compact()}>
                <PaperModal open={props.target !== null} onClose={props.onClose} size="large" noHeader>
                    <Show when={kept()} keyed>
                        {page}
                    </Show>
                </PaperModal>
            </Show>
            <PaperSlidePage position="fixed" enabled={compact()} open={compact() && props.target !== null} title={kept()?.title ?? ""} onBack={props.onClose}>
                <Show when={compact() && kept()} keyed>
                    {(target) => (
                        <PaperFlex direction="column" padding="full" scrollable="y" fullHeight>
                            {page(target)}
                        </PaperFlex>
                    )}
                </Show>
            </PaperSlidePage>
        </>
    );
}
