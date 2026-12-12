import { createSignal } from "solid-js";
import { PaperButton, PaperIcon, PaperMarkdown, PaperModal, PaperPage, PaperSectionHeader, PaperSettingItem, PaperSettingList } from "@mileniumhq/paperui";
import IssueReport from "./IssueReport";
// Inlined at build time: the viewer always shows the exact files shipped
// in this repo, so the text cannot drift from the license on disk.
import paperboardLicenseText from "../../../../../LICENSE?raw";
import mitLicenseText from "@mileniumhq/paperui/LICENSE?raw";
import twemojiText from "../../assets/flags/TWEMOJI.md?raw";
import { t } from "../../../../shared/lang";

type LicenseKind = "paperboard" | "mit" | "twemoji";

function licenseTitle(kind: LicenseKind): string {
    // strings: a license's name
    if (kind === "paperboard") return "PolyForm Noncommercial 1.0.0";
    if (kind === "twemoji") return "Twemoji (CC-BY 4.0)";
    return t("help.mitLicense");
}

const LICENSE_TEXTS: Record<LicenseKind, string> = {
    paperboard: paperboardLicenseText,
    mit: mitLicenseText,
    twemoji: twemojiText,
};

/** Settings' Help page. */
export default function HelpSettings(props: { compact?: boolean }) {
    // the license stays in the modal after it closes, so it fades out whole
    const [license, setLicense] = createSignal<LicenseKind>("paperboard");
    const [licenseOpen, setLicenseOpen] = createSignal(false);
    const viewLicense = (kind: LicenseKind) => {
        setLicense(kind);
        setLicenseOpen(true);
    };
    const [reportOpen, setReportOpen] = createSignal(false);

    return (
        <PaperPage padding={props.compact ? "full" : undefined}>
            <PaperSettingList autoHeight>
                <PaperSettingItem title={t("help.report")} description={t("help.reportHint")}>
                    <PaperButton onClick={() => setReportOpen(true)}>
                        <PaperIcon>bug_report</PaperIcon>
                        {t("help.report")}
                    </PaperButton>
                </PaperSettingItem>
            </PaperSettingList>
            <IssueReport open={reportOpen()} onClose={() => setReportOpen(false)} />

            <PaperSectionHeader icon="license" title={t("help.licenses")} />
            <PaperSettingList autoHeight>
                <PaperSettingItem title={licenseTitle("paperboard")} description={t("help.paperboardLicenseHint")}>
                    <PaperButton size="small" onClick={() => viewLicense("paperboard")} aria-label={t("help.viewLicense", { license: licenseTitle("paperboard") })}>
                        {t("help.view")}
                    </PaperButton>
                </PaperSettingItem>
                <PaperSettingItem title={licenseTitle("mit")} description={t("help.mitLicenseHint")}>
                    <PaperButton size="small" onClick={() => viewLicense("mit")} aria-label={t("help.viewNamed", { license: licenseTitle("mit") })}>
                        {t("help.view")}
                    </PaperButton>
                </PaperSettingItem>
                <PaperSettingItem title={licenseTitle("twemoji")} description={t("help.twemojiHint")}>
                    <PaperButton size="small" onClick={() => viewLicense("twemoji")} aria-label={t("help.viewNamed", { license: licenseTitle("twemoji") })}>
                        {t("help.view")}
                    </PaperButton>
                </PaperSettingItem>
            </PaperSettingList>

            <PaperModal open={licenseOpen()} onClose={() => setLicenseOpen(false)} title={licenseTitle(license())} size="large">
                <PaperMarkdown text={LICENSE_TEXTS[license()]} />
            </PaperModal>
        </PaperPage>
    );
}
