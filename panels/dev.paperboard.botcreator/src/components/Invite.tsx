import { createSignal, For, Show, type JSX } from "solid-js";
import {
    PaperFlex,
    PaperText,
    PaperCard,
    PaperCheckbox,
    PaperButton,
    PaperCopyButton,
    PaperIcon,
    PaperError,
    PaperGrid,
    PaperPageHeader,
    PaperSeparator,
    usePaperPanel,
    createRead,
} from "@mileniumhq/paperui";
import type { BotSummary } from "../bots";
import { useBot } from "../client";
import { permissionDefinitions, DEFAULT_SELECTED_PERMISSIONS, type PermissionDefinition } from "../permissions";
import { t } from "../lang";

export default function Invite(props: { bot: () => BotSummary }) {
    const service = useBot();
    // the phone layout of the panel this page is in
    const panel = usePaperPanel();
    const compact = () => Boolean(panel?.compact?.());
    const [selectedPermissions, setSelectedPermissions] = createSignal<string[]>(
        DEFAULT_SELECTED_PERMISSIONS,
    );

    // read again for each change of the permissions; only the newest lands
    const invite = createRead((permissions) => service.calls.getInviteUrl({ bot: props.bot().id, permissions }), {
        source: selectedPermissions,
        changed: service.onChanged,
    });
    // a link for the old permissions must not be copied as the new one
    const inviteUrl = () => (invite.error() ? "" : invite.value() ?? "");
    const userInstall = createRead(() => service.calls.getUserInstallUrl({ bot: props.bot().id }), { changed: service.onChanged });
    const userInstallUrl = () => userInstall.value() ?? "";

    const isSelected = (permId: string) =>
        selectedPermissions().includes(permId);

    const handleToggle = (permId: string, checked: boolean) => {
        const current = selectedPermissions();
        let updated: string[];
        if (checked) {
            updated = current.includes(permId) ? current : [...current, permId];
        } else {
            updated = current.filter((p) => p !== permId);
        }
        setSelectedPermissions(updated);
    };

    const permissionGroup = (
        title: string,
        perms: PermissionDefinition[],
    ) => (
        <PaperCard padding="full" gap="half">
            <PaperText preset="label">
                {title}
            </PaperText>
            <PaperSeparator />
            <For each={perms}>
                {(perm) => (
                    <PaperCheckbox
                        checked={isSelected(perm.id)}
                        label={perm.name}
                        onChange={(checked) => handleToggle(perm.id, checked)}
                    />
                )}
            </For>
        </PaperCard>
    );

    // what a link is for: copy it, or open it; the address itself is not shown
    const linkActions = (url: () => string, what: string): JSX.Element => (
        <PaperFlex direction="row" gap="half" wrap>
            <PaperCopyButton variant="outline" label={t("invite.copyLink")} text={url()} title={t("invite.copyTitle", { what })} disabled={!url()} />
            <PaperButton variant="primary" href={url() || undefined} target="_blank" rel="noopener noreferrer" disabled={!url()}>
                <PaperIcon>open_in_new</PaperIcon>
                {t("common.open")}
            </PaperButton>
        </PaperFlex>
    );

    return (
        <>
            <PaperPageHeader
                icon="person_add"
                title={t("invite.header.title")}
                subtitle={t("invite.header.subtitle")}
            />

            <PaperCard>
                <PaperFlex direction="column" padding="full" gap="full">
                    <PaperFlex direction="column" gap="onefourth">
                        <PaperText preset="heading">{t("invite.server.title")}</PaperText>
                        <PaperText preset="hint">
                            {t("invite.server.hint")}
                        </PaperText>
                    </PaperFlex>

                    {/* three groups fill the row; an auto-filling grid would leave a column empty */}
                    <PaperGrid columns={compact() ? 1 : 3}>
                        {permissionGroup(
                            t("invite.groups.general"),
                            permissionDefinitions().filter((p) => p.category === "general"),
                        )}
                        {permissionGroup(
                            t("invite.groups.text"),
                            permissionDefinitions().filter((p) => p.category === "text"),
                        )}
                        {permissionGroup(
                            t("invite.groups.voice"),
                            permissionDefinitions().filter((p) => p.category === "voice"),
                        )}
                    </PaperGrid>

                    {/* the actions stand where the link would be used, or why there is none */}
                    <Show
                        when={invite.error()}
                        fallback={linkActions(inviteUrl, t("invite.whatServer"))}
                    >
                        {(err) => (
                            <PaperError
                                title={t("invite.serverFailed")}
                                error={err()}
                                action={{ label: t("common.tryAgain"), disabled: invite.loading(), onClick: () => void invite.reload() }}
                            />
                        )}
                    </Show>
                </PaperFlex>
            </PaperCard>

            <PaperCard>
                <PaperFlex direction="column" padding="full" gap="full">
                    <PaperFlex direction="column" gap="onefourth">
                        <PaperText preset="heading">{t("invite.account.title")}</PaperText>
                        <PaperText preset="hint">
                            {t("invite.account.hint")}
                        </PaperText>
                    </PaperFlex>
                    <Show
                        when={userInstall.error()}
                        fallback={linkActions(userInstallUrl, t("invite.whatInstall"))}
                    >
                        {(err) => (
                            <PaperError
                                title={t("invite.installFailed")}
                                error={err()}
                                action={{ label: t("common.tryAgain"), disabled: userInstall.loading(), onClick: () => void userInstall.reload() }}
                            />
                        )}
                    </Show>
                </PaperFlex>
            </PaperCard>
        </>
    );
}
