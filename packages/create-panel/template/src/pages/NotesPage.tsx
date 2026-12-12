// A page that keeps something: the panel's config, saved under its own id.
// A note that can't be read is said where it would be, with Try again; a save
// that fails is said in a toast. Neither is ever dropped.
import { createSignal, Match, Show, Switch } from "solid-js";
import {
    createRead,
    PaperButton,
    PaperCard,
    PaperError,
    PaperFlex,
    PaperInput,
    PaperLoader,
    PaperPageHeader,
    PaperText,
    showError,
} from "@mileniumhq/paperui";
import { config } from "@mileniumhq/paperapi";
import { PANEL_ID } from "../panel";
import { t } from "../lang";

interface PanelConfig {
    note?: string;
}

export default function NotesPage() {
    const [note, setNote] = createSignal("");
    const [saved, setSaved] = createSignal(false);

    // the saved note, read once: until it is, there is nothing to edit
    const stored = createRead(async () => {
        const read = await config.get<PanelConfig>(PANEL_ID);
        setNote(typeof read?.note === "string" ? read.note : "");
        return true;
    });

    const save = async () => {
        setSaved(false);
        try {
            // read, change, write: other keys in the config survive the save
            const read = await config.get<PanelConfig>(PANEL_ID);
            await config.set({ ...(read ?? {}), note: note() }, PANEL_ID);
            setSaved(true);
        } catch (err) {
            showError(t("notes.saveFailed"), err, { retry: () => void save() });
        }
    };

    return (
        <>
            <PaperPageHeader icon="edit" title={t("notes.title")} subtitle={t("notes.subtitle")} />
            <Switch>
                <Match when={stored.value()}>
                    <PaperCard>
                        <PaperFlex direction="column" padding="full" gap="full">
                            <PaperInput
                                fullWidth
                                label={t("notes.label")}
                                placeholder={t("notes.placeholder")}
                                value={note()}
                                onInput={(e) => {
                                    setNote(e.currentTarget.value);
                                    setSaved(false);
                                }}
                            />
                            <PaperFlex direction="row" gap="half" align="center">
                                <PaperButton onClick={() => void save()}>{t("notes.save")}</PaperButton>
                                <Show when={saved()}>
                                    <PaperText size={2} color="text-subtle">
                                        {t("notes.saved")}
                                    </PaperText>
                                </Show>
                            </PaperFlex>
                        </PaperFlex>
                    </PaperCard>
                </Match>
                <Match when={stored.error()}>
                    {(err) => (
                        <PaperError
                            fill
                            title={t("notes.loadFailed")}
                            error={err()}
                            action={{ label: t("common.tryAgain"), disabled: stored.loading(), onClick: () => void stored.reload() }}
                        />
                    )}
                </Match>
                <Match when={true}>
                    <PaperLoader loaderStatus="indeterminate" label={t("notes.reading")} />
                </Match>
            </Switch>
        </>
    );
}
