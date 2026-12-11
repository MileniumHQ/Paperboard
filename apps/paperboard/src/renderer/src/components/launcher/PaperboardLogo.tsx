import logo from "../../assets/logo/paperboard-dark.svg?raw";
import motion from "../../motion/logo.module.css";
import styles from "./PaperboardLogo.module.css";

/** The logo with its wordmark, in the theme's text color. Its layers come together as it shows. */
export default function PaperboardLogo(props: { class?: string }) {
    // strings: brand name
    return <div class={`${styles.logo} ${motion.logo} ${props.class ?? ""}`} role="img" aria-label="Paperboard" innerHTML={logo} />;
}
