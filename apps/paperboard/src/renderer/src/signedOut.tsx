// The page a browser without a session lands on (browserHost.ts): it says
// why, and how to get back in. Paperboard is the only way in, so there is
// no form here.
import "@mileniumhq/paperui/style.css";
import "./shell.css";
import { render } from "solid-js/web";
import { PaperCode, PaperEmptyState, PaperFlex, PaperProvider } from "@mileniumhq/paperui";
import { t } from "../../shared/lang";

// a component, not JSX built when the module loads: that would make its
// computations outside the page's root, where nothing ever disposes them
function WaysIn() {
    // strings: a command
    const command = <PaperCode>paperboard --web</PaperCode>;
    return <>{t.parts("signedOut.waysIn", { command })}</>;
}

const reasons = (): Record<string, { icon: string; title: string; why: string }> => ({
    link: {
        icon: "link_off",
        title: t("signedOut.linkTitle"),
        why: t("signedOut.linkWhy"),
    },
    ended: {
        icon: "logout",
        title: t("signedOut.endedTitle"),
        why: t("signedOut.endedWhy"),
    },
});
const signedOut = () => ({ icon: "lock", title: t("signedOut.title"), why: t("signedOut.why") });

function SignedOut() {
    const reason = reasons()[new URLSearchParams(location.search).get("reason") ?? ""] ?? signedOut();
    return (
        <PaperProvider fullScreen>
            <PaperFlex center fullWidth fullHeight padding="double">
                <PaperEmptyState
                    icon={reason.icon}
                    title={reason.title}
                    description={
                        <>
                            {reason.why} <WaysIn />
                        </>
                    }
                />
            </PaperFlex>
        </PaperProvider>
    );
}

render(() => <SignedOut />, document.getElementById("root")!);
