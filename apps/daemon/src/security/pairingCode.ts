// The pairing code never leaves either computer: each proves to the other
// that it knows it (OPAQUE), with the certificate the new computer was shown
// as part of the proof. Someone between the two shows a certificate of their
// own, so what they pass on proves nothing, and neither side learns anything
// to guess the code by afterwards. One exchange is one guess.
import * as opaque from "@serenity-kit/opaque";

// the code lives for minutes and its record never leaves memory, so
// stretching it buys nothing beyond the guesses the daemon counts
const STRETCHING = { "argon2id-custom": { memory: 8192, iterations: 1, parallelism: 1 } } as const;
const USER = "pairing";
const identifiers = (certificate: string) => ({ client: USER, server: certificate });

/** The code as a person types it, or shows it: 123 456 */
export const plainCode = (code: unknown): string => String(code ?? "").replace(/\s+/g, "");

/** The computer showing the code. `certificate` is the fingerprint it serves, "" on a plain socket. */
export class ShownCode {
    private constructor(
        private readonly setup: string,
        private readonly record: string,
        private readonly certificate: string,
    ) {}

    static async create(code: string, certificate: string): Promise<ShownCode> {
        await opaque.ready;
        const setup = opaque.server.createSetup();
        const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({ password: code });
        const { registrationResponse } = opaque.server.createRegistrationResponse({ serverSetup: setup, userIdentifier: USER, registrationRequest });
        const { registrationRecord } = opaque.client.finishRegistration({
            password: code, clientRegistrationState, registrationResponse, identifiers: identifiers(certificate), keyStretching: STRETCHING,
        });
        return new ShownCode(setup, registrationRecord, certificate);
    }

    /** Answers a proof; `proven` says whether what comes back is right. Throws on a request that is no proof. */
    answer(request: string): { response: string; proven: (finish: string) => boolean } {
        const { serverLoginState, loginResponse } = opaque.server.startLogin({
            serverSetup: this.setup, registrationRecord: this.record, startLoginRequest: request, userIdentifier: USER, identifiers: identifiers(this.certificate),
        });
        return {
            response: loginResponse,
            proven: (finish) => {
                try {
                    opaque.server.finishLogin({ serverLoginState, finishLoginRequest: finish, identifiers: identifiers(this.certificate) });
                    return true;
                } catch {
                    // quiet: a proof that doesn't hold is the answer
                    return false;
                }
            },
        };
    }
}

/** The computer the code is typed on. */
export async function proveCode(code: string): Promise<{
    request: string;
    /** null: the code is wrong, or whoever answered isn't the computer that shows it */
    finish: (response: string, certificate: string) => string | null;
}> {
    await opaque.ready;
    const { clientLoginState, startLoginRequest } = opaque.client.startLogin({ password: code });
    return {
        request: startLoginRequest,
        finish: (loginResponse, certificate) =>
            opaque.client.finishLogin({
                password: code, clientLoginState, loginResponse, identifiers: identifiers(certificate), keyStretching: STRETCHING,
            })?.finishLoginRequest ?? null,
    };
}
