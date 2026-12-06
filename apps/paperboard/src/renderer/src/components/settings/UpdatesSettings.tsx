import { createSignal } from "solid-js";
import { PaperButton, PaperEffect, PaperIcon, PaperPage, PaperSettingItem, PaperSettingList, showError, showToast } from "@mileniumhq/paperui";
import { checkForUpdates } from "../../hooks/useAppUpdate";
import type { UpdateCheckOutcome } from "../../../../shared/updateQueue";

const UPDATE_NOTE = "Looks for updates to Paperboard, every panel, package, and computer now. They show at the top right as they run.";
const UPDATE_CHECKING = "Looking for updates to Paperboard, every panel, package, and computer...";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** what a look for updates came to, in words */
export function updateOutcomeText(outcome: UpdateCheckOutcome): string {
    const said: string[] = [];
    if (outcome.updated) said.push(`Installed ${count(outcome.updated, "update", "updates")}.`);
    if (outcome.held) said.push(`${count(outcome.held, "update waits", "updates wait")} until what uses it stops. They are listed at the top right.`);
    if (outcome.awaitingRestart) said.push(`Restart Paperboard Server on ${count(outcome.awaitingRestart, "computer", "computers")} to finish updating.`);
    if (outcome.failed) said.push(sentence(outcome.problem ?? `${count(outcome.failed, "update", "updates")} failed`));
    if (!said.length) said.push("Everything is up to date.");
    if (outcome.linked) {
        said.push(`${count(outcome.linked, "linked panel wasn't", "linked panels weren't")} updated: ${outcome.linked === 1 ? "it runs" : "they run"} from ${outcome.linked === 1 ? "its" : "their"} source folder.`);
    }
    return said.join(" ");
}

/** Settings' Updates page. */
export default function UpdatesSettings(props: { compact?: boolean }) {
    // the last look for updates from here: running, or what it came to
    const [updateCheck, setUpdateCheck] = createSignal<"checking" | UpdateCheckOutcome | null>(null);
    const updateNow = () => {
        if (updateCheck() === "checking") return;
        setUpdateCheck("checking");
        checkForUpdates().then(
            (outcome) => {
                setUpdateCheck(outcome);
                if (outcome.failed) showToast({ variant: "danger", title: "Not everything updated", message: updateOutcomeText(outcome) });
            },
            (err) => {
                setUpdateCheck(null);
                showError("Couldn't check for updates", err);
            },
        );
    };
    const updateNote = () => {
        const check = updateCheck();
        return check === null ? UPDATE_NOTE : check === "checking" ? UPDATE_CHECKING : updateOutcomeText(check);
    };
    return (
        <PaperPage padding={props.compact ? "full" : undefined}>
            <PaperSettingList autoHeight>
                <PaperSettingItem title="Updates" description={updateNote()}>
                    <PaperEffect variant="primary">
                        <PaperButton onClick={updateNow}>
                            <PaperIcon>update</PaperIcon>
                            Update everything now
                        </PaperButton>
                    </PaperEffect>
                </PaperSettingItem>
            </PaperSettingList>
        </PaperPage>
    );
}
