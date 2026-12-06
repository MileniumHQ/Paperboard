// Local panel:// asset serving for the Electron shell. The resolver itself
// lives in apps/daemon/src/panels/panelAssets.ts (one implementation shared with the
// daemon /panel/ route), and the document helpers live in
// shared/panelDocument.ts for every host; this module re-exports the
// resolver and its path decoder, and adds the panel:// host split and the nonce.
import * as crypto from "crypto";

export {
    resolveLocalPanelFile,
    decodePathSegments,
    type PanelAssetResolution,
    PANEL_TRAVERSAL_VECTORS,
} from "daemon/panels/panelAssets";

// panel://<computerId>.<panelId>/<path> — scope is part of the origin.
// Browser mode serves panels by path instead (PaperAPI's parsePanelPath).
export function parsePanelHost(
    hostname: string,
): { comp: string; panelId: string } | null {
    const dot = hostname.indexOf(".");
    if (dot <= 0) return null;
    return { comp: hostname.slice(0, dot), panelId: hostname.slice(dot + 1) };
}

// fresh nonce for panel script tags, one per HTML response: a nonce that
// outlives its document lets any later panel content reuse it. Generated
// in the shell process and never persisted.
export function panelCspNonce(): string {
    return crypto.randomBytes(16).toString("base64");
}

export { buildPanelCsp, remotePanelHtmlCsp, buildCraneCredentialPayload } from "../shared/panelDocument";
