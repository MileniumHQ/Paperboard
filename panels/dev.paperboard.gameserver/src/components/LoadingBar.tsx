import { PaperFlex, PaperProgress, getVarCss } from "@mileniumhq/paperui";

/** A wait for cards to arrive, such as search results: a bar, named only to assistive technology. */
export function LoadingBar(props: { label: string }) {
    return (
        <PaperFlex padding="full" center role="status">
            <PaperProgress aria-label={props.label} style={{ width: getVarCss("size-field-wide") }} />
        </PaperFlex>
    );
}
