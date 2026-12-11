import { PaperFileBrowser, PaperFlex, PaperPageHeader, PaperText, type PaperFileReveal } from "@mileniumhq/paperui";
import { useServer } from "../lib/server";
import { t } from "../lang";

// Files: the server folder as a tree with an editor. The Configure button on
// a plugin or mod opens this tab at that add-on's settings via `reveal`.
// Leaving the tab with unsaved edits asks first: `guardLeaving` takes the
// browser's question for every way out of the tab.
export default function Files(props: { reveal: PaperFileReveal | null; guardLeaving: (confirmLeave: () => Promise<boolean>) => void }) {
    // the service owns every path check and size cap; these only carry the request
    const { calls, onChanged } = useServer();
    return (
        <>
            <PaperPageHeader icon="folder" title={t("files.title")}>
                <PaperText size={2} color="text-subtle">
                    {t("files.note")}
                </PaperText>
            </PaperPageHeader>
            <PaperFlex direction="row" flex minHeight={0}>
                <PaperFileBrowser
                    rootLabel={t("files.root")}
                    list={(path) => calls.listServerFiles({ path })}
                    read={(path) => calls.readServerFile({ path })}
                    write={(path, text, version) => calls.writeServerFile({ path, text, version })}
                    changed={onChanged}
                    reveal={props.reveal}
                    ref={(browser) => props.guardLeaving(browser.confirmLeave)}
                />
            </PaperFlex>
        </>
    );
}
