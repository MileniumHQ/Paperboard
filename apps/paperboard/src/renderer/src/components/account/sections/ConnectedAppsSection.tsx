import { createResource, Index, Show } from "solid-js";
import { createAction, PaperButton, PaperEmptyState, PaperError, PaperList, PaperListItem, PaperPage, PaperSectionHeader } from "@mileniumhq/paperui";
import { useAccount } from "../accountContext";
import { formatDate } from "../format";
import { t } from "../../../../../shared/lang";

export default function ConnectedAppsSection() {
    const account = useAccount();
    const [local, { refetch }] = createResource(() => account.host.service.local?.());
    const grants = () => account.host.service.local ? local()?.grants : account.state.mcpGrants.map((g) => ({ ...g, grantId: g.id }));
    return (
        <PaperPage>
            <PaperSectionHeader icon="extension" title={t("account.sections.apps")} />
            <Show when={local.error} fallback={
                <Show when={!local.loading}>
                    <Show when={grants()?.length} fallback={<PaperEmptyState icon="extension" title={t("account.noApps")} description={t("account.noAppsHint")} />}>
                        <PaperList selectable={false} standalone>
                            <Index each={grants()}>{(grant) => {
                                const revoke = createAction();
                                return (
                                    <PaperListItem
                                        value={grant().grantId}
                                        icon="smart_toy"
                                        wrapTitle
                                        description={t("account.grantUntil", { until: formatDate(grant().expiresAt) })}
                                        actions={
                                            <Show when={account.host.service.revokeMcpGrant}>
                                                {(remove) => (
                                                    <PaperButton
                                                        size="small" variant="danger" busy={revoke.busy()}
                                                        aria-label={t("account.revokeNamed", { name: grant().clientName })}
                                                        onClick={() => void revoke.run(t("account.revokeFailed"), async () => {
                                                            try {
                                                                await remove()(grant().grantId);
                                                            } finally {
                                                                await refetch();
                                                            }
                                                        })}
                                                    >{t("account.revoke")}</PaperButton>
                                                )}
                                            </Show>
                                        }
                                    >{grant().clientName}</PaperListItem>
                                );
                            }}</Index>
                        </PaperList>
                    </Show>
                </Show>
            }>
                {(err) => <PaperError title={t("account.loadFailed")} error={String(err())} action={{ label: t("common.retry"), onClick: () => void refetch() }} />}
            </Show>
        </PaperPage>
    );
}
