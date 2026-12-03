// The computer list starts as a placeholder holding This Computer (see
// useComputers), so the desktop's launcher draws before the host answers. A host
// without This Computer can't use that placeholder: its launcher waits
// for the real list, and it shows its empty state when the list is empty.

/** whether the shell shows the host's empty state instead of the launcher */
export function showsNoComputers(hostHasEmptyState: boolean, listLoaded: boolean, count: number): boolean {
    return hostHasEmptyState && (!listLoaded || count === 0);
}
