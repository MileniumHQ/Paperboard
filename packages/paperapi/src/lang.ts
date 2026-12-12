/// <reference path="./jsonc.d.ts" />
import { createStrings } from "./strings";
import en from "../lang/en.jsonc";
import es from "../lang/es-419.jsonc";
import fr from "../lang/fr-CA.jsonc";

/** PaperAPI's own words, the ones people see when something it does fails: from lang/en.jsonc and its translations. */
export const t = createStrings({ en, "es-419": es, "fr-CA": fr });
