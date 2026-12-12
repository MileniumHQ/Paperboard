import { Show } from "solid-js";
import { PaperModal, PaperFlex, PaperText, PaperButton, PaperError, showError } from "@mileniumhq/paperui";
import type { AppUpdateState } from "../../../../shared/appUpdate";
import { shellIpc } from "../../lib/shell";
import { checkForUpdates } from "../../hooks/useAppUpdate";
import { t } from "../../../../shared/lang";

export default function AppUpdateModal(props: { state: AppUpdateState; open: boolean; onClose(): void }) {
    const failed = () => props.state.status === "failed";
    const ready = () => props.state.status === "ready";
    const packageManaged = () => props.state.installMode !== "automatic";
    const packageDownload = () => props.state.installMode === "package-download";
    const packageMessage = () => {
        const lead = props.state.status === "manual" ? t("appUpdate.versionAvailable", { version: props.state.version ?? "" }) : t("appUpdate.couldntCheck");
        const how = packageDownload()
            ? t("appUpdate.howDownload")
            : props.state.installMode === "administrator"
              ? t("appUpdate.howAdministrator")
              : t("appUpdate.howPackageManager");
        return t("appUpdate.packageMessage", { lead, how });
    };
    const openDownload = () =>
        shellIpc().invoke("open-update-download").catch((err) => showError(t("appUpdate.openDownloadsFailed"), err));
    // the dialog closes first: a page with unsaved work asks in its own
    const restart = () => {
        props.onClose();
        shellIpc().invoke("quit-and-install").catch((err) =>
            showError(t("appUpdate.restartFailed"), err));
    };
    return <PaperModal
        open={props.open}
        onClose={props.onClose}
        title={failed() ? t("appUpdate.titleFailed") : ready() ? t("appUpdate.titleReady") : t("appUpdate.titleAvailable")}
        size="medium"
        footer={<>
            <PaperButton variant="text" onClick={props.onClose}>{t("appUpdate.later")}</PaperButton>
            <Show when={props.state.status === "manual" && packageDownload()}>
                <PaperButton onClick={openDownload}>{t("appUpdate.download")}</PaperButton>
            </Show>
            <Show when={failed()}>
                <Show when={!packageManaged() || packageDownload()}><PaperButton variant="text" onClick={openDownload}>{t("appUpdate.downloadManually")}</PaperButton></Show>
                <PaperButton onClick={() => {
                    props.onClose();
                    // what it finds shows here again, and the updates button lists the rest
                    checkForUpdates().catch((err) => showError(t("updates.checkFailed"), err));
                }}>{packageManaged() ? t("appUpdate.retryCheck") : t("appUpdate.retryUpdate")}</PaperButton>
            </Show>
            <Show when={ready()}>
                <PaperButton onClick={restart}>{t("appUpdate.restartToUpdate")}</PaperButton>
            </Show>
        </>}
    >
        <PaperFlex direction="column" gap="full">
            <PaperText preset="text">
                {packageManaged() ? packageMessage()
                    : failed() ? t("appUpdate.failedMessage", { lead: props.state.version ? t("appUpdate.failedVersion", { version: props.state.version }) : t("appUpdate.failedUnknown") })
                    : t("appUpdate.downloaded", { version: props.state.version ?? "" })}
            </PaperText>
            {/* why it failed, above the retry the footer offers */}
            <Show when={failed() && props.state.error}>
                {(why) => <PaperError title={t("appUpdate.couldntUpdate")} error={why()} />}
            </Show>
        </PaperFlex>
    </PaperModal>;
}
