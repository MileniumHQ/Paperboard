// The top bar: the open page's name, then the device it is laid out for
// and Preview (src/shell/view.ts holds both, for the canvas to read).
import { PaperButton, PaperFlex, PaperIcon, PaperText } from "@mileniumhq/paperui";
import { Segmented } from "../inspector/Segmented";
import { DEVICES, device, type Device, previewing, setDevice, setPreviewing } from "./view";
import { t } from "../lang";

export function TopBar(props: {
    /** the open page's name, or undefined while none is open */
    title: string | undefined;
}) {
    const open = () => props.title !== undefined;
    return (
        <PaperFlex role="toolbar" aria-label={t("regions.topBar")} direction="row" align="center" justify="space-between" gap="full" paddingX="full" paddingY="half" minWidth={0}>
            <PaperFlex direction="row" align="center" gap="half" minWidth={0}>
                <PaperIcon>web</PaperIcon>
                <PaperText preset="heading" truncate>{props.title}</PaperText>
            </PaperFlex>
            <PaperFlex direction="row" align="center" gap="full" shrink={0}>
                <Segmented
                    label={t("shell.device.label")}
                    iconOnly
                    segments={DEVICES.map((spec) => ({ value: spec.value, label: spec.label(), icon: spec.icon }))}
                    value={device()}
                    onChange={(value) => setDevice(value as Device)}
                    disabled={!open()}
                />
                <PaperButton size="small" variant={previewing() ? "primary" : undefined} aria-pressed={previewing()} disabled={!open()} onClick={() => setPreviewing(!previewing())}>
                    <PaperIcon>visibility</PaperIcon>
                    {t("shell.preview")}
                </PaperButton>
            </PaperFlex>
        </PaperFlex>
    );
}
