import type { ShellAccountState } from "../../../../shared/shellContract";
import { createEffect, createMemo, For, Match, on, Show, Switch } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { createLatest, createPaperCompact, PaperError, PaperFlex, PaperList, PaperListItem, PaperLoader, PaperModal, PaperQuote } from "@mileniumhq/paperui";

import { AccountContext, type AccountContextValue } from "./accountContext";
import type { CloudAccountHost } from "./host";
import AccountSection from "./sections/AccountSection";
import BillingSection from "./sections/BillingSection";
import ComputersSection from "./sections/ComputersSection";
import ConnectedAppsSection from "./sections/ConnectedAppsSection";
import DevicesSection from "./sections/DevicesSection";
import PasskeysSection from "./sections/PasskeysSection";
import SubscriptionSection from "./sections/SubscriptionSection";
import styles from "./Account.module.css";
import { t } from "../../../../shared/lang";

export type AccountSectionId = "account" | "computers" | "devices" | "passkeys" | "subscription" | "billing" | "apps";

export const ACCOUNT_SECTIONS: readonly AccountSectionId[] = ["account", "subscription", "billing", "computers", "devices", "passkeys", "apps"];

const RECOVERY_SECTIONS: readonly AccountSectionId[] = ["account", "subscription", "billing"];

const ICONS: Record<AccountSectionId, string> = {
    account: "account_circle",
    subscription: "workspace_premium",
    billing: "receipt_long",
    computers: "devices",
    devices: "phonelink_lock",
    passkeys: "passkey",
    apps: "extension",
};

function sectionTitle(id: AccountSectionId): string {
    switch (id) {
        case "account":
            return t("account.sections.account");
        case "subscription":
            return t("account.sections.subscription");
        case "billing":
            return t("account.sections.billing");
        case "computers":
            return t("account.sections.computers");
        case "devices":
            return t("account.sections.devices");
        case "passkeys":
            return t("account.sections.passkeys");
        case "apps":
            return t("account.sections.apps");
    }
}

export function isAccountSection(value: string): value is AccountSectionId {
    return (ACCOUNT_SECTIONS as readonly string[]).includes(value);
}

// The one Account menu, the same in the desktop app, on app.paperboard.dev
// and in the phone app: laid out as Settings is, a list of sections beside
// the section. What a place can't do (passkeys in an app, anything of
// computers in a recovery session) says so where it would be.
export default function AccountMenu(props: {
    open: boolean;
    onClose: () => void;
    host: CloudAccountHost;
    section: AccountSectionId;
    onSection: (section: AccountSectionId) => void;
    /** the session is gone: signed out here, revoked elsewhere, or the account deleted */
    onSignedOut: () => void;
    /** drawn as a page of its own, not over the app: a recovery session has no app under it */
    page?: boolean;
}) {
    const narrow = createPaperCompact();
    const [store, setStore] = createStore<{ state: ShellAccountState | null; error: string | null }>({ state: null, error: null });
    const latest = createLatest();
    const apply = (next: ShellAccountState) => setStore("state", reconcile(next, { key: "id", merge: true }));
    const reload = async () => {
        const current = latest();
        try {
            const next = await props.host.service.state();
            if (!current()) return;
            if (!next) return props.onSignedOut();
            apply(next);
            setStore("error", null);
        } catch (err) {
            if (!current()) return;
            setStore("error", err instanceof Error ? err.message : String(err));
        }
    };
    createEffect(on(() => props.open, (open) => {
        if (open) void reload();
        else latest.cancel();
    }));
    // a change made elsewhere (another window, a session revoked) arrives here
    createEffect(on(() => props.host.pushed?.(), (pushed) => {
        if (pushed === undefined || !props.open) return;
        latest.cancel();
        if (pushed) apply(pushed);
        else props.onSignedOut();
    }, { defer: true }));

    const recovery = () => store.state?.session.kind === "recovery";
    // a recovery session, signed in by email, reaches only the account and its billing
    const sections = createMemo(() => (recovery() ? ACCOUNT_SECTIONS.filter((id) => RECOVERY_SECTIONS.includes(id)) : ACCOUNT_SECTIONS));
    const content = createMemo(() => (sections().includes(props.section) ? props.section : sections()[0]!));

    const body = () => (
        <PaperFlex class={props.page ? styles.pageLayout : styles.layout} direction={narrow() ? "column" : "row"} minHeight={0}>
            <PaperList
                variant="menu"
                name="account-sections"
                aria-label={t("account.title")}
                horizontal={narrow()}
                value={content()}
                onValueChange={(id) => props.onSection(id as AccountSectionId)}
            >
                <For each={sections()}>{(id) => <PaperListItem value={id} icon={ICONS[id]}>{sectionTitle(id)}</PaperListItem>}</For>
            </PaperList>
            <PaperFlex direction="column" flex minWidth={0} minHeight={0} scrollable="y">
                <Show
                    when={store.state}
                    fallback={
                        <PaperFlex center flex padding="double">
                            <Show when={store.error} fallback={<PaperLoader role="status" loaderStatus="indeterminate" label={t("account.loading")} />}>
                                {(why) => <PaperError title={t("account.loadFailed")} error={why()} action={{ label: t("common.retry"), onClick: () => void reload() }} />}
                            </Show>
                        </PaperFlex>
                    }
                >
                    {(state) => {
                        const context: AccountContextValue = {
                            host: props.host,
                            get state() {
                                return state();
                            },
                            apply,
                            reload,
                            onSignedOut: () => props.onSignedOut(),
                        };
                        return (
                            <AccountContext.Provider value={context}>
                                <Show when={recovery()}>
                                    <div class={styles.banner}>
                                        <PaperQuote variant="warning" icon="mail_lock" title={t("account.recovery.title")}>
                                            {t("account.recovery.body")}
                                        </PaperQuote>
                                    </div>
                                </Show>
                                <Switch>
                                    <Match when={content() === "account"}>
                                        <AccountSection />
                                    </Match>
                                    <Match when={content() === "subscription"}>
                                        <SubscriptionSection />
                                    </Match>
                                    <Match when={content() === "billing"}>
                                        <BillingSection />
                                    </Match>
                                    <Match when={content() === "computers"}>
                                        <ComputersSection />
                                    </Match>
                                    <Match when={content() === "devices"}>
                                        <DevicesSection />
                                    </Match>
                                    <Match when={content() === "passkeys"}>
                                        <PasskeysSection />
                                    </Match>
                                    <Match when={content() === "apps"}>
                                        <ConnectedAppsSection />
                                    </Match>
                                </Switch>
                            </AccountContext.Provider>
                        );
                    }}
                </Show>
            </PaperFlex>
        </PaperFlex>
    );

    return (
        <Show when={!props.page} fallback={body()}>
            <PaperModal open={props.open} onClose={() => props.onClose()} title={t("account.title")} crumbs={[sectionTitle(content())]} size="full" noPadding>
                {body()}
            </PaperModal>
        </Show>
    );
}
