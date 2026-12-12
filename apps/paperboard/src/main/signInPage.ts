// The pages a sign-in comes back to in the user's browser (a backup
// location's, and a panel's caught loopback redirect): PaperUI's empty state, drawn with
// PaperUI's own tokens and font in the app's theme, so the tab matches
// Paperboard instead of flashing a bare white page.
import colors from "@mileniumhq/paperui/colors.css?raw";
import tokens from "@mileniumhq/paperui/tokens.css?raw";
import nunitoSans from "@mileniumhq/paperui/fonts/NunitoSans.woff2?inline";

import { signInReasonHtml } from "./signInReason";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { t } from "../shared/lang";

export type SignInPageOutcome = "connected" | "not-connected";
type PageTone = SignInPageOutcome | "returning";

const ICONS: Record<PageTone, string> = {
    connected: '<circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3 6-6.5"/>',
    "not-connected": '<circle cx="12" cy="12" r="10"/><path d="M12 7v6M12 16.5v.5"/>',
    returning: '<circle cx="12" cy="12" r="10"/><path d="M16.5 12h-9M11 8.5L7.5 12l3.5 3.5"/>',
};

/** reason: why the sign-in was not connected, shown under the title */
export function signInPage(service: string, outcome: SignInPageOutcome, dark: boolean, reason?: string): string {
    const text = outcome === "connected"
        ? { title: t("signInPage.connected", { service }), description: t("signInPage.connectedBody") }
        : { title: t("signInPage.notConnected", { service }), description: t("signInPage.notConnectedBody") };
    return statePage(outcome, text, dark, reason);
}

/** the tab a panel's sign-in redirect lands on once Paperboard caught it */
export function loopbackRedirectPage(dark: boolean): string {
    return statePage("returning", { title: t("signInPage.almost"), description: t("signInPage.almostBody") }, dark);
}

function statePage(tone: PageTone, text: { title: string; description: string }, dark: boolean, reason?: string): string {
    const theme = dark ? "dark" : "light";
    return `<!doctype html>
<html lang="${currentLanguage()}" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="${theme}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Paperboard</title>
<style>
@font-face { font-family: "Nunito Sans"; font-weight: 200 1000; font-stretch: 75% 125%; src: url(${nunitoSans}) format("woff2"); }
${colors}
${tokens}
body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: var(--paper-surface-app); color: var(--paper-text); font-family: var(--paper-font-family); }
.state { display: flex; flex-direction: column; align-items: center; gap: var(--paper-uigap-half); padding: var(--paper-uigap-double) var(--paper-uigap); text-align: center; }
.icon { width: var(--paper-icon-size-huge); height: var(--paper-icon-size-huge); fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.connected { color: var(--paper-success-ink); }
.not-connected { color: var(--paper-text-faint); }
.returning { color: var(--paper-primary); }
.title { margin: 0; font-size: var(--paper-text-size-4); font-weight: 600; }
.description { margin: 0; font-size: var(--paper-text-size-2); color: var(--paper-text-subtle); }
</style>
</head>
<body>
<main class="state">
<svg class="icon ${tone}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[tone]}</svg>
<h1 class="title">${text.title}</h1>
<p class="description">${text.description}</p>${reason ? `\n<p class="description">${signInReasonHtml(reason)}</p>` : ""}
</main>
</body>
</html>`;
}
