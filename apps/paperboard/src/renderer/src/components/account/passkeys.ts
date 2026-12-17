import type { CloudSensitiveAction } from "@mileniumhq/paperapi/cloud";
import { passkeyAssert, passkeyCreate } from "@mileniumhq/paperapi/cloud/trust";
import type { CloudApi } from "./cloudApi";
import { t } from "../../../../shared/lang";

/** whether this browser can make and use passkeys */
export function passkeysSupported(): boolean {
    return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function";
}

/** a passkey prompt the person closed or let time out, which isn't a failure to report */
export function passkeyCancelled(err: unknown): boolean {
    return err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "AbortError");
}

export function createPasskey(options: Awaited<ReturnType<CloudApi["registerOptions"]>>) {
    if (!passkeysSupported() || options.rp.id !== window.location.hostname) throw new Error(t("account.passkeys.unsupported"));
    return passkeyCreate({ nonce: options.nonce, rp: { id: window.location.hostname, name: "Paperboard" }, user: options.user, exclude: options.exclude });
}

export async function reauthenticate(api: CloudApi, action: CloudSensitiveAction): Promise<string> {
    const { challengeId, nonce, allow, rpId, action: requested } = await api.reauthOptions(action);
    if (rpId !== window.location.hostname || action !== requested) throw new Error(t("account.errors.reauth"));
    const assertion = await passkeyAssert({ kind: "reauth", nonce, action }, { rpId, allow });
    return (await api.reauthVerify(challengeId, action, assertion)).reauthToken;
}

/** the name a new passkey is given: the device it was made on */
export function defaultPasskeyName(): string {
    const ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return t("account.devices.iphone");
    if (/iPad/.test(ua)) return t("account.devices.ipad");
    if (/Android/.test(ua)) return t("account.devices.android");
    if (/Mac OS X|Macintosh/.test(ua)) return t("account.devices.mac");
    if (/Windows/.test(ua)) return t("account.devices.windows");
    if (/CrOS/.test(ua)) return t("account.devices.chromebook");
    if (/Linux/.test(ua)) return t("account.devices.linux");
    return t("account.devices.browser");
}
