// Loaded by Shotkit alone through the renderer's dev server. The app has
// no color field, and its symbol field sits beside the host's system info.
import { PaperInput, PaperModal } from "@mileniumhq/paperui";
import { render } from "solid-js/web";

export function openPickerField(name: string, type: "color" | "symbol", value: string) {
    render(() => (
        <PaperModal open size="small" icon="palette" title={name}>
            <PaperInput type={type} alpha={type === "color"} defaultValue={value} fullWidth />
        </PaperModal>
    ), document.body.appendChild(document.createElement("div")));
}
