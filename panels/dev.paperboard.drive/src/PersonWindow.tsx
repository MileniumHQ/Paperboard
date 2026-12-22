// Who someone is: a new name, or someone who has one already, which makes
// the two the same.
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { PaperButton, PaperFlex, PaperInput, PaperList, PaperListItem, PaperModal } from "@mileniumhq/paperui";
import { FacePicture } from "./CollectionsView";
import { t } from "./lang";
import { fold } from "./lib/photoDates";
import type { PeopleHere, PersonHere } from "./people";
import type { PhotosHere } from "./photos";

export interface PersonWindowProps {
    /** who is asked about; null while nobody is */
    who: PersonHere | null;
    people: PeopleHere;
    photos: PhotosHere;
    onClose: () => void;
}

export default function PersonWindow(props: PersonWindowProps) {
    const [name, setName] = createSignal("");
    createEffect(on(() => props.who?.id, () => setName(props.who?.name ?? "")));
    // who it's about stays while its window leaves
    const who = createMemo<PersonHere | null>((last) => props.who ?? last, null);
    const typed = () => name().trim();
    const others = createMemo(() => {
        const of = who();
        if (!of) return [];
        const said = typed() === of.name ? "" : fold(typed());
        return props.people.shown().filter((one) => one.name !== "" && one.id !== of.id && one.kind === of.kind && fold(one.name).includes(said));
    });
    const merge = (into: PersonHere) => {
        if (props.who) props.people.merge(props.who, into);
        props.onClose();
    };
    const save = () => {
        const of = props.who;
        if (!of || typed() === "") return;
        // a name someone has already is theirs
        const same = others().find((one) => fold(one.name) === fold(typed()));
        if (same) return merge(same);
        if (typed() !== of.name) props.people.name(of, typed());
        props.onClose();
    };

    return (
        <PaperModal
            open={props.who !== null}
            onClose={props.onClose}
            title={who()?.name ? t("people.renameTitle") : who()?.kind === "person" ? t("people.nameTitle") : t("people.namePetTitle")}
            size="small"
        >
            <PaperFlex direction="column" gap="full" fullWidth>
                <PaperFlex direction="row" gap="half" align="center" fullWidth>
                    <PaperInput fullWidth autofocus aria-label={t("people.name")} placeholder={t("people.name")} value={name()} onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
                    <PaperButton variant="primary" disabled={typed() === ""} onClick={save}>
                        {t("people.save")}
                    </PaperButton>
                </PaperFlex>
                <Show when={others().length > 0}>
                    <PaperList selectable={false} standalone fullWidth aria-label={t("people.sameAs")}>
                        <For each={others()}>
                            {(one) => (
                                <PaperListItem value={one.id} icon={<FacePicture small person={one} photos={props.photos} />} description={t("photos.count", { count: one.photos.length })} onClick={() => merge(one)}>
                                    {one.name}
                                </PaperListItem>
                            )}
                        </For>
                    </PaperList>
                </Show>
            </PaperFlex>
        </PaperModal>
    );
}
