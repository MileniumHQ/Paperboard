import { createSignal, onCleanup, type Component } from "solid-js";
import { PaperButton, PaperModal, PaperText, showError } from "@mileniumhq/paperui";
import type { Question } from "../../../shared/question";
import { questionsApi } from "../lib/shell";

/** The yes-or-no questions main asks in this window. */
const QuestionModal: Component = () => {
    const [asked, setAsked] = createSignal<{ askId: string; question: Question } | null>(null);
    onCleanup(questionsApi.onAsk(async (ask) => {
        // one is already up: main asks this one elsewhere
        if (asked()) return;
        // main asks elsewhere when this window takes too long to
        const taken = await questionsApi.take(ask.askId).catch((err) => {
            showError("Paperboard couldn't ask you something", err);
            return false;
        });
        if (taken) setAsked(ask);
    }));
    const answer = (yes: boolean) => {
        const ask = asked();
        if (!ask) return;
        setAsked(null);
        questionsApi.answer(ask.askId, yes).catch((err) => showError("Paperboard didn't get your answer", err));
    };
    return (
        <PaperModal
            open={asked() !== null}
            onClose={() => answer(false)}
            title={asked()?.question.title}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={() => answer(false)}>Cancel</PaperButton>
                    <PaperButton variant={asked()?.question.danger ? "danger" : "primary"} onClick={() => answer(true)}>{asked()?.question.confirm}</PaperButton>
                </>
            }
        >
            <PaperText preset="text">{asked()?.question.body}</PaperText>
        </PaperModal>
    );
};

export default QuestionModal;
