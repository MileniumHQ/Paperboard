// A yes-or-no question for the person: a modal in the window they have open,
// or the system's own prompt when there is none.
import { app, dialog, type BrowserWindow } from "electron";
import type { Question } from "../shared/question";
import { askShell } from "./shellAsk";

// a shell that is stuck, or that isn't up, doesn't take the question
const TAKE_MS = 1_500;

// the window showing a question
let asking: BrowserWindow | null = null;

/** Brings a window that was put away with its question unanswered back. */
export function frontQuestion(): void {
    if (!asking || asking.isDestroyed()) return;
    asking.show();
    asking.focus();
}

async function askSystem(question: Question): Promise<boolean> {
    // the app may be in the background, with its prompt behind what's in front
    if (process.platform === "darwin") app.focus({ steal: true });
    // macOS and Windows put the answer first in their own order; GTK takes Cancel first
    const buttons = process.platform === "linux" ? ["Cancel", question.confirm] : [question.confirm, "Cancel"];
    const yes = buttons.indexOf(question.confirm);
    const { response } = await dialog.showMessageBox({
        type: question.danger ? "warning" : "question",
        title: app.name,
        message: question.title,
        detail: question.body,
        buttons,
        defaultId: yes,
        cancelId: buttons.indexOf("Cancel"),
        noLink: true,
    });
    return response === yes;
}

export async function askQuestion(question: Question, open: BrowserWindow | null): Promise<boolean> {
    if (open && !open.isDestroyed() && open.isVisible() && !open.isMinimized()) {
        open.focus();
        asking = open;
        const answer = await askShell(open.webContents, "question-ask", (askId) => ({ askId, question }), TAKE_MS).finally(() => {
            asking = null;
        });
        if (typeof answer === "boolean") return answer;
    }
    return askSystem(question);
}
