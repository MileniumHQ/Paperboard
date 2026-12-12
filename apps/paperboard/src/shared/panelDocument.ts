// How a shell host turns a panel's HTML into the document its frame loads:
// the panel's credential, a per-response script nonce, the CSP and the
// no-select baseline. Pure string work with no Node or Electron imports, so
// every host (Electron, browser mode, Paperboard web's Worker) shares it.
import { buildPanelCsp as fixedPanelCsp } from "daemon/panels/panelNet";
import { frameLookAttributes, mobileAttribute, type FrameLook } from "@mileniumhq/paperapi/frameLook";

// add the script nonce to any CSP — a daemon-built CSP gets the same
// treatment as a locally-built one
export const withCspNonce = (csp: string, nonce: string) =>
    csp.replace(/script-src(?!-)/, (m) => `${m} 'nonce-${nonce}'`);

// CSP for a locally-served panel: the one fixed panel policy
export const buildPanelCsp = (nonce: string) =>
    withCspNonce(fixedPanelCsp(), nonce);

// CSP for a REMOTELY-served panel HTML response: the serving daemon's
// policy wins when it sends one (a protocol-mismatched peer falls back to
// the same fixed panel policy the shell uses locally). `frame-ancestors` is
// STRIPPED: the daemon's copy says "nobody may embed this" because TopBar
// windows point at nothing — but in the shell the panel document IS the
// iframe content, and importing that directive would block the very
// embedding the shell performs.
export const remotePanelHtmlCsp = (servedCsp: string | null | undefined, nonce: string): string => {
    if (servedCsp && servedCsp.includes("script-src")) {
        return withCspNonce(
            servedCsp
                .replace(/frame-ancestors\s+[^;]+;?\s*/g, "")
                .trim(),
            nonce,
        );
    }
    // with the nonce: the credential and look scripts are inline
    return buildPanelCsp(nonce);
};

export const injectCspNonce = (html: string, nonce: string) =>
    html.replaceAll("<script", `<script nonce="${nonce}"`);

// first in <head>, or first in a document without one, so it comes before
// any of the panel's own scripts and styles
function insertAtHeadStart(html: string, snippet: string): string {
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${snippet}`);
    return `${snippet}${html}`;
}

// panels render outside shell styles; keep the same no-select baseline
export const injectUnselectable = (html: string): string =>
    insertAtHeadStart(html, `<style>html{-webkit-user-select:none;user-select:none}input,textarea,select,[contenteditable="true"],[contenteditable=""]{-webkit-user-select:text;user-select:text}code,pre,kbd,samp,[data-selectable="true"]{-webkit-user-select:text;user-select:text}</style>`);

/** the daemon a panel's credential is for: a loopback port, or a URL */
export type PanelCraneEndpoint = { port: number; url?: undefined } | { url: string; port?: undefined };

// Credential payload for panel iframes: issuance failure refuses bootstrap.
// A master token is never substituted. The panelId travels WITH the credential —
// identity is a granted fact, never parsed from a URL after the fact.
//
// The payload lands inside a <script> block in served HTML, so `<` is
// escaped so credential data cannot become executable HTML markup.
export function buildCraneCredentialPayload(
    creds: (PanelCraneEndpoint & { token?: string }) | null,
    computerId: string,
    panelId: string | undefined,
    scopedToken: string,
    /** what every paired computer knows the connected one by */
    thisComputer?: string,
): string {
    if (!creds || !scopedToken) return "null";
    return JSON.stringify({
        ...creds,
        token: scopedToken,
        scoped: Boolean(scopedToken),
        computerId,
        panelId: panelId || "",
        ...(thisComputer ? { thisComputer } : {}),
    }).replace(/</g, "\\u003c");
}

// the credential runs before any of the panel's own scripts
export function injectCraneBootstrap(html: string, payload: string): string {
    return insertAtHeadStart(html, `<script>window.__PAPERBOARD_CRANE=${payload};</script>`);
}

// How the panel looks (PaperAPI's FrameLook) and mobile mode are stamped on
// the document before any of its own scripts or styles run, so a panel's
// first paint is already right. The shell tells the frame again when they
// change. A look the host couldn't read is left to the shell's challenge.
export function injectFrameLook(html: string, mobile: boolean, look: FrameLook | null): string {
    const attributes = [mobileAttribute(mobile), ...(look ? frameLookAttributes(look) : [])];
    const root = "document.documentElement";
    const writes = attributes.map(([name, value]) => (value === null ? `${root}.removeAttribute(${JSON.stringify(name)});` : `${root}.setAttribute(${JSON.stringify(name)},${JSON.stringify(value)});`));
    return insertAtHeadStart(html, `<script>${writes.join("")}</script>`);
}

// The language Paperboard shows, as the document's lang, before any of the
// panel's scripts read it (PaperAPI's strings); a change reloads the window
export function injectLanguage(html: string, language: string): string {
    return insertAtHeadStart(html, `<script>document.documentElement.lang=${JSON.stringify(language)};</script>`);
}

/** What a panel's frame loads when its page can't be served: it answers the
 * shell's challenge with why, as a page that failed to start does. */
export function refusedPanelDocument(reason: string, nonce: string): string {
    const message = JSON.stringify(reason).replace(/</g, "\\u003c");
    return `<!doctype html><script nonce="${nonce}">addEventListener("message",(event)=>{`
        + `if(event.source===parent&&event.data?.type==="paperboard:initialize")`
        + `parent.postMessage({type:"paperboard:failed",generation:event.data.generation,message:${message}},"*");});</script>`;
}
