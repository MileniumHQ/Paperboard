import type { Component } from "solid-js";
import { PaperButton, PaperModal, PaperText } from "@mileniumhq/paperui";

/** Asked before the first computer is added: from then on, the network reaches this one. */
const OpenToNetworkModal: Component<{ open: boolean; onClose: () => void; onAllow: () => void }> = (props) => (
    <PaperModal
        open={props.open}
        onClose={() => props.onClose()}
        title="Let computers reach this one?"
        size="small"
        footer={
            <>
                <PaperButton variant="text" onClick={() => props.onClose()}>Cancel</PaperButton>
                <PaperButton variant="primary" onClick={() => props.onAllow()}>Allow</PaperButton>
            </>
        }
    >
        <PaperText preset="text">
            Your computers will be able to open each other's panels and files.
        </PaperText>
    </PaperModal>
);

export default OpenToNetworkModal;
