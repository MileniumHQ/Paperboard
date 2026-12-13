import { createAction, PaperBadge, PaperButton, PaperEmptyState, PaperFlex, PaperList, PaperListItem, PaperPage, PaperSectionHeader, PaperText } from "@mileniumhq/paperui";
import { For, Show } from "solid-js";
import type { CloudSessionInfo } from "@mileniumhq/paperapi/cloud";
import { useAccount } from "../accountContext";
import InlineName from "../InlineName";
import PasskeyButton from "../PasskeyButton";
import { formatRelative, sessionKindIcon, sessionKindName } from "../format";
import { t } from "../../../../../shared/lang";

/** The Account menu's Devices section: where the account is signed in. */
export default function DevicesSection() {
    const account = useAccount();
    const others = () => account.state.sessions.filter((s) => !s.current);

    return (
        <PaperPage>
            <PaperSectionHeader icon="phonelink_lock" title={t("account.sections.devices")}>
                <Show when={others().length > 0}>
                    <PasskeyButton
                        action="revoke_other_sessions"
                        failure={t("account.signOutOthersFailed")}
                        webPath="/account#devices"
                        icon="logout"
                        run={async (token) => account.apply(await account.host.api!.revokeOtherSessions(token))}
                    >
                        {t("account.signOutOthers")}
                    </PasskeyButton>
                </Show>
            </PaperSectionHeader>
            <PaperList selectable={false} standalone>
                <For each={account.state.sessions}>{(session) => <Device session={session} />}</For>
            </PaperList>
            <Show when={others().length === 0}>
                <PaperEmptyState icon="devices_other" description={t("account.onlyThisDevice")} />
            </Show>
        </PaperPage>
    );
}

function Device(props: { session: CloudSessionInfo }) {
    const account = useAccount();
    const revoke = createAction();
    return (
        <PaperListItem
            value={props.session.id}
            icon={sessionKindIcon(props.session.kind)}
            description={
                <PaperFlex direction="row" align="center" gap="half" wrap>
                    <Show when={props.session.current}>
                        <PaperBadge variant="primary">{t("account.thisDevice")}</PaperBadge>
                    </Show>
                    <PaperText preset="hint">
                        {props.session.current
                            ? sessionKindName(props.session.kind)
                            : t("account.deviceSeen", { kind: sessionKindName(props.session.kind), when: formatRelative(props.session.lastSeenAt) })}
                    </PaperText>
                </PaperFlex>
            }
            actions={
                <Show when={!props.session.current}>
                    <PaperButton
                        icon
                        size="tiny"
                        busy={revoke.busy()}
                        title={t("account.signOutDevice")}
                        aria-label={t("account.signOutDeviceNamed", { name: props.session.name })}
                        onClick={() => void revoke.run(t("account.signOutDeviceFailed"), async () => account.apply(await account.host.service.revokeSession(props.session.id)))}
                    >
                        logout
                    </PaperButton>
                </Show>
            }
        >
            <InlineName
                name={props.session.name}
                label={t("account.deviceName")}
                failure={t("account.renameFailed")}
                onRename={async (name) => account.apply(await account.host.service.renameSession(props.session.id, name))}
            />
        </PaperListItem>
    );
}
