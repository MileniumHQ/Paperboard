// A system failure said in words. Node names one by its code and the call
// that hit it ("connect ECONNREFUSED 127.0.0.1:1", "EACCES: permission
// denied, open '/srv/a.tmp'"); here each says what happened in a sentence,
// keeping the address or path. Any other text comes back as it was.
import { t } from "../../../shared/lang";

const NETWORK = /\b(?:connect|getaddrinfo|read|write) (ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH)(?: ([^\s,]+))?/;
const FILE = /\b(EACCES|EPERM|ENOSPC|ENOENT|EROFS|EEXIST|EBUSY): [^,]+, (\w+) '([^']+)'(?: -> '[^']+')?/;

function networkWords(code: string, at: string): string {
    switch (code) {
        case "ECONNREFUSED":
            return t("systemError.refused", { at });
        case "ENOTFOUND":
            return t("systemError.notFound", { at });
        case "EAI_AGAIN":
            return t("systemError.lookup", { at });
        case "ETIMEDOUT":
            return t("systemError.timedOut", { at });
        case "ECONNRESET":
            return t("systemError.reset", { at });
        case "EHOSTUNREACH":
            return t("systemError.noRoute", { at });
        default:
            return t("systemError.noNetwork", { at });
    }
}

// a refusal, said by what the call was doing to the path
function notAllowed(path: string, call: string): string {
    switch (call) {
        case "open":
            return t("systemError.notAllowedOpen", { path });
        case "read":
            return t("systemError.notAllowedRead", { path });
        case "write":
            return t("systemError.notAllowedWrite", { path });
        case "mkdir":
            return t("systemError.notAllowedMake", { path });
        case "rename":
            return t("systemError.notAllowedMove", { path });
        case "copyfile":
            return t("systemError.notAllowedCopy", { path });
        case "unlink":
        case "rmdir":
        case "rm":
            return t("systemError.notAllowedDelete", { path });
        case "scandir":
        case "opendir":
            return t("systemError.notAllowedList", { path });
        default:
            return t("systemError.notAllowedUse", { path });
    }
}

function fileWords(code: string, path: string, call: string): string {
    switch (code) {
        case "EACCES":
        case "EPERM":
            return notAllowed(path, call);
        case "ENOSPC":
            return t("systemError.diskFull", { path });
        case "ENOENT":
            return t("systemError.missing", { path });
        case "EROFS":
            return t("systemError.readOnly", { path });
        case "EEXIST":
            return t("systemError.exists", { path });
        default:
            return t("systemError.busy", { path });
    }
}

export function systemErrorWords(text: string): string {
    const network = NETWORK.exec(text);
    if (network) return text.replace(network[0], () => networkWords(network[1], network[2] ?? t("systemError.theServer")));
    const file = FILE.exec(text);
    if (file) return text.replace(file[0], () => fileWords(file[1], file[3], file[2]));
    return text;
}
