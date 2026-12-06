import logo from "../../assets/logo/paperboard-dark.svg?raw";
import motion from "../../motion/logo.module.css";
import styles from "./PaperboardLogo.module.css";

/** The logo with its wordmark, in the theme's text color. Its layers come together as it shows. */
export default function PaperboardLogo(props: {
    class?: string;
    ref?: (el: HTMLDivElement) => void;
    onClick?: () => void;
    /** the icon is elsewhere: only the wordmark shows */
    iconAway?: boolean;
}) {
    return (
        <div
            ref={props.ref}
            class={`${styles.logo} ${motion.logo} ${props.class ?? ""}`}
            classList={{ [styles.iconAway]: props.iconAway }}
            role="img"
            aria-label="Paperboard"
            onClick={() => props.onClick?.()}
            innerHTML={logo}
        />
    );
}
