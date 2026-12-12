// A yes-or-no question for the person: a modal in the window they have open,
// or the system's own prompt when there is none.
import { app, dialog, type BrowserWindow } from "electron";
import type { Question } from "../shared/question";
import { askShell } from "./shellAsk";
import { t } from "../shared/lang";

// a shell that is stuck, or that isn't up, doesn't take the question
const TAKE_MS = 1_500;

// the window showing a question
let asking: BrowserWindow | null = null;

// closes the system's prompt, which is behind a window opened since
let prompt: AbortController | null = null;

/** Brings a question that was put away unanswered back; one in the system's prompt is asked again. */
export function frontQuestion(): void {
    // macOS can't close a prompt that has no window; it is the app's, and comes to the front with it
    if (prompt && process.platform === "darwin") app.focus({ steal: true });
    else prompt?.abort();
    if (!asking || asking.isDestroyed()) return;
    asking.show();
    asking.focus();
}

async function askSystem(question: Question, signal: AbortSignal): Promise<boolean> {
    // the app may be in the background, with its prompt behind what's in front
    if (process.platform === "darwin") app.focus({ steal: true });
    // macOS and Windows put the answer first in their own order; GTK takes Cancel first
    const cancel = t("common.cancel");
    const buttons = process.platform === "linux" ? [cancel, question.confirm] : [question.confirm, cancel];
    const yes = buttons.indexOf(question.confirm);
    const { response } = await dialog.showMessageBox({
        type: question.danger ? "warning" : "question",
        title: app.name,
        message: question.title,
        detail: question.body,
        buttons,
        defaultId: yes,
        cancelId: buttons.indexOf(cancel),
        noLink: true,
        signal,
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
    const closing = prompt = new AbortController();
    const yes = await askSystem(question, closing.signal).finally(() => {
        prompt = null;
    });
    return !yes && closing.signal.aborted ? askQuestion(question, open) : yes;
}
