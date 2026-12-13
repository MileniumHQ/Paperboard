import { createSignal, onMount, Show } from "solid-js";
import { PaperButton, PaperIcon, showError } from "@mileniumhq/paperui";
import AccountMenu, { type AccountSectionId } from "./AccountMenu";
import CloudSignIn from "./CloudSignIn";
import { cloudAccountHost, startDesktopCloud } from "./host";
import { t } from "../../../../shared/lang";

// The Launcher's Account button, beside Settings. Signed out it opens
// Paperboard Cloud's sign-in; signed in, the Account menu. A build without
// Cloud has no host, and the button isn't there at all.
export default function AccountButton(props: { class?: string }) {
    const [signingIn, setSigningIn] = createSignal(false);
    const [menu, setMenu] = createSignal(false);
    const [section, setSection] = createSignal<AccountSectionId>("account");
    onMount(() => {
        startDesktopCloud().catch((err: unknown) => showError(t("account.cloudUnavailable"), err));
    });
    return (
        <Show when={cloudAccountHost()}>
            {(host) => (
                <>
                    <PaperButton size="tiny" variant="text" class={props.class} onClick={() => (host().signedIn() ? setMenu(true) : setSigningIn(true))}>
                        <PaperIcon>account_circle</PaperIcon>
                        {t("account.button")}
                    </PaperButton>
                    <CloudSignIn
                        open={signingIn()}
                        onClose={() => setSigningIn(false)}
                        host={host()}
                        onSignedIn={() => {
                            setSigningIn(false);
                            setMenu(true);
                        }}
                    />
                    <AccountMenu open={menu()} onClose={() => setMenu(false)} host={host()} section={section()} onSection={setSection} onSignedOut={() => setMenu(false)} />
                </>
            )}
        </Show>
    );
}
