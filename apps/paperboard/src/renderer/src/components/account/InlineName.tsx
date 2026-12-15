import { createSignal, Show } from "solid-js";
import { createAction, PaperButton, PaperFlex, PaperInput } from "@mileniumhq/paperui";
import { t } from "../../../../shared/lang";

// A row's name, renamed where it stands: the pencil turns it into a field,
// Enter or the check saves, Escape leaves it as it was.
export default function InlineName(props: { name: string; label: string; failure: string; onRename: (name: string) => Promise<unknown> }) {
    const [editing, setEditing] = createSignal(false);
    const [draft, setDraft] = createSignal("");
    const action = createAction();
    const start = () => {
        setDraft(props.name);
        setEditing(true);
    };
    const save = async () => {
        const name = draft().trim();
        if (!name || name === props.name) {
            setEditing(false);
            return;
        }
        if (await action.run(props.failure, () => props.onRename(name))) setEditing(false);
    };
    return (
        <Show
            when={editing()}
            fallback={
                <PaperFlex direction="row" align="center" gap="onefourth" minWidth={0}>
                    <span>{props.name}</span>
                    <PaperButton icon size="tiny" variant="text" title={t("account.rename")} aria-label={t("account.renameNamed", { name: props.name })} onClick={start}>
                        edit
                    </PaperButton>
                </PaperFlex>
            }
        >
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    void save();
                }}
            >
                <PaperInput
                    size="small"
                    aria-label={props.label}
                    maxLength={64}
                    value={draft()}
                    disabled={action.busy()}
                    ref={(el) => queueMicrotask(() => el.select())}
                    onInput={(e) => setDraft(e.currentTarget.value)}
                    onKeyDown={(e) => {
                        if (e.key !== "Escape") return;
                        e.preventDefault();
                        e.stopPropagation();
                        setEditing(false);
                    }}
                    action={
                        <PaperButton icon size="small" type="submit" busy={action.busy()} title={t("account.save")} aria-label={t("account.save")}>
                            check
                        </PaperButton>
                    }
                />
            </form>
        </Show>
    );
}
