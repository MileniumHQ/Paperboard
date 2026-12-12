import { createSignal } from "solid-js";
import { PaperButton, PaperEffect, PaperIcon, PaperPage, PaperSettingItem, PaperSettingList, showError, showToast } from "@mileniumhq/paperui";
import { checkForUpdates } from "../../hooks/useAppUpdate";
import type { UpdateCheckOutcome } from "../../../../shared/updateQueue";
import { t } from "../../../../shared/lang";

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** what a look for updates came to, in words */
export function updateOutcomeText(outcome: UpdateCheckOutcome): string {
    const said: string[] = [];
    if (outcome.updated) said.push(t("updatesSettings.installed", { count: outcome.updated }));
    if (outcome.held) said.push(t("updatesSettings.held", { count: outcome.held }));
    if (outcome.awaitingRestart) said.push(t("updatesSettings.awaitingRestart", { count: outcome.awaitingRestart }));
    if (outcome.failed) said.push(sentence(outcome.problem ?? t("updatesSettings.failed", { count: outcome.failed })));
    if (!said.length) said.push(t("updatesSettings.upToDate"));
    if (outcome.linked) said.push(t("updatesSettings.linked", { count: outcome.linked }));
    return said.join(t("common.sentenceSeparator"));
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
                if (outcome.failed) showToast({ variant: "danger", title: t("updatesSettings.notAll"), message: updateOutcomeText(outcome) });
            },
            (err) => {
                setUpdateCheck(null);
                showError(t("updatesSettings.checkFailed"), err);
            },
        );
    };
    const updateNote = () => {
        const check = updateCheck();
        return check === null ? t("updatesSettings.note") : check === "checking" ? t("updatesSettings.checking") : updateOutcomeText(check);
    };
    return (
        <PaperPage padding={props.compact ? "full" : undefined}>
            <PaperSettingList autoHeight>
                <PaperSettingItem title={t("settings.updates")} description={updateNote()}>
                    <PaperEffect variant="primary">
                        <PaperButton onClick={updateNow}>
                            <PaperIcon>update</PaperIcon>
                            {t("updatesSettings.updateNow")}
                        </PaperButton>
                    </PaperEffect>
                </PaperSettingItem>
            </PaperSettingList>
        </PaperPage>
    );
}
