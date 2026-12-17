import { createSignal, For, Show } from "solid-js";
import { PaperButton, PaperFlex, PaperIcon, PaperList, PaperListItem, PaperPage, PaperSectionHeader } from "@mileniumhq/paperui";
import type { ComputerInfo } from "../../lib/shell";
import ComputerState from "../computer/ComputerState";
import ShowCodeModal from "../computer/ShowCodeModal";
import { t } from "../../../../shared/lang";

/** Settings' Computers page. */
export default function ComputersSettings(props: {
    computers: readonly ComputerInfo[];
    compact?: boolean;
    onInfo: (id: string) => void;
    /** absent where the host can't remove computers */
    onRemove?: (id: string) => void;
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
            <PaperSectionHeader title={t("settings.computers")}>
                <PaperFlex direction="row" gap="half">
                    <Show when={props.onShowCode}>
                        <PaperButton size="small" variant="outline" onClick={() => void showCode()}>
                            <PaperIcon>pin</PaperIcon>
                            {t("computers.showCode")}
                        </PaperButton>
                    </Show>
                    <PaperButton size="small" variant="primary" onClick={() => props.onAdd()}>
                        <PaperIcon>add</PaperIcon>
                        {t("computers.add")}
                    </PaperButton>
                </PaperFlex>
            </PaperSectionHeader>
            <PaperList selectable={false} standalone>
                <For each={props.computers}>
                    {(computer) => (
                        <PaperListItem
                            value={computer.id}
                            icon={<PaperIcon symbol={computer.icon} />}
                            description={<ComputerState computer={computer} />}
                            actions={
                                <>
                                    <Show when={!computer.isLocal && props.onRemove}>
                                        <PaperButton icon size="tiny" onClick={() => props.onRemove!(computer.id)} title={t("computers.remove")} aria-label={t("computers.removeLabel", { name: computer.name })}>
                                            delete
                                        </PaperButton>
                                    </Show>
                                    <PaperButton icon size="tiny" onClick={() => props.onInfo(computer.id)} title={t("computers.info")} aria-label={t("computers.infoLabel", { name: computer.name })}>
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
