// Home's side of widget options: asks the service of one panel, on one
// computer, what an option's dropdown offers. Panel and computer are both
// explicit; nothing here falls back to "the current panel".
import { WIDGET_CHOICES_COMMAND } from "./serviceCalls";
import { callEntry } from "./blockCalls";
import { parseWidgetChoices, type WidgetChoice } from "./widgetManifest";

const WIDGET_CHOICES_TIMEOUT_MS = 10_000;

export async function getWidgetChoices(
    computerId: string,
    panelId: string,
    widgetId: string,
    optionId: string,
): Promise<WidgetChoice[]> {
    const answer = await callEntry(panelId, `command.${WIDGET_CHOICES_COMMAND}`, { inputs: { widget: widgetId, option: optionId } }, {
        computer: computerId,
        timeoutMs: WIDGET_CHOICES_TIMEOUT_MS,
    });
    return parseWidgetChoices(answer);
}
