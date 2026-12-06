// A manifest's `minPaperboard`: the oldest Paperboard the panel runs on, as a
// plain release version. One rule for the packer, `paperapi doctor` and the daemon.

/** What is wrong with a manifest's `minPaperboard`, or null when it is fine or absent. */
export function minPaperboardProblem(value: unknown): string | null {
    if (value === undefined) return null;
    return typeof value === "string" && /^\d+\.\d+\.\d+$/.test(value) ? null : `"minPaperboard" must be a version like "0.5.0"`;
}
