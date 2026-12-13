import { createSignal, For, Show } from "solid-js";
import {
    createAction,
    PaperButton,
    PaperCard,
    PaperEffect,
    PaperFlex,
    PaperIcon,
    PaperPage,
    PaperSectionHeader,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
} from "@mileniumhq/paperui";
import type { CloudPlan, CloudPlanId, CloudSubscription } from "@mileniumhq/paperapi/cloud";
import { useAccount } from "../accountContext";
import ConfirmModal from "../ConfirmModal";
import { formatDate, formatMoney, planFeature, planName } from "../format";
import banner from "../../../assets/cloud/plans-banner.svg";
import styles from "../Account.module.css";
import { t } from "../../../../../shared/lang";

const ORDER: CloudPlanId[] = ["starter", "plus", "pro"];

/** a plan that is someone's now: paid for, or paid for until it ends */
const current = (sub: CloudSubscription) => sub.planId !== null && sub.status !== "none" && sub.status !== "cancelled";

/** what the plan is doing, in a sentence */
function planState(sub: CloudSubscription): string {
    const end = sub.currentPeriodEnd === null ? "" : formatDate(sub.currentPeriodEnd);
    switch (sub.status) {
        case "past_due":
            return t("account.planPastDue");
        case "disputed":
            return t("account.planDisputed");
        case "suspended":
            return t("account.planSuspended");
        default:
            if (sub.cancelAtPeriodEnd) return t("account.planEnds", { date: end });
            if (sub.pendingPlanId) return t("account.planChanges", { plan: planName(sub.pendingPlanId), date: end });
            return t("account.planRenews", { date: end });
    }
}

/** The Account menu's Subscription section: the plans, what yours is doing, and changing or ending it.
 * Choosing a plan goes straight to paying for it; cancelling ends it when what's paid for runs out. */
export default function SubscriptionSection() {
    const account = useAccount();
    const sub = () => account.state.subscription;
    const plans = () => [...account.state.plans].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
    const [cancelling, setCancelling] = createSignal(false);
    const resume = createAction();

    return (
        <PaperPage>
            <img class={styles.scene} src={banner} alt="" />
            <PaperFlex direction="column" gap="onefourth">
                <PaperText preset="title">{t("account.cloudTitle")}</PaperText>
                <PaperText preset="hint">{t("account.cloudTagline")}</PaperText>
            </PaperFlex>

            <Show when={current(sub()) && sub().planId}>
                {(planId) => (
                    <PaperSettingList autoHeight>
                        <PaperSettingItem title={t("account.yourPlan", { plan: planName(planId()) })} description={planState(sub())}>
                            <Show
                                when={sub().cancelAtPeriodEnd}
                                fallback={
                                    <PaperButton size="small" variant="outline" onClick={() => setCancelling(true)}>
                                        <PaperIcon>event_busy</PaperIcon>
                                        {t("account.cancelPlan")}
                                    </PaperButton>
                                }
                            >
                                <PaperButton
                                    size="small"
                                    variant="outline"
                                    busy={resume.busy()}
                                    onClick={() => void resume.run(t("account.resumeFailed"), async () => account.apply(await account.host.service.resume(sub().revision)))}
                                >
                                    <PaperIcon>autorenew</PaperIcon>
                                    {t("account.resumePlan")}
                                </PaperButton>
                            </Show>
                        </PaperSettingItem>
                    </PaperSettingList>
                )}
            </Show>

            <PaperSectionHeader icon="workspace_premium" title={t("account.plansTitle")} />
            <div class={styles.plans}>
                <For each={plans()}>{(plan) => <PlanCard plan={plan} />}</For>
            </div>
            <PaperText preset="hint">{t("account.plansFinePrint")}</PaperText>

            <ConfirmModal
                open={cancelling()}
                onClose={() => setCancelling(false)}
                title={t("account.cancelTitle")}
                confirm={t("account.cancelPlan")}
                dismiss={t("account.keepIt")}
                failure={t("account.cancelFailed")}
                danger
                onConfirm={async () => account.apply(await account.host.service.cancel(sub().revision))}
            >
                <PaperText preset="text">
                    {sub().currentPeriodEnd === null ? t("account.cancelBodyNoDate") : t("account.cancelBody", { date: formatDate(sub().currentPeriodEnd!) })}
                </PaperText>
            </ConfirmModal>
        </PaperPage>
    );
}

function PlanCard(props: { plan: CloudPlan }) {
    const account = useAccount();
    const sub = () => account.state.subscription;
    const choose = createAction();
    const mine = () => current(sub()) && sub().planId === props.plan.id;
    // resuming a plan that ends is the Resume button's job, not its card's
    const label = () => {
        if (mine()) return t("account.currentPlan");
        if (!current(sub())) return t("account.choosePlan", { plan: planName(props.plan.id) });
        return t("account.switchPlan", { plan: planName(props.plan.id) });
    };
    return (
        <PaperCard accent={mine() ? "primary" : undefined} padding="full">
            <div class={styles.plan}>
                <PaperText preset="heading">{planName(props.plan.id)}</PaperText>
                <PaperFlex direction="row" align="baseline" gap="onefourth">
                    <span class={styles.price}>{formatMoney(props.plan.priceCents, props.plan.currency)}</span>
                    <PaperText preset="hint">{t("account.perMonth")}</PaperText>
                </PaperFlex>
                <ul class={styles.features}>
                    <li>
                        <PaperIcon class={styles.featureIcon}>
                            language
                        </PaperIcon>
                        <PaperText preset="text">{t("account.features.domains", { count: props.plan.domainLimit })}</PaperText>
                    </li>
                    <For each={props.plan.features}>
                        {(feature) => (
                            <li>
                                <PaperIcon class={styles.featureIcon}>
                                    check
                                </PaperIcon>
                                <PaperText preset="text">{planFeature(feature)}</PaperText>
                            </li>
                        )}
                    </For>
                </ul>
                <PaperEffect variant="primary" fullWidth disabled={mine()}>
                    <PaperButton
                        variant={mine() ? "outline" : "primary"}
                        fullWidth
                        disabled={mine()}
                        busy={choose.busy()}
                        onClick={() =>
                            void choose.run(t("account.subscribeFailed"), async () =>
                                account.apply(await account.host.service.subscribe(props.plan.id, sub().revision)),
                            )
                        }
                    >
                        {label()}
                    </PaperButton>
                </PaperEffect>
            </div>
        </PaperCard>
    );
}
