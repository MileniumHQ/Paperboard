import type { Component, JSX } from "solid-js";
import { getVarCss, PaperPageBar } from "@mileniumhq/paperui";
import motion from "../../motion/topBar.module.css";
import type { ShellFrame } from "./shellFrame";
import styles from "./TopBar.module.css";

export interface TopBarProps {
    title: string;
    crumbs?: string[];
    onSelectCrumb?: (index: number) => void;
    canSelectCrumb?: (index: number) => boolean;
    icon?: JSX.Element;
    onBack: () => void;
    /** nothing else shows while a panel opens: the bar comes with it */
    veiled?: boolean;
    frame: ShellFrame;
}

// The wide layout's bar over what the launcher opened. It is the window's
// title bar, and reads as the phone layout's page bar. The shell's controls
// are drawn over its end (App), where they also are with no bar.
const TopBar: Component<TopBarProps> = (props) => (
    <PaperPageBar
        dense
        class={`${styles.bar} ${motion.bar} ${props.veiled ? motion.veiled : ""}`}
        style={{
            "padding-left": `calc(${props.frame.left()}px - ${getVarCss("uigap-half")})`,
            "padding-right": `calc(${getVarCss("uigap")} + ${props.frame.right() + props.frame.controlsWidth()}px)`,
        }}
        title={props.title}
        crumbs={props.crumbs}
        onSelectCrumb={props.onSelectCrumb}
        canSelectCrumb={props.canSelectCrumb}
        icon={props.icon}
        onBack={() => props.onBack()}
    />
);

export default TopBar;
