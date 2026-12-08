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
            Paperboard will listen on your network for your computers. Each one you add can use this one as you can: its panels, files and programs.
        </PaperText>
    </PaperModal>
);

export default OpenToNetworkModal;
