// Which album chosen photos go in: one there is, or a new one.
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { PaperButton, PaperFlex, PaperInput, PaperList, PaperListItem, PaperModal } from "@mileniumhq/paperui";
import { t } from "./lang";
import type { Album, PhotoHere, PhotosHere } from "./photos";

export interface AddToAlbumProps {
    /** the photos to add; null while nothing is asked */
    adding: readonly PhotoHere[] | null;
    photos: PhotosHere;
    onClose: () => void;
    onAdded: () => void;
}

export default function AddToAlbum(props: AddToAlbumProps) {
    const [name, setName] = createSignal("");
    createEffect(on(() => props.adding !== null, (open) => open && setName("")));
    // what it says stays while its window leaves
    const count = createMemo<number>((last) => props.adding?.length ?? last, 0);

    const add = (to: Album | string) => {
        const photos = props.adding;
        if (!photos) return;
        void (typeof to === "string" ? props.photos.create(to, photos) : props.photos.addTo(to, photos));
        props.onClose();
        props.onAdded();
    };
    const create = () => name().trim() !== "" && add(name().trim());

    return (
        <PaperModal open={props.adding !== null} onClose={props.onClose} title={t("albums.addTitle", { count: count() })} size="small">
            <PaperFlex direction="column" gap="full" fullWidth>
                <PaperFlex direction="row" gap="half" align="center" fullWidth>
                    <PaperInput fullWidth autofocus icon="add" aria-label={t("albums.new")} placeholder={t("albums.new")} value={name()} onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && create()} />
                    <PaperButton variant="primary" disabled={name().trim() === ""} onClick={create}>
                        {t("albums.create")}
                    </PaperButton>
                </PaperFlex>
                <Show when={props.photos.albums().length > 0}>
                    <PaperList selectable={false} standalone fullWidth aria-label={t("albums.label")}>
                        <For each={props.photos.albums()}>
                            {(album) => (
                                <PaperListItem value={album.id} icon="photo_album" description={t("photos.count", { count: album.photos.length })} onClick={() => add(album)}>
                                    {album.name}
                                </PaperListItem>
                            )}
                        </For>
                    </PaperList>
                </Show>
            </PaperFlex>
        </PaperModal>
    );
}
