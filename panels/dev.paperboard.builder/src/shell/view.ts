// What the top bar picks for how a page is seen: the device width, and
// whether the page is previewed as a visitor sees it instead of edited.
// The top bar sets them; the canvas reads them.
import { createSignal } from "solid-js";
import { t } from "../lang";

export type Device = "desktop" | "tablet" | "phone";

export interface DeviceSpec {
    value: Device;
    /** a Material Symbols name */
    icon: string;
    label: () => string;
    /** the width the page is laid out at, in CSS pixels; undefined fills the canvas */
    width: number | undefined;
}

export const DEVICES: readonly DeviceSpec[] = [
    { value: "desktop", icon: "desktop_windows", label: () => t("shell.device.desktop"), width: undefined },
    { value: "tablet", icon: "tablet", label: () => t("shell.device.tablet"), width: 768 },
    { value: "phone", icon: "smartphone", label: () => t("shell.device.phone"), width: 390 },
];

const [device, setDevice] = createSignal<Device>("desktop");
const [previewing, setPreviewing] = createSignal(false);

/** The device the page is laid out for. */
export { device, setDevice };
/** The page is shown as a visitor sees it: no library, inspector or selection. */
export { previewing, setPreviewing };

/** The width the page is laid out at now, in CSS pixels; undefined fills the canvas. */
export const deviceWidth = () => DEVICES.find((spec) => spec.value === device())!.width;
