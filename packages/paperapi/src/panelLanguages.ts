// A panel's own words in other languages: the `languages` block of its
// manifest. One implementation of the rule: the packer, the doctor, the
// daemon and Origami check it here, and the daemon and the Panel Library
// show a panel in a language with panelIn.
//
//   "languages": {
//     "fr-CA": {
//       "name": "Serveur de jeu",
//       "description": "Vos serveurs de jeu, au même endroit",
//       "widgets": {
//         "status": { "name": "État du serveur", "description": "…", "options": { "server": "Serveur" } }
//       }
//     }
//   }
//
// Everything is optional: what a language leaves out shows in English. A
// name that is a brand stays as it is; a generic one ("Game Server") reads
// best translated.

import { isLanguage, type Language } from "./strings";
import type { WidgetDeclaration } from "./widgetManifest";

const MAX_NAME = 128;
const MAX_DESCRIPTION = 2048;
const MAX_WIDGET_NAME = 64;
const MAX_WIDGET_DESCRIPTION = 256;
const MAX_OPTION_LABEL = 64;

/** A language a panel is translated into: every one Paperboard has but English, which the manifest itself is in. */
export type PanelLanguage = Exclude<Language, "en">;

export interface WidgetTranslation {
    name?: string;
    description?: string;
    /** each option's label, by option id */
    options?: Record<string, string>;
}

export interface PanelTranslation {
    name?: string;
    description?: string;
    /** by widget id */
    widgets?: Record<string, WidgetTranslation>;
}

export type PanelLanguages = Partial<Record<PanelLanguage, PanelTranslation>>;

export function isPanelLanguage(value: unknown): value is PanelLanguage {
    return isLanguage(value) && value !== "en";
}

function isObject(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === "object" && !Array.isArray(v);
}

function words(raw: unknown, max: number, field: string): string {
    if (typeof raw !== "string" || !raw.trim() || raw.length > max) {
        throw new Error(`${field} must be 1-${max} characters`);
    }
    return raw.trim();
}

function widgetTranslation(raw: unknown, widget: WidgetDeclaration, field: string): WidgetTranslation {
    if (!isObject(raw)) throw new Error(`${field} must be an object`);
    const out: WidgetTranslation = {};
    if (raw.name !== undefined) out.name = words(raw.name, MAX_WIDGET_NAME, `${field}.name`);
    if (raw.description !== undefined) {
        if (widget.description === undefined) throw new Error(`${field}.description translates a description the widget doesn't have`);
        out.description = words(raw.description, MAX_WIDGET_DESCRIPTION, `${field}.description`);
    }
    if (raw.options !== undefined) {
        if (!isObject(raw.options)) throw new Error(`${field}.options must be an object`);
        const options: Record<string, string> = {};
        for (const [id, label] of Object.entries(raw.options)) {
            if (!widget.options?.some((option) => option.id === id)) throw new Error(`${field}.options.${id}: the widget has no option "${id}"`);
            options[id] = words(label, MAX_OPTION_LABEL, `${field}.options.${id}`);
        }
        out.options = options;
    }
    return out;
}

/**
 * A manifest's `languages`, checked against its widgets; throws on a
 * language Paperboard doesn't have, a widget or option it doesn't declare,
 * or text that is empty or too long. Undefined is no translation.
 */
export function validatePanelLanguages(raw: unknown, widgets: WidgetDeclaration[] = []): PanelLanguages {
    if (raw === undefined) return {};
    if (!isObject(raw)) throw new Error("languages must be an object");
    const out: PanelLanguages = {};
    for (const [language, translation] of Object.entries(raw)) {
        const field = `languages.${language}`;
        if (!isPanelLanguage(language)) throw new Error(`${field}: a panel is translated into es-419 or fr-CA`);
        if (!isObject(translation)) throw new Error(`${field} must be an object`);
        const checked: PanelTranslation = {};
        if (translation.name !== undefined) checked.name = words(translation.name, MAX_NAME, `${field}.name`);
        if (translation.description !== undefined) checked.description = words(translation.description, MAX_DESCRIPTION, `${field}.description`);
        if (translation.widgets !== undefined) {
            if (!isObject(translation.widgets)) throw new Error(`${field}.widgets must be an object`);
            const byId: Record<string, WidgetTranslation> = {};
            for (const [id, words] of Object.entries(translation.widgets)) {
                const widget = widgets.find((w) => w.id === id);
                if (!widget) throw new Error(`${field}.widgets.${id}: the panel has no widget "${id}"`);
                byId[id] = widgetTranslation(words, widget, `${field}.widgets.${id}`);
            }
            checked.widgets = byId;
        }
        out[language] = checked;
    }
    return out;
}

interface Translatable {
    name?: string;
    description?: string;
    widgets?: WidgetDeclaration[];
}

/** A panel as a language shows it: its translated name, description and widgets where it has them, English's elsewhere. */
export function panelIn<T extends Translatable>(panel: T, languages: PanelLanguages | undefined, language: Language): T {
    const translation = language === "en" ? undefined : languages?.[language];
    if (!translation) return panel;
    const out: T = { ...panel };
    if (translation.name) out.name = translation.name;
    if (translation.description) out.description = translation.description;
    if (panel.widgets && translation.widgets) {
        out.widgets = panel.widgets.map((widget) => {
            const words = translation.widgets?.[widget.id];
            if (!words) return widget;
            return {
                ...widget,
                ...(words.name ? { name: words.name } : {}),
                ...(words.description ? { description: words.description } : {}),
                ...(widget.options && words.options
                    ? { options: widget.options.map((option) => ({ ...option, label: words.options?.[option.id] ?? option.label })) }
                    : {}),
            };
        });
    }
    return out;
}

/**
 * A registry record's name and description as a language shows them, from
 * the manifest it was published with. Origami checked that manifest at
 * publish; anything else in it here is no translation.
 */
export function publishedIn(words: { name?: string; description?: string }, languages: unknown, language: Language): { name?: string; description?: string } {
    const translation = language === "en" || !isObject(languages) ? undefined : languages[language];
    if (!isObject(translation)) return words;
    return {
        name: typeof translation.name === "string" && translation.name.trim() ? translation.name : words.name,
        description: typeof translation.description === "string" && translation.description.trim() ? translation.description : words.description,
    };
}
