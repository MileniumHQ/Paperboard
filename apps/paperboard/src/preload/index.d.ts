import type { ShellWire } from "../shared/shellContract";
import type { DataDirMoveAction, DataDirMoveState } from "../shared/dataDirMove";

declare global {
    interface Window {
        /** the preload's bridge to main; absent in browser mode */
        paperboardShell?: ShellWire;
        /** the data folder move's window only (preload/dataDirMove.ts) */
        dataDirMove?: {
            state(): Promise<DataDirMoveState | null>;
            onState(listener: (state: DataDirMoveState) => void): () => void;
            act(action: DataDirMoveAction): Promise<void>;
        };
    }
}

export {};
