import { createEffect, createSignal, on, Show, splitProps, type JSX } from "solid-js";
import { PaperMenuBar } from "../PaperMenuBar";
import { cx } from "../../utils/cx";
import { showError } from "../../utils/toasts";
import { t } from "../../lang";
import styles from "./index.module.css";

export interface PaperEditorBarProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "onChange"> {
    /** The name of what is open, such as a project or a page. */
    name: string;
    /** The name field's accessible name, such as "Project name". */
    nameLabel: string;
    /**
     * Renames in place: Enter or leaving the field saves, Escape puts the
     * name back. A rejection puts it back too and shows why in a toast.
     * Without it, the name is plain text.
     */
    onRename?: (name: string) => Promise<unknown> | void;
    /** The longest name the field takes. */
    maxLength?: number;
    /** Locks the name field, such as while nothing is open. */
    disabled?: boolean;
    /** Before the name, such as a Back button. */
    start?: JSX.Element;
    /** On the name's line, after it, such as where the project runs. */
    beside?: JSX.Element;
    /** The menus under the name: PaperMenuBarMenu elements, drawn tiny. */
    menus: JSX.Element;
    /** In the middle of the bar, centered on it, such as a width switch. */
    center?: JSX.Element;
    /** At the end of the bar, such as Run or Publish. */
    end?: JSX.Element;
}

/**
 * The bar over an editor: the open thing's name, renamed in place, over a
 * tiny menu bar, with the editor's own controls in the middle and its
 * actions at the end. The middle stays centered on the bar however wide the
 * sides are.
 */
export function PaperEditorBar(props: PaperEditorBarProps) {
    const [local, rest] = splitProps(props, ["name", "nameLabel", "onRename", "maxLength", "disabled", "start", "beside", "menus", "center", "end", "class"]);
    return (
        <div {...rest} class={cx(styles.PaperEditorBar, local.class)}>
            <div class={styles.start}>
                {local.start}
                <div class={styles.heading}>
                    <div class={styles.title}>
                        <Show
                            when={local.onRename}
                            fallback={
                                <span class={cx(styles.name, styles.plain)} title={local.name}>
                                    {local.name}
                                </span>
                            }
                        >
                            {(rename) => <NameField name={local.name} label={local.nameLabel} maxLength={local.maxLength} disabled={local.disabled} onRename={rename()} />}
                        </Show>
                        {local.beside}
                    </div>
                    <PaperMenuBar aria-label={local.name || local.nameLabel} size="tiny" class={styles.menus}>
                        {local.menus}
                    </PaperMenuBar>
                </div>
            </div>
            <div class={styles.center}>{local.center}</div>
            <div class={styles.end}>{local.end}</div>
        </div>
    );
}

function NameField(props: { name: string; label: string; maxLength?: number; disabled?: boolean; onRename: (name: string) => Promise<unknown> | void }) {
    const [draft, setDraft] = createSignal(props.name);
    const [editing, setEditing] = createSignal(false);
    // a name announced while nobody is typing is the one to show
    createEffect(on(() => props.name, (name) => {
        if (!editing()) setDraft(name);
    }));
    const commit = async () => {
        if (!editing()) return;
        const name = draft().trim();
        setEditing(false);
        if (!name || name === props.name) {
            setDraft(props.name);
            return;
        }
        try {
            await props.onRename(name);
        } catch (err) {
            // the name goes back, unless they have started typing another
            if (!editing()) setDraft(props.name);
            showError(t("editorBar.renameFailed"), err);
        }
    };
    return (
        <input
            class={styles.name}
            aria-label={props.label}
            title={props.label}
            maxLength={props.maxLength}
            disabled={props.disabled}
            spellcheck={false}
            autocomplete="off"
            value={draft()}
            onFocus={() => setEditing(true)}
            onInput={(e) => {
                setEditing(true);
                setDraft(e.currentTarget.value);
            }}
            onBlur={() => void commit()}
            onKeyDown={(e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    void commit();
                    e.currentTarget.blur();
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    setEditing(false);
                    setDraft(props.name);
                    e.currentTarget.blur();
                }
            }}
        />
    );
}
