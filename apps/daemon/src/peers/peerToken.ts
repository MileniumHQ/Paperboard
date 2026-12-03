// What one computer lets another in with. Both work it out from their own
// key and the other's certificate (ECDH), so no token is ever sent to be
// kept, and knowing a computer's certificate is all it takes to pair.
import * as crypto from "crypto";
import type { TlsIdentity } from "../security/tlsIdentity";
import { printOf } from "./computerLine";

export interface PeerTokens {
    /** what this computer signs in there with */
    theirs: string;
    /** what that computer signs in here with */
    ours: string;
}

export function peerTokens(identity: TlsIdentity, cert: string): PeerTokens {
    const secret = crypto.diffieHellman({
        privateKey: crypto.createPrivateKey(identity.key),
        publicKey: new crypto.X509Certificate(cert).publicKey,
    });
    const token = (from: string, to: string) =>
        "pc_" + Buffer.from(crypto.hkdfSync("sha256", secret, "", `paperboard computer token\n${printOf(from)}\n${printOf(to)}`, 24)).toString("hex");
    return { theirs: token(identity.cert, cert), ours: token(cert, identity.cert) };
}
