// The contract audit checks declared fields. Cloud can also return undeclared
// fields in JSON, including inside the session metadata handed to the shell.
export function checkCloudAnswer(value: unknown): void {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
        if (/token|secret|password|passphrase|cookie|credential|private|apikey/i.test(key)) {
            throw new Error("Unexpected credential in Cloud account response");
        }
        checkCloudAnswer(child);
    }
}
