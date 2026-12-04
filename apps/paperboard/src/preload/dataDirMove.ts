// The data folder move's window (main/dataDirMover.ts): its state, and the
// two things it can ask for.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { DataDirMoveAction, DataDirMoveState } from "../shared/dataDirMove";

contextBridge.exposeInMainWorld("dataDirMove", {
    state: (): Promise<DataDirMoveState | null> => ipcRenderer.invoke("data-dir-move:state"),
    onState: (listener: (state: DataDirMoveState) => void) => {
        const handler = (_event: IpcRendererEvent, state: DataDirMoveState) => listener(state);
        ipcRenderer.on("data-dir-move:state", handler);
        return () => void ipcRenderer.removeListener("data-dir-move:state", handler);
    },
    act: (action: DataDirMoveAction): Promise<void> => ipcRenderer.invoke("data-dir-move:act", action),
});
