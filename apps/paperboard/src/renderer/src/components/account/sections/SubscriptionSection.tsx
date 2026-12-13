import { createEffect, createSignal, For, on, Show } from "solid-js";
import {
    createAction,
    createLatest,
    PaperButton,
    PaperCard,
    PaperEffect,
    PaperError,
    PaperFlex,
    PaperIcon,
    PaperKeyValue,
    PaperKeyValueList,
    PaperLoader,
    PaperModal,
    PaperPage,
    PaperQuote,
    PaperSectionHeader,
    PaperSettingItem,
    PaperSettingList,
    PaperText,
} from "@mileniumhq/paperui";
import type { CloudPlan, CloudPlanId, CloudSubscription, CloudSubscriptionQuote } from "@mileniumhq/paperapi/cloud";
import { useAccount } from "../accountContext";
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

/** The Account menu's Subscription section: the plans, what yours is doing, and changing or ending it. */
export default function SubscriptionSection() {
    const account = useAccount();
    const sub = () => account.state.subscription;
    const plans = () => [...account.state.plans].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
    const [choosing, setChoosing] = createSignal<CloudPlanId | null>(null);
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
                <For each={plans()}>{(plan) => <PlanCard plan={plan} onChoose={() => setChoosing(plan.id)} />}</For>
            </div>
            <PaperText preset="hint">{t("account.plansFinePrint")}</PaperText>

            <Show when={choosing()}>{(planId) => <QuoteModal planId={planId()} onClose={() => setChoosing(null)} />}</Show>
            <CancelModal open={cancelling()} onClose={() => setCancelling(false)} />
        </PaperPage>
    );
}

function PlanCard(props: { plan: CloudPlan; onChoose: () => void }) {
    const account = useAccount();
    const sub = () => account.state.subscription;
    const mine = () => current(sub()) && sub().planId === props.plan.id;
    // a plan that ends can be chosen again, which turns renewal back on
    const label = () => {
        if (mine()) return sub().cancelAtPeriodEnd ? t("account.keepPlan", { plan: planName(props.plan.id) }) : t("account.currentPlan");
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
                <PaperEffect variant="primary" fullWidth disabled={mine() && !sub().cancelAtPeriodEnd}>
                    <PaperButton variant={mine() ? "outline" : "primary"} fullWidth disabled={mine() && !sub().cancelAtPeriodEnd} onClick={() => props.onChoose()}>
                        {label()}
                    </PaperButton>
                </PaperEffect>
            </div>
        </PaperCard>
    );
}

// What choosing a plan costs, as Cloud quotes it, before anything is charged.
function QuoteModal(props: { planId: CloudPlanId; onClose: () => void }) {
    const account = useAccount();
    const [quote, setQuote] = createSignal<CloudSubscriptionQuote | null>(null);
    const [error, setError] = createSignal<unknown>(null);
    const latest = createLatest();
    const subscribe = createAction();
    const load = async () => {
        const mine = latest();
        setError(null);
        try {
            const got = await account.host.service.quote(props.planId);
            if (mine()) setQuote(got);
        } catch (err) {
            if (mine()) setError(err);
        }
    };
    createEffect(on(() => props.planId, () => void load()));
    const confirm = () =>
        void subscribe.run(t("account.subscribeFailed"), async () => {
            account.apply(await account.host.service.subscribe(props.planId, quote()!.revision));
            props.onClose();
        });
    return (
        <PaperModal
            open
            onClose={() => props.onClose()}
            title={t("account.quoteTitle", { plan: planName(props.planId) })}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" disabled={subscribe.busy()} onClick={() => props.onClose()}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperButton variant="primary" busy={subscribe.busy()} disabled={!quote()} onClick={confirm}>
                        {quote()?.immediateChargeCents ? t("account.payNow", { amount: formatMoney(quote()!.immediateChargeCents, quote()!.currency) }) : t("account.confirmPlan")}
                    </PaperButton>
                </>
            }
        >
            <Show
                when={quote()}
                fallback={
                    <Show when={error()} fallback={<PaperLoader loaderStatus="indeterminate" label={t("account.quoting")} centered />}>
                        {(why) => <PaperError title={t("account.quoteFailed")} error={why()} action={{ label: t("common.retry"), onClick: () => void load() }} />}
                    </Show>
                }
            >
                {(q) => (
                    <PaperFlex direction="column" gap="full">
                        <PaperKeyValueList layout="inline">
                            <PaperKeyValue label={t("account.dueToday")}>{formatMoney(q().immediateChargeCents, q().currency)}</PaperKeyValue>
                            <PaperKeyValue label={t("account.thenMonthly")}>{formatMoney(q().recurringCents, q().currency)}</PaperKeyValue>
                            <PaperKeyValue label={t("account.startsOn")}>{q().effectiveAt === "now" ? t("account.startsNow") : t("account.startsAtRenewal")}</PaperKeyValue>
                        </PaperKeyValueList>
                        <Show when={q().reEnablesRenewal}>
                            <PaperQuote variant="warning" icon="autorenew">
                                {t("account.reEnablesRenewal")}
                            </PaperQuote>
                        </Show>
                        <PaperText preset="hint">{t("account.quoteFinePrint")}</PaperText>
                    </PaperFlex>
                )}
            </Show>
        </PaperModal>
    );
}

// Ending the plan: at the end of what's paid, or now. Both are said plainly,
// and both are a step away from Resume.
function CancelModal(props: { open: boolean; onClose: () => void }) {
    const account = useAccount();
    const sub = () => account.state.subscription;
    const atEnd = createAction();
    const now = createAction();
    const busy = () => atEnd.busy() || now.busy();
    // a plan that isn't being paid for has no end to wait for
    const canWait = () => sub().status === "active" && sub().currentPeriodEnd !== null;
    const cancel = (immediate: boolean) =>
        void (immediate ? now : atEnd).run(t("account.cancelFailed"), async () => {
            account.apply(await account.host.service.cancel(sub().revision, immediate));
            props.onClose();
        });
    return (
        <PaperModal
            open={props.open}
            onClose={() => props.onClose()}
            title={t("account.cancelTitle")}
            size="medium"
            footer={
                <>
                    <PaperButton variant="text" disabled={busy()} onClick={() => props.onClose()}>
                        {t("account.keepIt")}
                    </PaperButton>
                    <Show when={canWait()}>
                        <PaperButton variant="outline" busy={atEnd.busy()} disabled={now.busy()} onClick={() => cancel(false)}>
                            {t("account.cancelAtEnd")}
                        </PaperButton>
                    </Show>
                    <PaperButton variant="danger" busy={now.busy()} disabled={atEnd.busy()} onClick={() => cancel(true)}>
                        {t("account.cancelNow")}
                    </PaperButton>
                </>
            }
        >
            <PaperFlex direction="column" gap="half">
                <Show when={canWait()}>
                    <PaperText preset="text">{t("account.cancelAtEndBody", { date: formatDate(sub().currentPeriodEnd!) })}</PaperText>
                </Show>
                <PaperText preset="text">{t("account.cancelNowBody")}</PaperText>
                <PaperText preset="hint">{t("account.cancelKeeps")}</PaperText>
            </PaperFlex>
        </PaperModal>
    );
}
