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
            Computers you add can open this computer's panels and files, and it can open theirs. All of your computers pair with each other: one added to any of them is added to this one. Paperboard listens on your network while you have a computer added, and only lets those in.
        </PaperText>
        <PaperText preset="hint">Your system may also ask to let Paperboard through its firewall. Removing the last computer stops all of it.</PaperText>
    </PaperModal>
);

export default OpenToNetworkModal;
