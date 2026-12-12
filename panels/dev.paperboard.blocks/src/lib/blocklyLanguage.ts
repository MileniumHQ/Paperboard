// Blockly's own blocks (if, repeat, create text with…) and menus in the
// language Paperboard shows: imported before anything makes a block.
import * as Blockly from "blockly";
import * as es from "blockly/msg/es";
import * as fr from "blockly/msg/fr";
import { currentLanguage, type Language } from "@mileniumhq/paperapi/strings";

// English is Blockly's own, already set
const MESSAGES: Record<Exclude<Language, "en">, typeof es> = { "es-419": es, "fr-CA": fr };

const language = currentLanguage();
// each file's every export is a message (TypeScript adds a default to the namespace, which it hasn't)
if (language !== "en") Blockly.setLocale(MESSAGES[language] as unknown as Record<string, string>);
