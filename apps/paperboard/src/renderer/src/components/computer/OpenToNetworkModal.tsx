import type { Component } from "solid-js";
import { PaperButton, PaperModal, PaperText } from "@mileniumhq/paperui";
import { t } from "../../../../shared/lang";

/** Asked before the first computer is added: from then on, the network reaches this one. */
const OpenToNetworkModal: Component<{ open: boolean; onClose: () => void; onAllow: () => void }> = (props) => (
    <PaperModal
        open={props.open}
        onClose={() => props.onClose()}
        title={t("openToNetwork.title")}
        size="small"
        footer={
            <>
                <PaperButton variant="text" onClick={() => props.onClose()}>{t("common.cancel")}</PaperButton>
                <PaperButton variant="primary" onClick={() => props.onAllow()}>{t("openToNetwork.allow")}</PaperButton>
            </>
        }
    >
        <PaperText preset="text">
            {t("openToNetwork.body")}
        </PaperText>
    </PaperModal>
);

export default OpenToNetworkModal;
