// Widgets Paperboard ships itself. They draw in the shell, with no frame
// and no panel, so they cost almost nothing to keep on Home.
import { type Component, splitProps } from "solid-js";
import { Dynamic } from "solid-js/web";
import Clock from "./Clock";
import type { BuiltinWidget, BuiltinWidgetProps } from "./types";
import UsageDonut from "./UsageDonut";
import { Disk, Network, Uptime } from "./SystemWidgets";
import { Computers, Panels } from "./ListWidgets";
import Flag from "./Flag";
import { FLAGS, flagName } from "./flags";
import styles from "./Builtins.module.css";
import { t } from "../../../../../shared/lang";

export type { BuiltinWidget, BuiltinWidgetProps } from "./types";
export { defaultHomeItems } from "./defaults";

/** Every built-in widget, its words in the person's language. */
export const builtinWidgets = (): BuiltinWidget[] => [
    {
        declaration: { id: "clock", name: t("widgets.clock.name"), description: t("widgets.clock.description"), sizes: ["2x1", "2x2", "4x1"] },
        perComputer: false,
        component: Clock,
    },
    {
        declaration: {
            id: "cpu",
            name: t("widgets.cpu.name"),
            description: t("widgets.cpu.description"),
            sizes: ["1x1", "2x1", "2x2"],
        },
        perComputer: true,
        component: (props) => <UsageDonut {...props} metric="cpu" />,
    },
    {
        declaration: {
            id: "memory",
            name: t("widgets.memory.name"),
            description: t("widgets.memory.description"),
            sizes: ["1x1", "2x1", "2x2"],
        },
        perComputer: true,
        component: (props) => <UsageDonut {...props} metric="memory" />,
    },
    {
        declaration: { id: "disk", name: t("widgets.disk.name"), description: t("widgets.disk.description"), sizes: ["1x1", "2x1"] },
        perComputer: true,
        component: Disk,
    },
    {
        declaration: { id: "network", name: t("widgets.network.name"), description: t("widgets.network.description"), sizes: ["2x1", "2x2"] },
        perComputer: true,
        component: Network,
    },
    {
        declaration: { id: "uptime", name: t("widgets.uptime.name"), description: t("widgets.uptime.description"), sizes: ["1x1"] },
        perComputer: true,
        component: Uptime,
    },
    {
        declaration: { id: "panels", name: t("widgets.panels.name"), description: t("widgets.panels.description"), sizes: ["2x2", "2x1"] },
        perComputer: true,
        component: Panels,
    },
    {
        declaration: { id: "computers", name: t("widgets.computers.name"), description: t("widgets.computers.description"), sizes: ["2x1", "2x2"] },
        perComputer: false,
        component: Computers,
    },
    {
        declaration: { id: "flag", name: t("widgets.flag.name"), sizes: ["1x1", "1x2", "2x1", "2x2", "3x2", "4x2"], options: [{ id: "flag", label: t("widgets.flag.option") }] },
        perComputer: false,
        choices: { flag: FLAGS.map((flag) => ({ value: flag.id, label: flagName(flag.id) })) },
        unlisted: true,
        component: Flag,
    },
];

/** A built-in widget's content, sized by its tile or gallery preview. */
export const BuiltinView: Component<BuiltinWidgetProps & { widget: BuiltinWidget }> = (props) => {
    const [local, rest] = splitProps(props, ["widget"]);
    return (
        <div class={styles.root}>
            <Dynamic component={local.widget.component} {...rest} />
        </div>
    );
};

export function builtinWidget(id: string): BuiltinWidget | undefined {
    return builtinWidgets().find((widget) => widget.declaration.id === id);
}
