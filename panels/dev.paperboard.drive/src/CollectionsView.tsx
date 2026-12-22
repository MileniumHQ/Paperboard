// Collections: what the photos make up, a row for each kind, and all of one
// kind once it's opened.
import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, Show, type JSX } from "solid-js";
import { cx, formatBytes, PaperButton, PaperFlex, PaperIcon, PaperList, PaperListItem, PaperMediaCard, PaperMediaCardGroup, PaperProgress, PaperQuote, PaperText } from "@mileniumhq/paperui";
import { currentLanguage } from "@mileniumhq/paperapi/strings";
import { personName, sectionName, type Collection, type CollectionsHere, type SectionId } from "./collections";
import { t } from "./lang";
import { PACKAGES_BYTES } from "./lib/recognizeModels";
import type { FaceHere, PersonHere } from "./people";
import type { PhotoHere, PhotosHere } from "./photos";
import type { RecognitionHere } from "./recognition";
import styles from "./CollectionsView.module.css";

/** a row shows this many; the rest are behind See All */
const ROW = 12;
/** an album is shown by its last photos, once it has this many */
const TILED = 4;

export interface CollectionsViewProps {
    collections: CollectionsHere;
    recognition: RecognitionHere;
    photos: PhotosHere;
    /** the one kind that's open; null shows a row of each */
    section: SectionId | null;
    onSection: (section: SectionId) => void;
    onOpen: (id: string) => void;
    onMenu: (e: MouseEvent, of: Collection) => void;
    onTrash: () => void;
}

export default function CollectionsView(props: CollectionsViewProps) {
    const items = (section: SectionId) => props.collections.sections().find(({ id }) => id === section)!.items;
    const cards = (section: SectionId, most?: number) => <Each items={items(section).slice(0, most)}>{(id, of) => <Card of={of()} photos={props.photos} onOpen={() => props.onOpen(id)} onMenu={props.onMenu} />}</Each>;
    const persons = (most?: number) => <Each items={items("people").slice(0, most)}>{(id, of) => <Person of={of()} photos={props.photos} onOpen={() => props.onOpen(id)} onMenu={props.onMenu} />}</Each>;
    const Heading = (heading: { section: SectionId }) => (
        <div class={styles.heading}>
            <PaperText as="h2" preset="label" truncate>
                {sectionName[heading.section]()}
            </PaperText>
            <Show when={items(heading.section).length > ROW / 2 && heading.section !== "kinds" && heading.section !== "more"}>
                <PaperButton variant="text" size="small" class={styles.all} onClick={() => props.onSection(heading.section)}>
                    {t("collections.seeAll")}
                </PaperButton>
            </Show>
        </div>
    );
    const Row = (row: { section: SectionId }) => (
        <Show when={items(row.section).length > 0}>
            <section class={styles.section}>
                <Heading section={row.section} />
                <div class={styles.row}>{cards(row.section, ROW)}</div>
            </section>
        </Show>
    );
    const Rows = (list: { section: SectionId; children?: JSX.Element }) => (
        <Show when={items(list.section).length > 0 || list.section === "more"}>
            <section class={styles.section}>
                <Heading section={list.section} />
                <PaperList selectable={false} standalone fullWidth aria-label={sectionName[list.section]()}>
                    <Each items={items(list.section)}>
                        {(id, of) => (
                            <PaperListItem value={id} icon={of().icon} actions={<PaperText size={2} color="text-muted">{of().photos.length.toLocaleString(currentLanguage())}</PaperText>} onClick={() => props.onOpen(id)}>
                                {of().name}
                            </PaperListItem>
                        )}
                    </Each>
                    {list.children}
                </PaperList>
            </section>
        </Show>
    );

    return (
        <div class={styles.page}>
            <Show
                when={props.section}
                fallback={
                    <>
                        <Row section="days" />
                        <Show when={!props.recognition.on() || props.recognition.progress() !== null || props.recognition.failed().length > 0 || items("people").length > 0}>
                            <section class={styles.section}>
                                <Heading section="people" />
                                <Show when={props.recognition.on()} fallback={<Offer onTurnOn={props.recognition.turnOn} />}>
                                    <RecognitionFailures recognition={props.recognition} />
                                    <Show when={items("people").length > 0}>
                                        <div class={cx(styles.row, styles.people)}>{persons(ROW)}</div>
                                    </Show>
                                    <Show when={props.recognition.progress()}>
                                        {(progress) => (
                                            <PaperFlex direction="column" gap="half" fullWidth role="status" class={styles.progress}>
                                                <PaperText preset="caption" color="text-muted">
                                                    {progress().text}
                                                </PaperText>
                                                <PaperProgress value={progress().percent} aria-label={progress().text} />
                                            </PaperFlex>
                                        )}
                                    </Show>
                                </Show>
                            </section>
                        </Show>
                        <Show
                            when={items("albums").length > 0}
                            fallback={
                                <section class={styles.section}>
                                    <Heading section="albums" />
                                    <PaperText preset="hint">{t("albums.emptyNote")}</PaperText>
                                </section>
                            }
                        >
                            <Row section="albums" />
                        </Show>
                        <Row section="trips" />
                        <Row section="places" />
                        <div class={styles.lists}>
                            <Rows section="kinds" />
                            <Rows section="more">
                                <PaperListItem value="trash" icon="delete" onClick={() => props.onTrash()}>
                                    {t("sidebar.trash")}
                                </PaperListItem>
                            </Rows>
                        </div>
                    </>
                }
            >
                {(section) => (
                    <Show when={section() === "people"} fallback={<PaperMediaCardGroup minCardWidth="field-wide">{cards(section())}</PaperMediaCardGroup>}>
                        <div class={styles.everyone}>{persons()}</div>
                    </Show>
                )}
            </Show>
        </div>
    );
}

