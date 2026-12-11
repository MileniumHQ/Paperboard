import { Match, Show, Switch, batch, createSignal } from "solid-js";
import {
    PaperButton,
    PaperCheckbox,
    PaperCode,
    PaperCollapsible,
    PaperEffect,
    PaperError,
    PaperFlex,
    PaperInput,
    PaperLoader,
    PaperModal,
    PaperText,
    createAction,
    createRead,
    showToast,
} from "@mileniumhq/paperui";
import { MAX_TEXT_LENGTH } from "issues/shared";
import { shellIpc } from "../../lib/shell";
import { t } from "../../../../shared/lang";

/**
 * Report an Issue: the person says what went wrong, and it goes to
 * Paperboard's maintainer with this app's version and system, and unless
 * they leave it out, the diagnostics they can read right here: the
 * computer, its panels, and recent log lines, scrubbed. It stays mounted
 * and opens per request, so PaperModal plays its own open and close; what
 * was typed stays until it's sent.
 */
export default function IssueReport(props: { open: boolean; onClose: () => void }) {
    const [text, setText] = createSignal("");
    const [includeDetails, setIncludeDetails] = createSignal(true);
    // gathered afresh each time the form opens, so it holds the latest log lines
    const details = createRead(() => shellIpc().invoke("issue-details"), { source: () => props.open });
    const send = createAction();

    // gathered fresh and not failed: a value kept from an earlier open isn't what main would send
    const gathered = () => details.value() !== undefined && !details.loading() && !details.error();
    // with diagnostics on, only once they're gathered: what's sent is what was shown
    const ready = () => text().trim() !== "" && (!includeDetails() || gathered());

    const submit = () => {
        if (!ready() || send.busy()) return;
        void send.run(t("issueReport.sendFailed"), async () => {
            // the id of the gather the person saw, so main sends that very text
            await shellIpc().invoke("issue-send", { text: text(), detailsId: includeDetails() ? details.value()!.id : null });
            batch(() => {
                setText("");
                props.onClose();
            });
            showToast({ variant: "success", title: t("issueReport.sent"), message: t("issueReport.thanks") });
        });
    };

    return (
        // omitting onClose while sending blocks Esc, backdrop, and the X button
        <PaperModal
            open={props.open}
            title={t("help.report")}
            onClose={send.busy() ? undefined : props.onClose}
            footer={
                <>
                    <PaperButton variant="text" disabled={send.busy()} onClick={() => props.onClose()}>
                        {t("common.cancel")}
                    </PaperButton>
                    <PaperEffect variant="primary">
                        <PaperButton disabled={!ready() || send.busy()} onClick={submit}>
                            {send.busy() ? t("issueReport.sending") : t("issueReport.send")}
                        </PaperButton>
                    </PaperEffect>
                </>
            }
        >
            <PaperFlex direction="column" gap="full">
                <PaperInput
                    label={t("issueReport.whatWentWrong")}
                    placeholder={t("issueReport.whatWentWrongHint")}
                    autofocus
                    multiline
                    rows={6}
                    fullWidth
                    maxLength={MAX_TEXT_LENGTH}
                    disabled={send.busy()}
                    value={text()}
                    onInput={(event) => setText(event.currentTarget.value)}
                />
                <PaperFlex direction="column" gap="half">
                    <PaperCheckbox
                        checked={includeDetails()}
                        onChange={setIncludeDetails}
                        disabled={send.busy()}
                        label={t("issueReport.includeDetails")}
                        description={t("issueReport.includeDetailsHint")}
                    />
                    <Show when={includeDetails() && details.error()}>
                        <PaperError
                            title={t("issueReport.gatherFailed")}
                            error={details.error()}
                            action={{ label: t("common.tryAgain"), disabled: details.loading(), onClick: () => void details.reload() }}
                        />
                    </Show>
                    <PaperCollapsible title={t("issueReport.seeSent")} icon="visibility">
                        <Switch>
                            <Match when={!includeDetails()}>
                                <PaperCode block wrap language="text">
                                    {t("issueReport.nothingSent")}
                                </PaperCode>
                            </Match>
                            <Match when={details.error()}>
                                <PaperText preset="hint">{t("issueReport.nothingToShow")}</PaperText>
                            </Match>
                            <Match when={!gathered()}>
                                <PaperLoader loaderStatus="indeterminate" centered delay={150} label={t("issueReport.gathering")} />
                            </Match>
                            <Match when={details.value()}>
                                {(attached) => (
                                    <PaperFlex direction="column" maxHeight="panel-height-small" scrollable>
                                        <PaperCode block wrap language="text">
                                            {attached().text}
                                        </PaperCode>
                                    </PaperFlex>
                                )}
                            </Match>
                        </Switch>
                    </PaperCollapsible>
                </PaperFlex>
                <PaperText preset="hint">{t("issueReport.goesTo")}</PaperText>
            </PaperFlex>
        </PaperModal>
    );
}
