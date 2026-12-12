import { getVarCss } from "@mileniumhq/paperui";
import type { Language } from "@mileniumhq/paperapi/strings";
import en from "../../assets/flags/en.svg";
import es from "../../assets/flags/es-419.svg";
import fr from "../../assets/flags/fr-CA.svg";

// two Twemoji flags split corner to corner (CC-BY 4.0, credited in Help → Licenses)
const FLAGS: Record<Language, string> = { en, "es-419": es, "fr-CA": fr };

/** A language's flags, sized to the icon slot it sits in. */
export function LanguageFlag(props: { language: Language }) {
    const size = getVarCss("icon-size-medium");
    return <img src={FLAGS[props.language]} alt="" style={{ width: size, height: size, "flex-shrink": 0 }} />;
}
