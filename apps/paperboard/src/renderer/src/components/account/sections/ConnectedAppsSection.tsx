import { For, Show } from "solid-js";
import { createAction, PaperBadge, PaperButton, PaperEmptyState, PaperFlex, PaperList, PaperListItem, PaperPage, PaperSectionHeader, PaperText } from "@mileniumhq/paperui";
import type { McpGrantSummary } from "@mileniumhq/paperapi/cloud";
import { useAccount } from "../accountContext";
import { formatDate, joinNames, scopeName } from "../format";
import { t } from "../../../../../shared/lang";

/** The Account menu's Connected apps section: the AI apps you let use your computers, and taking that back. */
export default function ConnectedAppsSection() {
    const account = useAccount();
    return (
        <PaperPage>
            <PaperSectionHeader icon="extension" title={t("account.sections.apps")} />
            <Show when={account.state.mcpGrants.length > 0} fallback={<PaperEmptyState icon="extension" title={t("account.noApps")} description={t("account.noAppsHint")} />}>
                <PaperList selectable={false} standalone>
                    <For each={account.state.mcpGrants}>{(grant) => <Grant grant={grant} />}</For>
                </PaperList>
            </Show>
        </PaperPage>
    );
}

function Grant(props: { grant: McpGrantSummary }) {
    const account = useAccount();
    const revoke = createAction();
    const computers = () =>
        props.grant.computerIds.map((id) => account.state.computers.find((c) => c.id === id)?.name ?? t("account.unlinkedComputer"));
    return (
        <PaperListItem
            value={props.grant.id}
            icon="smart_toy"
            wrapTitle
            description={
                <PaperFlex direction="column" gap="onefourth">
                    <PaperFlex direction="row" align="center" gap="onefourth" wrap>
                        <For each={props.grant.scopes}>
                            {(scope) => <PaperBadge variant={scope === "run_dangerous" ? "warning" : "monochrome"}>{scopeName(scope)}</PaperBadge>}
                        </For>
                    </PaperFlex>
                    <PaperText preset="hint">
                        {t("account.grantOn", { computers: joinNames(computers()), until: formatDate(props.grant.expiresAt) })}
                    </PaperText>
                </PaperFlex>
            }
            actions={
                <PaperButton
                    size="small"
                    variant="danger"
                    busy={revoke.busy()}
                    aria-label={t("account.revokeNamed", { name: props.grant.clientName })}
                    onClick={() =>
                        void revoke.run(t("account.revokeFailed"), async () => {
                            await account.host.service.revokeMcpGrant(props.grant.id);
                            await account.reload();
                        })
                    }
                >
                    {t("account.revoke")}
                </PaperButton>
            }
        >
            {props.grant.clientName}
        </PaperListItem>
    );
}
