import { getVarCss, PaperFlex } from "@mileniumhq/paperui";
import type { JSX } from "solid-js";
import { deviceWidth } from "../shell/view";

/** In a scrolling row, auto margins center the page only when it fits.
 * The edge sits outside the measured page, so no pixels are lost to a border.
 * It stacks what it frames, so the page takes the frame's whole width. */
export function DeviceFrame(props: Omit<JSX.HTMLAttributes<HTMLDivElement>, "style" | "onResize">) {
    return (
        <PaperFlex
            {...props}
            direction="column"
            fullWidth
            minWidth={deviceWidth() ?? 0}
            maxWidth={deviceWidth()}
            shrink={0}
            overflow="clip"
            style={{
                "margin-inline": "auto",
                "border-radius": deviceWidth() ? getVarCss("border-radius") : undefined,
                "box-shadow": deviceWidth() ? `0 0 0 ${getVarCss("thick-border-width")} ${getVarCss("border-strong")}` : undefined,
            }}
        />
    );
}
