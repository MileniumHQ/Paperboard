import { createSignal } from "solid-js";
import {
    computerAway,
    PaperButton,
    PaperCard,
    PaperCode,
    PaperComputerAway,
    PaperComputerNotes,
    PaperFlex,
    PaperLink,
    PaperText,
    PaperTextList,
    type PaperComputerService,
} from "@mileniumhq/paperui";

const DESKTOP: PaperComputerService = { id: "desktop", name: "Desktop", icon: "monitor", status: "connected", isThis: true };
const STUDIO: PaperComputerService = { id: "studio", name: "Studio", icon: "dns", status: "off", isThis: false };

export default function PaperComputerAwayDoc() {
    const [away, setAway] = createSignal(true);
    const studio = (): PaperComputerService => ({ ...STUDIO, status: away() ? "off" : "connected" });
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">PaperComputerAway</PaperText>
            <PaperText preset="body" as="p">
                PaperComputerAway is what a panel shows while one of the paired computers can't be asked. It takes the
                computers <PaperLink href="/docs/paperapi/computers/">everywhere</PaperLink> lists.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="usage">Something open</PaperText>
            <PaperText preset="body" as="p">
                Around an open project. While its computer is away the project stays as it was last seen, dimmed, and nothing in it can be pressed.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperFlex direction="column" gap="full" fullWidth>
                    <PaperButton onClick={() => setAway(!away())}>{away() ? "Studio comes back" : "Studio goes away"}</PaperButton>
                    <PaperComputerAway why={computerAway(studio(), "Notes")} leave={{ label: "All notes", onClick: () => setAway(false) }}>
                        <PaperFlex padding="full"><PaperButton>Edit</PaperButton></PaperFlex>
                    </PaperComputerAway>
                </PaperFlex>
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperComputerAway why={computerAway(computer(), "Notes")} leave={{ label: "All notes", onClick: goHome }}>
    <NotePage />
</PaperComputerAway>

// when nothing of it was ever seen
<Show when={why()}>
    {(reason) => <PaperComputerAwayPage why={reason()} leave={{ label: "All notes", onClick: goHome }} />}
</Show>`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="list">A list</PaperText>
            <PaperText preset="body" as="p">
                PaperComputerNotes goes above a list of every computer's things, and says which computers' aren't in it and why.
            </PaperText>
            <PaperCard data-docs-demo padding="double" surface="front">
                <PaperComputerNotes computers={[DESKTOP, STUDIO]} panel="Notes" what="notes" listed={() => false} />
            </PaperCard>
            <PaperCode block language="tsx">
{`<PaperComputerNotes
    computers={computers()}
    panel="Notes"
    what="notes"
    problem={(computer) => computer.state?.problem}
    onRetry={(computer) => reload(computer.id)}
    listed={(computer) => notes.some((note) => note.computer === computer.id)}
/>`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="api">API</PaperText>
            <PaperCode block language="tsx">
{`/** why it can't be asked; null while it can, or is about to be */
function computerAway(computer: PaperComputerService | undefined, panel: string): { title: string; message: string } | null;

interface PaperComputerAwayProps {
    why: { title: string; message: string } | null;
    /** the way back to the list, where the page has no other */
    leave?: { label: string; onClick: () => void };
}

interface PaperComputerNotesProps {
    computers: readonly PaperComputerService[];
    /** the panel's name */
    panel: string;
    /** what the list is of, in the plural */
    what: string;
    /** why a computer that answered couldn't read what it has */
    problem?: (computer) => string | null | undefined;
    onRetry?: (computer) => void;
    /** whether something of it is in the list anyway */
    listed: (computer) => boolean;
}

/** the same notes, for a page that needs to know whether there are any */
function computerNotes(props: PaperComputerNotesProps): { id: string; title: string; message: string; failed: boolean }[];`}
            </PaperCode>

            <PaperText preset="subheader" as="h2" id="behavior">Behavior</PaperText>
            <PaperTextList>
                <li>A computer still connecting says nothing, until it has failed once.</li>
                <li>A computer whose things are listed as last seen has no note. The things say it themselves.</li>
                <li>A computer without the panel, or with it disabled, has no note.</li>
                <li>A problem is an error, with Try again when there is an <PaperCode>onRetry</PaperCode>. A computer that is off isn't one.</li>
            </PaperTextList>
        </PaperFlex>
    );
}
