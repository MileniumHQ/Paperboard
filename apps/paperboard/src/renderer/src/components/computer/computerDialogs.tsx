import { createSignal } from "solid-js";
import type { ComputerInfo } from "../../lib/shell";
import ForgetComputerModal from "./ForgetComputerModal";
import RenameComputerModal from "./RenameComputerModal";

export interface ComputerDialogsOptions {
    computers: () => readonly ComputerInfo[];
    /** the computer's panels with unsaved work have their say; false when one chose to stay */
    mayLeaveComputer: (compId: string) => Promise<boolean>;
    /** rejects with why it couldn't; the dialog stays open showing it */
    forgetComputer: (compId: string) => Promise<void>;
}

// The Change Name and Remove Computer dialogs, which Settings and the
// can't-reach dialog open. `Dialogs` renders them; the rest opens them.
export function createComputerDialogs(options: ComputerDialogsOptions) {
    const [renameComputerId, setRenameComputerId] = createSignal<string | null>(null);
    const [forgetComputerId, setForgetComputerId] = createSignal<string | null>(null);
    const computerById = (id: string | null) => options.computers().find((c) => c.id === id);

    // Remove Computer opens once the computer's panels with unsaved work have had their say
    const openForget = async (compId: string) => {
        if (await options.mayLeaveComputer(compId)) setForgetComputerId(compId);
    };

    const Dialogs = () => (
        <>
            <RenameComputerModal computer={computerById(renameComputerId())} onClose={() => setRenameComputerId(null)} />
            <ForgetComputerModal
                computer={computerById(forgetComputerId())}
                sharesName={options.computers().some((c) => c.id !== forgetComputerId() && c.name === computerById(forgetComputerId())?.name)}
                onClose={() => setForgetComputerId(null)}
                onForget={options.forgetComputer}
            />
        </>
    );

    return { openForget, openRename: (compId: string) => setRenameComputerId(compId), Dialogs };
}
