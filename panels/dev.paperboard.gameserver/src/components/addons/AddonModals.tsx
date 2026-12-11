import { For, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import {
    PaperButton,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperLink,
    PaperModal,
    PaperQuote,
    PaperSelectMenu,
    PaperSelectMenuItem,
    PaperText,
} from "@mileniumhq/paperui";
import type { AddonKind, AddonListing, AddonTarget, AddonVersion } from "../../lib/addons/kind";
import type { AddonBrowserState, createAddonInstall, createAddonRemove } from "./state";
import { t } from "../../lang";

/** What a kind's own part of the install dialog is given. */
export interface InstallExtrasProps {
    target: AddonTarget;
    version: AddonVersion | null;
    installing: boolean;
    /** holds the install until `ready`; `payload` goes to the kind's install */
    report(state: { ready: boolean; payload?: unknown }): void;
}

/** Pick a build of a project and install it. */
export function AddonInstallModal<Meta>(props: {
    kind: AddonKind<Meta>;
    install: ReturnType<typeof createAddonInstall<Meta>>;
    extras?: Component<InstallExtrasProps>;
}) {
    const install = () => props.install;
    return (
        <PaperModal
            open={install().target() !== null}
            onClose={install().close}
            title={install().target() ? props.kind.install.title(install().target()!) : t("addons.modals.installTitle", { noun: props.kind.noun })}
            size="medium"
            footer={
                <>
                    <PaperButton variant="text" disabled={install().installing()} onClick={install().close}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperButton variant="success" disabled={!install().canConfirm()} onClick={() => void install().confirm()}>
                        <PaperIcon aria-hidden="true">{install().installing() ? "hourglass_top" : props.kind.install.icon}</PaperIcon>
                        {install().installing() ? props.kind.install.busyAction : props.kind.install.action}
                    </PaperButton>
                </>
            }
        >
            <Show when={install().target()}>
                {(target) => (
                    <PaperFlex direction="column" gap="full">
                        <Show when={!props.kind.detail}>
                            <PaperText preset="body">{target().description}</PaperText>
                            <PaperLink href={props.kind.source.pageUrl(target())} target="_blank">
                                {props.kind.source.pageLabel}
                            </PaperLink>
                        </Show>
                        <Show
                            when={install().versions()}
                            fallback={
                                <Show
                                    when={!install().versionsError()}
                                    fallback={
                                        <PaperError
                                            title={t("addons.modals.versionsFailedTitle", { title: target().title })}
                                            error={install().versionsError()}
                                            action={{ label: t("addons.modals.tryAgain"), onClick: install().retryVersions }}
                                        />
                                    }
                                >
                                    <PaperText size={2} color="text-subtle">
                                        {t("addons.modals.loadingVersions", { source: props.kind.source.name })}
                                    </PaperText>
                                </Show>
                            }
                        >
                            {(list) => (
                                <Show
                                    when={list().length > 0}
                                    fallback={
                                        <PaperQuote variant="warning" icon="warning" title={props.kind.install.noVersions().title}>
                                            {props.kind.install.noVersions().text}
                                        </PaperQuote>
                                    }
                                >
                                    <PaperFlex direction="column" gap="half">
                                        <PaperText size={3} weight={700}>
                                            {t("addons.modals.version")}
                                        </PaperText>
                                        {/* one build has nothing to choose between */}
                                        <Show
                                            when={list().length > 1}
                                            fallback={
                                                <PaperText size={3} color="text-subtle">
                                                    {list()[0]!.label}
                                                </PaperText>
                                            }
                                        >
                                            <PaperSelectMenu
                                                name="addonVersion"
                                                aria-label={t("addons.modals.versionLabel", { noun: props.kind.noun })}
                                                fullWidth
                                                value={install().versionId()}
                                                disabled={install().installing()}
                                                onValueChange={(value) => install().setVersionId(String(value))}
                                            >
                                                <For each={list()}>{(v) => <PaperSelectMenuItem value={v.id}>{v.label}</PaperSelectMenuItem>}</For>
                                            </PaperSelectMenu>
                                        </Show>
                                    </PaperFlex>
                                </Show>
                            )}
                        </Show>
                        <Show when={props.extras && (install().versions()?.length ?? 0) > 0}>
                            <Dynamic
                                component={props.extras}
                                target={target()}
                                version={install().chosen()}
                                installing={install().installing()}
                                report={install().report}
                            />
                        </Show>
                    </PaperFlex>
                )}
            </Show>
        </PaperModal>
    );
}

/** Confirms taking an entry out of the server. */
export function AddonRemoveModal<Meta>(props: {
    kind: AddonKind<Meta>;
    remove: ReturnType<typeof createAddonRemove<Meta>>;
    listing: AddonListing<Meta> | null;
}) {
    const remove = () => props.remove;
    return (
        <PaperModal
            open={remove().pending() !== null}
            onClose={remove().cancel}
            title={remove().pending() ? props.kind.remove.title(remove().pending()!) : t("common.remove")}
            size="small"
            footer={
                <>
                    <PaperButton disabled={remove().removing()} onClick={remove().cancel}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperButton
                        variant="danger"
                        disabled={remove().removing() || props.kind.remove.disabled?.()}
                        onClick={() => void remove().confirm()}
                    >
                        <PaperIcon aria-hidden="true">delete</PaperIcon>
                        {remove().removing() ? props.kind.remove.busyAction : props.kind.remove.action}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="half">
                <Show when={remove().pending()}>
                    {(item) => <PaperText preset="body">{props.kind.remove.describe(item(), props.listing)}</PaperText>}
                </Show>
            </PaperFlex>
        </PaperModal>
    );
}

/** Asks before an upload that replaces what the server has. */
export function AddonUploadConfirmModal<Meta>(props: { kind: AddonKind<Meta>; browser: AddonBrowserState<Meta> }) {
    const confirm = () => props.kind.upload?.confirm;
    return (
        <PaperModal
            open={props.browser.pendingUpload() !== null}
            onClose={() => void props.browser.cancelUpload()}
            title={confirm()?.title ?? t("common.upload")}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={() => void props.browser.cancelUpload()}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="success" onClick={() => void props.browser.confirmUpload()}>
                        <PaperIcon aria-hidden="true">{props.kind.install.icon}</PaperIcon>
                        {confirm()?.action}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="half">
                <PaperText preset="body">
                    {t("addons.modals.uploadText", { name: props.browser.pendingUpload()?.name ?? "", text: confirm()?.text ?? "" })}
                </PaperText>
            </PaperFlex>
        </PaperModal>
    );
}
