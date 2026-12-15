import { For, Show } from "solid-js";
import { createAction, PaperButton, PaperEmptyState, PaperError, PaperIcon, PaperList, PaperListItem, PaperPage, PaperSectionHeader, PaperSettingItem, PaperSettingList } from "@mileniumhq/paperui";
import type { CloudBillingIssue } from "@mileniumhq/paperapi/cloud";
import { useAccount } from "../accountContext";
import { billingEventIcon, billingEventTitle, formatDate, formatMoney } from "../format";
import { t } from "../../../../../shared/lang";

function issueTitle(issue: CloudBillingIssue): string {
    switch (issue.kind) {
        case "payment_failed":
            return t("account.issuePaymentFailed");
        case "disputed":
            return t("account.issueDisputed");
        case "suspended":
            return t("account.issueSuspended");
    }
}

/** a receipt the payment provider keeps, opened only when it is a web page */
const receipt = (url: string | undefined) => (url && /^https:\/\//.test(url) ? url : undefined);

/** The Account menu's Billing section: the card, what to do when a payment failed, and every charge. */
export default function BillingSection() {
    const account = useAccount();
    const sub = () => account.state.subscription;
    const portal = createAction();
    const openPortal = () => void portal.run(t("account.portalFailed"), () => account.host.service.paymentPortal());
    const history = () => [...account.state.billingHistory].sort((a, b) => b.createdAt - a.createdAt);

    return (
        <PaperPage>
            <Show when={sub().billingIssue}>
                {(issue) => (
                    <PaperError
                        title={issueTitle(issue())}
                        error={
                            issue().amountCents === undefined
                                ? t("account.issueBody", { since: formatDate(issue().since) })
                                : t("account.issueBodyAmount", { amount: formatMoney(issue().amountCents!), since: formatDate(issue().since) })
                        }
                        action={issue().canUpdatePayment ? { label: t("account.updatePayment"), onClick: openPortal, disabled: portal.busy() } : undefined}
                    />
                )}
            </Show>
            <PaperSectionHeader icon="credit_card" title={t("account.sections.billing")} />
            <PaperSettingList autoHeight>
                <PaperSettingItem
                    title={t("account.paymentMethod")}
                    description={
                        sub().paymentSummary ? t("account.cardEnding", { brand: sub().paymentSummary!.brand, last4: sub().paymentSummary!.last4 }) : t("account.noCard")
                    }
                >
                    {/* a failed payment offers this in its banner above */}
                    <Show when={!sub().billingIssue?.canUpdatePayment}>
                        <PaperButton size="small" busy={portal.busy()} onClick={openPortal}>
                            <PaperIcon>open_in_new</PaperIcon>
                            {t("account.updatePayment")}
                        </PaperButton>
                    </Show>
                </PaperSettingItem>
            </PaperSettingList>

            <PaperSectionHeader icon="receipt_long" title={t("account.history.title")} />
            <Show when={history().length > 0} fallback={<PaperEmptyState icon="receipt_long" description={t("account.history.empty")} />}>
                <PaperList selectable={false} standalone>
                    <For each={history()}>
                        {(event) => (
                            <PaperListItem
                                value={event.id}
                                icon={billingEventIcon(event)}
                                description={
                                    event.amountCents === undefined
                                        ? formatDate(event.createdAt)
                                        : t("account.history.line", { date: formatDate(event.createdAt), amount: formatMoney(event.amountCents, event.currency) })
                                }
                                actions={
                                    <Show when={receipt(event.receiptUrl)}>
                                        {(url) => (
                                            <PaperButton icon size="tiny" title={t("account.history.receipt")} aria-label={t("account.history.receipt")} onClick={() => void window.open(url(), "_blank", "noopener")}>
                                                receipt
                                            </PaperButton>
                                        )}
                                    </Show>
                                }
                            >
                                {billingEventTitle(event)}
                            </PaperListItem>
                        )}
                    </For>
                </PaperList>
            </Show>
        </PaperPage>
    );
}
