import { createSignal, onCleanup, type Component } from "solid-js";
import { PaperButton, PaperModal, PaperText, showError } from "@mileniumhq/paperui";
import type { Question } from "../../../shared/question";
import { questionsApi } from "../lib/shell";
import { t } from "../../../shared/lang";

/** The yes-or-no questions main asks in this window. */
const QuestionModal: Component = () => {
    const [asked, setAsked] = createSignal<{ askId: string; question: Question } | null>(null);
    let taking = false;
    onCleanup(questionsApi.onAsk(async (ask) => {
        // one is already up, or about to be: main asks this one elsewhere
        if (taking || asked()) return;
        taking = true;
        // main asks elsewhere when this window takes too long to
        const taken = await questionsApi.take(ask.askId).catch((err) => {
            showError(t("question.askFailed"), err);
            return false;
        });
        taking = false;
        if (taken) setAsked(ask);
    }));
    const answer = (yes: boolean) => {
        const ask = asked();
        if (!ask) return;
        setAsked(null);
        questionsApi.answer(ask.askId, yes).catch((err) => showError(t("question.answerFailed"), err));
    };
    return (
        <PaperModal
            open={asked() !== null}
            onClose={() => answer(false)}
            title={asked()?.question.title}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={() => answer(false)}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant={asked()?.question.danger ? "danger" : "primary"} onClick={() => answer(true)}>{asked()?.question.confirm}</PaperButton>
                </>
            }
        >
            <PaperText preset="text">{asked()?.question.body}</PaperText>
        </PaperModal>
    );
};

export default QuestionModal;
