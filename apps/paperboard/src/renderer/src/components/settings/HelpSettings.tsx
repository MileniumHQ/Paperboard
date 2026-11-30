import { createSignal } from "solid-js";
import { PaperButton, PaperIcon, PaperMarkdown, PaperModal, PaperPage, PaperSectionHeader, PaperSettingItem, PaperSettingList } from "@mileniumhq/paperui";
import IssueReport from "./IssueReport";
// Inlined at build time: the viewer always shows the exact files shipped
// in this repo, so the text cannot drift from the license on disk.
import paperboardLicenseText from "../../../../../LICENSE?raw";
import mitLicenseText from "@mileniumhq/paperui/LICENSE?raw";

type LicenseKind = "paperboard" | "mit";

const LICENSE_TITLES: Record<LicenseKind, string> = {
    paperboard: "PolyForm Noncommercial 1.0.0",
    mit: "MIT license",
};

const LICENSE_TEXTS: Record<LicenseKind, string> = {
    paperboard: paperboardLicenseText,
    mit: mitLicenseText,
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
                <PaperSettingItem title="Report an Issue" description="Tell Paperboard's maintainer what went wrong.">
                    <PaperButton onClick={() => setReportOpen(true)}>
                        <PaperIcon>bug_report</PaperIcon>
                        Report an Issue
                    </PaperButton>
                </PaperSettingItem>
            </PaperSettingList>
            <IssueReport open={reportOpen()} onClose={() => setReportOpen(false)} />

            <PaperSectionHeader icon="license" title="Licenses" />
            <PaperSettingList autoHeight>
                <PaperSettingItem title={LICENSE_TITLES.paperboard} description="Your Paperboard experience">
                    <PaperButton size="small" onClick={() => viewLicense("paperboard")} aria-label={`View ${LICENSE_TITLES.paperboard} license`}>
                        View
                    </PaperButton>
                </PaperSettingItem>
                <PaperSettingItem title={LICENSE_TITLES.mit} description="Applies to SDKs">
                    <PaperButton size="small" onClick={() => viewLicense("mit")} aria-label={`View ${LICENSE_TITLES.mit}`}>
                        View
                    </PaperButton>
                </PaperSettingItem>
            </PaperSettingList>

            <PaperModal open={licenseOpen()} onClose={() => setLicenseOpen(false)} title={LICENSE_TITLES[license()]} size="large">
                <PaperMarkdown text={LICENSE_TEXTS[license()]} />
            </PaperModal>
        </PaperPage>
    );
}
