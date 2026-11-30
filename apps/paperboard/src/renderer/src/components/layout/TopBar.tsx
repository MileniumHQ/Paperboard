import type { Component, JSX } from "solid-js";
import { getVarCss, PaperPageBar } from "@mileniumhq/paperui";
import ShellControls, { type ShellControlsProps } from "./ShellControls";
import { createTitlebarInsets } from "./titlebar";
import styles from "./TopBar.module.css";

export interface TopBarProps {
    title: string;
    crumbs?: string[];
    icon?: JSX.Element;
    onBack: () => void;
    /** nothing else shows while a panel opens: the bar comes with it */
    veiled?: boolean;
    controls: ShellControlsProps;
}

// The wide layout's bar over what the launcher opened. It is the window's
// title bar, and reads as the phone layout's page bar.
const TopBar: Component<TopBarProps> = (props) => {
    const insets = createTitlebarInsets();
    return (
        <PaperPageBar
            dense
            class={`${styles.bar} ${props.veiled ? styles.veiled : ""}`}
            style={{
                "padding-left": `calc(${insets.left()}px - ${getVarCss("uigap-half")})`,
                "padding-right": `calc(${getVarCss("uigap-threefourths")} + ${insets.right()}px)`,
            }}
            title={props.title}
            crumbs={props.crumbs}
            icon={props.icon}
            onBack={() => props.onBack()}
        >
            <div class={styles.controls}>
                <ShellControls {...props.controls} />
            </div>
        </PaperPageBar>
    );
};

export default TopBar;
