// Removing a panel, which goes from every computer paired with the one it was
// picked on. One that can't be reached keeps its data, and drops the panel
// when it is back (the daemons' own list says so).
import { errorMessage } from "@mileniumhq/paperapi";
import type { ComputerInfo } from "../../lib/shell";
import { t } from "../../../../shared/lang";

/** the computers it goes from: those paired with each other; one paired one way is only itself */
export function removesFrom<C extends Pick<ComputerInfo, "id" | "sharedId">>(compId: string | undefined, computers: readonly C[]): C[] {
    const own = computers.find((computer) => computer.id === compId);
    return own?.sharedId ? computers.filter((computer) => computer.sharedId) : own ? [own] : [];
}

/** Removes it from each of `on`, whatever happens on the others; what went wrong names the computer where there are several. */
export async function removePanel(
    on: readonly { id: string; name: string }[],
    several: boolean,
    does: {
        uninstall: (compId: string) => Promise<{ packagesWarning?: string }>;
        removed: (compId: string) => Promise<void>;
        failed: (err: unknown) => void;
    },
): Promise<{ warnings: string[]; failures: string[] }> {
    const warnings: string[] = [];
    const failures: string[] = [];
    await Promise.all(on.map(async ({ id, name }) => {
        const said = (text: string) => (several ? t("panels.onComputer", { computer: name, text }) : text);
        try {
            const { packagesWarning } = await does.uninstall(id);
            if (packagesWarning) warnings.push(said(packagesWarning));
        } catch (err) {
            does.failed(err);
            failures.push(said(errorMessage(err)));
            return;
        }
        await does.removed(id);
    }));
    return { warnings, failures };
}
