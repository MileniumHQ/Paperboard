import { createSignal, For, Show } from "solid-js";
import { PaperButton, PaperFlex, PaperIcon, PaperList, PaperListItem, PaperPage, PaperSectionHeader } from "@mileniumhq/paperui";
import type { ComputerInfo } from "../../lib/shell";
import ComputerState, { ComputerGlyph } from "../computer/ComputerState";
import ShowCodeModal from "../computer/ShowCodeModal";

/** Settings' Computers page. */
export default function ComputersSettings(props: {
    computers: readonly ComputerInfo[];
    compact?: boolean;
    onInfo: (id: string) => void;
    onRemove: (id: string) => void;
    onAdd: () => void;
    /** asks to open this computer to the network first; absent where this computer isn't one to add */
    onShowCode?: () => Promise<boolean>;
}) {
    const [codeOpen, setCodeOpen] = createSignal(false);
    const showCode = async () => {
        if (await props.onShowCode!()) setCodeOpen(true);
    };
    return (
        <PaperPage padding={props.compact ? "full" : undefined}>
            <PaperSectionHeader title="Computers">
                <PaperFlex direction="row" gap="half">
                    <Show when={props.onShowCode}>
                        <PaperButton size="small" variant="outline" onClick={() => void showCode()}>
                            <PaperIcon>pin</PaperIcon>
                            Show Code
                        </PaperButton>
                    </Show>
                    <PaperButton size="small" variant="primary" onClick={() => props.onAdd()}>
                        <PaperIcon>add</PaperIcon>
                        Add Computer
                    </PaperButton>
                </PaperFlex>
            </PaperSectionHeader>
            <PaperList selectable={false} standalone>
                <For each={props.computers}>
                    {(computer) => (
                        <PaperListItem
                            value={computer.id}
                            icon={<ComputerGlyph computer={computer} />}
                            description={<ComputerState computer={computer} />}
                            actions={
                                <>
                                    <Show when={!computer.isLocal}>
                                        <PaperButton icon size="tiny" onClick={() => props.onRemove(computer.id)} title="Remove" aria-label={`Remove ${computer.name}`}>
                                            delete
                                        </PaperButton>
                                    </Show>
                                    <PaperButton icon size="tiny" onClick={() => props.onInfo(computer.id)} title="Info" aria-label={`Info on ${computer.name}`}>
                                        info
                                    </PaperButton>
                                </>
                            }
                        >
                            {computer.name}
                        </PaperListItem>
                    )}
                </For>
            </PaperList>
            <ShowCodeModal open={codeOpen()} onClose={() => setCodeOpen(false)} />
        </PaperPage>
    );
}
