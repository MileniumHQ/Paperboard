import { randomUUID } from "node:crypto";
import type { WebAuthnAssertionPayload } from "@mileniumhq/paperapi/cloud";
import { t } from "../../shared/lang";

// Only the authenticator and local code see the nonce. Loading Cloud's page here
// would let the server answer with a key of its own instead of prompting the user.
// The blank page stands at Cloud's web app origin, the passkeys' relying party,
// in a throwaway session that reaches nothing on the network.
export async function approveComputerLink(appOrigin: string, challenge: string, ids: string[]): Promise<WebAuthnAssertionPayload> {
    if (!process.versions.electron) throw new Error(t("account.passkeys.unsupported"));
    const { BrowserWindow } = await import("electron");
    const site = new URL(appOrigin);
    const parent = BrowserWindow.getFocusedWindow();
    const prompt = new BrowserWindow({
        parent: parent ?? undefined,
        modal: !!parent,
        title: t("account.linkMesh"),
        width: 460,
        height: 180,
        autoHideMenuBar: true,
        show: false,
        webPreferences: { partition: randomUUID(), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const contents = prompt.webContents;
    const protocol = contents.session.protocol;
    const scheme = site.protocol.slice(0, -1);
    const url = site.origin + "/link-computer";
    try {
        protocol.handle(scheme, (request) => request.url === url
            ? new Response('<!doctype html><meta charset="utf-8"><body style="font:menu;color-scheme:light dark;display:grid;place-items:center;height:90vh">', {
                headers: { "Content-Type": "text/html", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" },
            })
            : Response.error());
        await prompt.loadURL(url);
        await contents.executeJavaScript(`document.body.textContent = ${JSON.stringify(t("account.linkMesh"))}`);
        prompt.show();
        const options = {
            challenge,
            rpId: site.hostname,
            userVerification: "required",
            timeout: 90_000,
            allowCredentials: ids.map((id) => ({ id, type: "public-key" })),
        };
        return await Promise.race([
            contents.executeJavaScript(`navigator.credentials.get({
                publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(${JSON.stringify(options)})
            }).then(credential => credential.toJSON())`, true),
            new Promise<never>((_, reject) => prompt.once("closed", () => reject(new Error(t("account.errors.reauth"))))),
        ]);
    } finally {
        protocol.unhandle(scheme);
        if (!prompt.isDestroyed()) prompt.destroy();
    }
}
