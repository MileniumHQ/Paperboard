// Paperboard in the browser (src/main/browserHost.ts): the session cookie
// alone doesn't reach the shell bridge, since a browser sends cookies to every
// port on localhost. Sign-in also hands the shell a bridge key, in the URL
// fragment (never sent to a server), which the shell keeps in storage only its
// own origin can read and sends with every /_shell/ call.

/** the header a bridge fetch carries the key in */
export const BRIDGE_KEY_HEADER = "x-paperboard-bridge";
/** the fragment parameter sign-in lands on, and the query or form field for
 * the calls that can't set a header (EventSource, a download form) */
export const BRIDGE_KEY_PARAM = "bridge";
