import { createMemo, type Component } from "solid-js";
import { createAction, PaperButton, PaperModal, PaperText } from "@mileniumhq/paperui";
import type { PanelPlace } from "./panelDialogs";
import { t } from "../../../../shared/lang";

// What opening a disabled panel shows in its place.
const EnablePanelModal: Component<{
    place: PanelPlace | null;
    onClose: () => void;
    /** enables it and opens it */
    onEnable: (place: PanelPlace) => Promise<void>;
}> = (props) => {
    const action = createAction();
    // its words stay while it fades out
    const place = createMemo<PanelPlace | null>((last) => props.place ?? last, null);
    const name = () => place()?.panel.name ?? "";
    const close = () => {
        if (!action.busy()) props.onClose();
    };
    const enable = () => action.run(t("panels.enableFailed", { name: name() }), async () => {
        await props.onEnable(place()!);
        props.onClose();
    });
    return (
        <PaperModal
            open={props.place !== null}
            onClose={close}
            title={place()?.on ? t("panels.disabledTitleOn", { name: name(), computer: place()!.on }) : t("panels.disabledTitle", { name: name() })}
            size="small"
            footer={
                <>
                    <PaperButton variant="text" onClick={close} disabled={action.busy()}>{t("common.cancel")}</PaperButton>
                    <PaperButton variant="primary" onClick={() => void enable()} disabled={action.busy()}>
                        {action.busy() ? t("panels.enabling") : t("panels.enable")}
                    </PaperButton>
                </>
            }
        >
            <PaperText preset="text">{place()?.on ? t("panels.disabledBodyThere") : t("panels.disabledBody")}</PaperText>
        </PaperModal>
    );
};

export default EnablePanelModal;