/** One of each collection, which keeps its place on the page as its photos come and go. */
function Each(props: { items: readonly Collection[]; children: (id: string, of: () => Collection) => JSX.Element }) {
    const ids = createMemo(() => props.items.map(({ id }) => id), [], { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) });
    return (
        <For each={ids()}>
            {(id) => {
                // what it was shows until it has left
                const of = createMemo<Collection | undefined>((last) => props.items.find((one) => one.id === id) ?? last);
                return props.children(id, () => of()!);
            }}
        </For>
    );
}

/** The small pictures of some photos, or of faces in them, as they're drawn. */
function createPictures(photos: PhotosHere, of: () => readonly { photo: PhotoHere; face?: number }[]) {
    const [pictures, setPictures] = createSignal<string[]>([]);
    const wanted = createMemo(of, [], { equals: (a, b) => a.length === b.length && a.every(({ photo, face }, i) => photo === b[i]!.photo && face === b[i]!.face) });
    createEffect(
        on(wanted, (each) => {
            const gone = new AbortController();
            onCleanup(() => gone.abort());
            void Promise.allSettled(each.map(({ photo, face }) => photos.tiles.get(photo, gone.signal, face))).then((drawn) => {
                if (!gone.signal.aborted) setPictures(drawn.flatMap((one) => (one.status === "fulfilled" ? [one.value] : [])));
            });
        }),
    );
    return pictures;
}

function Card(props: { of: Collection; photos: PhotosHere; onOpen: () => void; onMenu: CollectionsViewProps["onMenu"] }) {
    const pictures = createPictures(props.photos, () => {
        const { photos, album } = props.of;
        return photos.slice(0, album && photos.length >= TILED ? TILED : 1).map((photo) => ({ photo }));
    });
    return (
        <PaperMediaCard
            interactive
            banner={pictures()}
            bannerAlt=""
            title={<PaperText size={3} weight={700}>{props.of.name}</PaperText>}
            subtitle={[props.of.note, t("photos.count", { count: props.of.photos.length })].filter(Boolean).join(" · ")}
            onClick={() => props.onOpen()}
            onContextMenu={(e: MouseEvent) => props.onMenu(e, props.of)}
        />
    );
}

/** The photo a face is in, and which one it is; none once the photo has left. */
const faceOf = (person: PersonHere, { photo: key, face }: FaceHere) => person.photos.flatMap((photo) => (photo.key === key ? [{ photo, face }] : [])).slice(0, 1);

export function FacePicture(props: { person: PersonHere; photos: PhotosHere; /** in a list */ small?: boolean }) {
    const pictures = createPictures(props.photos, () => faceOf(props.person, props.person.cover));
    return (
        <span class={cx(styles.face, props.small && styles.smallFace)}>
            <Show when={pictures()[0]} fallback={<PaperIcon>{props.person.kind === "person" ? "person" : "pets"}</PaperIcon>}>
                {(url) => <img src={url()} alt="" draggable={false} />}
            </Show>
        </span>
    );
}

function Person(props: { of: Collection; photos: PhotosHere; onOpen: () => void; onMenu: CollectionsViewProps["onMenu"] }) {
    const count = () => t("photos.count", { count: props.of.photos.length });
    return (
        <button type="button" class={styles.person} aria-label={`${personName(props.of.person!)}, ${count()}`} onClick={() => props.onOpen()} onContextMenu={(e) => props.onMenu(e, props.of)}>
            <FacePicture person={props.of.person!} photos={props.photos} />
            <Show when={props.of.name}>
                <PaperText size={2} weight={600} truncate class={styles.personName}>
                    {props.of.name}
                </PaperText>
            </Show>
        </button>
    );
}

/** What recognizing does, before it's on. */
export function Offer(props: { onTurnOn: () => void }) {
    return (
        <PaperQuote icon="familiar_face_and_zone" title={t("recognize.offer")}>
            <PaperFlex direction="column" align="start" gap="threefourths">
                <PaperText preset="body">{t("recognize.offerNote", { size: formatBytes(PACKAGES_BYTES) })}</PaperText>
                <PaperButton variant="primary" size="small" onClick={() => props.onTurnOn()}>
                    {t("recognize.turnOn")}
                </PaperButton>
            </PaperFlex>
        </PaperQuote>
    );
}

export function RecognitionFailures(props: { recognition: RecognitionHere; more?: readonly string[] }) {
    const why = () => [...props.recognition.failed().map((one) => one.why), ...(props.more ?? [])];
    return (
        <Show when={why().length > 0}>
            <PaperQuote variant="warning" icon="cloud_off" title={t("recognize.failed")}>
                <PaperFlex direction="column" align="start" gap="half">
                    <Index each={why()}>{(one) => <PaperText preset="body">{one()}</PaperText>}</Index>
                    <Show when={props.recognition.failed().length > 0}>
                        <PaperButton size="small" onClick={() => props.recognition.retry()}>
                            {t("common.tryAgain")}
                        </PaperButton>
                    </Show>
                </PaperFlex>
            </PaperQuote>
        </Show>
    );
}
