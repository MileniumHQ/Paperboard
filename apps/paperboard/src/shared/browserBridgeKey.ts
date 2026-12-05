// Paperboard in the browser (src/main/browserHost.ts): the session cookie
// alone reaches nothing that carries a credential, since a browser sends
// cookies to every port on localhost. Sign-in also hands the shell a bridge
// key, in the URL fragment (never sent to a server), which the shell keeps in
// storage only its own origin can read. The key goes with every /_shell/ call
// and every panel document, whose page holds the panel's daemon token.

/** the header a bridge fetch carries the key in */
export const BRIDGE_KEY_HEADER = "x-paperboard-bridge";
/** the fragment parameter sign-in lands on, and the query or form field for
 * what can't set a header: EventSource, a download form, a panel's frame */
export const BRIDGE_KEY_PARAM = "_bridge";

/** Whether a panel's file is served as a document, with the panel's daemon
 * token in it (panelServe.ts injects into its .html files; a folder or a bare
 * name may answer with one too). `subpath` is the part after
 * /_panel/<computerId>/<panelId>/, without its query. */
export const isPanelDocumentPath = (subpath: string): boolean => {
    const name = subpath.split("/").pop() ?? "";
    return !name.includes(".") || /\.html?$/i.test(name);
};
