import styles from "./viewers.module.css";
import { Failure } from "./Failure";
import { createMemo, createSignal, Match, Switch } from "solid-js";
import { PaperFileView } from "../../PaperFileView";
import { PaperLoader } from "../../PaperLoader";
import { createFileRead } from "./read";
import { Cut } from "./TextView";
import { archiveFolders } from "./archive/folders";
import { readArchive } from "./archive/read";

/** What is inside an archive, in a PaperFileView whose folders start open; nothing is unpacked, and nothing in it can be changed. */
export function ArchiveView(props: { src: string; name: string; onError: (message: string) => void }) {
    const read = createFileRead(
        () => props.src,
        readArchive,
        (message) => props.onError(`${props.name} ${message}`),
    );
    const folders = createMemo(() => {
        const listing = read.value();
        return listing ? archiveFolders(listing) : null;
    });
    const [selection, setSelection] = createSignal<string[]>([]);
    const note = () => {
        const listing = read.value()!;
        if (listing.total === null) return `Showing the first ${listing.entries.length.toLocaleString()} entries.`;
        return listing.total > listing.entries.length ? `Showing ${listing.entries.length.toLocaleString()} of ${listing.total.toLocaleString()} entries.` : "";
    };
    return (
        <Switch>
            <Match when={read.error()}>
                <Failure title={`${props.name} ${read.error()}`} />
            </Match>
            <Match when={!folders()}>
                <PaperLoader class={styles.centered} loaderStatus="indeterminate" delay={150} label={`Loading ${props.name}`} />
            </Match>
            <Match when={read.value()!.total === 0}>
                <Failure icon="folder_zip" title={`${props.name} is empty`} alert={false} />
            </Match>
            <Match when={true}>
                <div class={styles.archive}>
                    <PaperFileView
                        class={styles.archiveList}
                        aria-label={`Contents of ${props.name}`}
                        folder=""
                        mode="list"
                        openFolders
                        list={async (folder) => folders()!.get(folder) ?? []}
                        selection={selection()}
                        onSelectionChange={setSelection}
                        onOpen={() => {}}
                    />
                    <Cut shown={!!note()} what="" rows={note()} />
                </div>
            </Match>
        </Switch>
    );
}
