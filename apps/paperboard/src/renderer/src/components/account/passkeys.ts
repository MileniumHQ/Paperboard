// Passkeys in a browser on Cloud's origin: WebAuthn's JSON options in, the
// JSON payloads Cloud and the daemon verify out (base64url throughout).
import { base64UrlDecode, base64UrlEncode, type CloudSensitiveAction, type WebAuthnAssertionPayload, type WebAuthnRegistrationPayload } from "@mileniumhq/paperapi/cloud";
import type { CloudApi, WebAuthnCreationOptionsJSON, WebAuthnRequestOptionsJSON } from "./cloudApi";
import { t } from "../../../../shared/lang";

const bytes = (b: ArrayBuffer | ArrayBufferView): Uint8Array =>
    b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
const encode = (b: ArrayBuffer | ArrayBufferView) => base64UrlEncode(bytes(b));

/** whether this browser can make and use passkeys */
export function passkeysSupported(): boolean {
    return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && Boolean(navigator.credentials);
}

/** a passkey prompt the person closed or let time out, which isn't a failure to report */
export function passkeyCancelled(err: unknown): boolean {
    return err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "AbortError");
}

function credentialsUnsupported(): Error {
    return new Error(t("account.passkeys.unsupported"));
}

export async function createPasskey(options: WebAuthnCreationOptionsJSON): Promise<WebAuthnRegistrationPayload> {
    if (!passkeysSupported()) throw credentialsUnsupported();
    const publicKey: PublicKeyCredentialCreationOptions = {
        ...options,
        challenge: base64UrlDecode(options.challenge),
        user: { ...options.user, id: base64UrlDecode(options.user.id) },
        excludeCredentials: options.excludeCredentials?.map((c) => ({ ...c, id: base64UrlDecode(c.id), transports: c.transports as AuthenticatorTransport[] | undefined })),
        authenticatorSelection: options.authenticatorSelection as AuthenticatorSelectionCriteria | undefined,
        attestation: options.attestation as AttestationConveyancePreference | undefined,
    };
    const credential = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null;
    if (!credential) throw credentialsUnsupported();
    const response = credential.response as AuthenticatorAttestationResponse;
    return {
        id: credential.id,
        rawId: encode(credential.rawId),
        type: "public-key",
        response: {
            clientDataJSON: encode(response.clientDataJSON),
            attestationObject: encode(response.attestationObject),
            transports: typeof response.getTransports === "function" ? response.getTransports() : undefined,
        },
    };
}

/** signs `challenge` with a passkey; `allow` limits which, and none lets the person pick any of this site's */
export async function assertPasskey(options: WebAuthnRequestOptionsJSON | { challenge: Uint8Array; rpId?: string; allow?: string[] }): Promise<WebAuthnAssertionPayload> {
    if (!passkeysSupported()) throw credentialsUnsupported();
    const publicKey: PublicKeyCredentialRequestOptions =
        typeof options.challenge === "string"
            ? {
                  ...(options as WebAuthnRequestOptionsJSON),
                  challenge: base64UrlDecode(options.challenge),
                  allowCredentials: (options as WebAuthnRequestOptionsJSON).allowCredentials?.map((c) => ({ ...c, id: base64UrlDecode(c.id), transports: c.transports as AuthenticatorTransport[] | undefined })),
                  userVerification: ((options as WebAuthnRequestOptionsJSON).userVerification ?? "required") as UserVerificationRequirement,
              }
            : {
                  challenge: new Uint8Array(options.challenge),
                  rpId: options.rpId,
                  allowCredentials: (options as { allow?: string[] }).allow?.map((id) => ({ type: "public-key" as const, id: base64UrlDecode(id) })),
                  userVerification: "required",
              };
    const credential = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential | null;
    if (!credential) throw credentialsUnsupported();
    const response = credential.response as AuthenticatorAssertionResponse;
    return {
        id: credential.id,
        rawId: encode(credential.rawId),
        type: "public-key",
        response: {
            clientDataJSON: encode(response.clientDataJSON),
            authenticatorData: encode(response.authenticatorData),
            signature: encode(response.signature),
            userHandle: response.userHandle ? encode(response.userHandle) : null,
        },
    };
}

/** a fresh passkey check for one sensitive action: the token Cloud asks for with it */
export async function reauthenticate(api: CloudApi, action: CloudSensitiveAction): Promise<string> {
    const { challengeId, options } = await api.reauthOptions(action);
    const assertion = await assertPasskey(options);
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
