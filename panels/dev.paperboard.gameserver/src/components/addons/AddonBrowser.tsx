import { For, Show, type Component, type JSX } from "solid-js";
import { PaperButton, PaperError, PaperFlex, PaperIcon, PaperPageHeader, PaperQuote } from "@mileniumhq/paperui";
import { AddonInstalledList, AddonResults, AddonSearchCard } from "./AddonCards";
import { AddonDetail, type DetailExtras } from "./AddonDetail";
import { AddonInstallModal, AddonRemoveModal, AddonUploadConfirmModal, type InstallExtrasProps } from "./AddonModals";
import type { AddonBrowserState } from "./state";
import { t } from "../../lang";

export interface AddonBrowserProps<Meta> {
    browser: AddonBrowserState<Meta>;
    /** buttons in the page header */
    actions?: JSX.Element;
    /** notices above the installed list */
    notices?: JSX.Element;
    /** cards between the installed list and the search, e.g. settings for the one pack in use */
    extras?: JSX.Element;
    /** the kind's own part of the install dialog */
    installExtras?: Component<InstallExtrasProps>;
    /** the kind's own part of the project page */
    detailExtras?: DetailExtras;
    /** dialogs the tab owns */
    children?: JSX.Element;
}

/**
 * One Modrinth add-on tab: the installed list, the search, the results, and
 * the install and remove dialogs, for whichever AddonKind its state was made
 * from. The tab around it adds only what its kind has that the others do not.
 */
export default function AddonBrowser<Meta = undefined>(props: AddonBrowserProps<Meta>) {
    const b = () => props.browser;
    return (
        <>
            <PaperPageHeader icon={b().kind.icon} title={b().kind.title}>
                <For each={b().kind.upload?.sources}>
                    {(source) => (
                        <PaperButton disabled={b().busy() || b().kind.upload?.disabled?.()} onClick={() => void b().upload(source)}>
                            <PaperIcon aria-hidden="true">{b().uploading() ? "hourglass_top" : source.icon}</PaperIcon>
                            {source.label}
                        </PaperButton>
                    )}
                </For>
                {props.actions}
            </PaperPageHeader>

            {props.notices}

            <Show when={b().uploadNotice()}>
                {(notice) => (
                    <PaperQuote variant="success" icon="check_circle" title={notice().title}>
                        {notice().message}
                    </PaperQuote>
                )}
            </Show>

            <Show when={b().listing()?.warning}>
                {(warning) => (
                    <PaperQuote variant="warning" icon="warning" title={warning().title}>
                        {warning().message}
                    </PaperQuote>
                )}
            </Show>

            <PaperFlex direction="column" gap="full">
                {/* above what was listed before, which stays */}
                <Show when={b().listError()}>
                    {(err) => (
                        <PaperError
                            title={b().kind.listFailureTitle()}
                            error={err()}
                            action={{ label: t("addons.browser.tryAgain"), disabled: b().listLoading(), onClick: () => void b().reload() }}
                        />
                    )}
                </Show>
                {/* nothing listed: the kind's own way out, such as setting the folder up again */}
                <Show when={!b().listing() && b().listError() !== "" && b().kind.recover}>
                    {(way) => (
                        <PaperFlex>
                            <PaperButton disabled={b().recovering() || way().disabled?.()} onClick={() => void b().recover()}>
                                {way().label}
                            </PaperButton>
                        </PaperFlex>
                    )}
                </Show>
                <Show when={b().listing()}>
                    {(current) => (
                        <AddonInstalledList
                            kind={b().kind}
                            listing={current()}
                            busy={b().busy()}
                            onOpen={b().openItem}
                            onAction={b().itemAction}
                        />
                    )}
                </Show>
                {props.extras}
                <AddonSearchCard kind={b().kind} search={b().search} />
                <AddonResults kind={b().kind} search={b().search} installedProjects={b().installedProjects()} onOpen={b().openResult} />
            </PaperFlex>

            <AddonDetail
                kind={b().kind}
                target={b().detail()}
                entry={b().entryOf(b().detail())}
                busy={b().busy()}
                extras={props.detailExtras}
                onClose={b().closeDetail}
                onInstall={b().install.open}
                onRemove={b().remove.request}
            />
            <AddonInstallModal kind={b().kind} install={b().install} extras={props.installExtras} />
            <AddonRemoveModal kind={b().kind} remove={b().remove} listing={b().listing()} />
            <AddonUploadConfirmModal kind={b().kind} browser={b()} />
            {props.children}
        </>
    );
}
