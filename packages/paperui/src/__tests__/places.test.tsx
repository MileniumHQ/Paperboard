import { createSignal, Show } from "solid-js";
import { render } from "@solidjs/testing-library";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createPlace, GO_TO_PLACE_EVENT, PAGE_CRUMBS_EVENT, PaperModal, PaperPlaceScope, PaperSlidePage, type PageCrumbsDetail } from "../index";

// only a framed document reports its places
const parent = vi.spyOn(window, "parent", "get");
let reported: PageCrumbsDetail["places"] = [];
const listen = (event: Event) => (reported = (event as CustomEvent<PageCrumbsDetail>).detail.places);
beforeAll(() => {
    parent.mockReturnValue({} as Window);
    window.addEventListener(PAGE_CRUMBS_EVENT, listen);
});
afterAll(() => {
    window.removeEventListener(PAGE_CRUMBS_EVENT, listen);
    parent.mockRestore();
});

const trail = async () => {
    await Promise.resolve();
    return reported.map((place) => (place.back ? `${place.title} <` : place.title));
};
const systemBack = () => window.dispatchEvent(new Event("paperboard:back", { cancelable: true }));
const goTo = (index: number) => window.dispatchEvent(new CustomEvent(GO_TO_PLACE_EVENT, { detail: { index } }));

function Place(props: { title: string; open?: boolean; onBack?: () => void; canBack?: boolean }) {
    createPlace({
        open: () => props.open ?? true,
        title: () => props.title,
        ...(props.onBack ? { onBack: () => props.onBack!(), canBack: () => props.canBack ?? true } : {}),
    });
    return null;
}

test("the trail is the open places, outermost first whichever opened last, and follows their titles", async () => {
    const [server, setServer] = createSignal(false);
    const [tab, setTab] = createSignal("Overview");
    const { unmount } = render(() => (
        <>
            <Place title="My Server" open={server()} onBack={() => setServer(false)} />
            <Place title={tab()} />
            <Place title="  " />
        </>
    ));
    expect(await trail()).toEqual(["Overview"]);
    setServer(true);
    expect(await trail()).toEqual(["My Server <", "Overview"]);
    setTab("Players");
    expect(await trail()).toEqual(["My Server <", "Players"]);
    unmount();
    expect(await trail()).toEqual([]);
});

test("Back leaves the innermost place that can be left, then says there is none", async () => {
    const [a, setA] = createSignal(true);
    const [b, setB] = createSignal(true);
    render(() => (
        <>
            <Place title="A" open={a()} onBack={() => setA(false)} />
            <Place title="B" open={b()} onBack={() => setB(false)} />
            <Place title="A tab" />
        </>
    ));
    expect(systemBack()).toBe(false);
    expect([a(), b()]).toEqual([true, false]);
    expect(systemBack()).toBe(false);
    expect(a()).toBe(false);
    expect(systemBack()).toBe(true);
});

test("a crumb goes back to its place by leaving the one after it, past a tab", async () => {
    const left: string[] = [];
    render(() => (
        <>
            <Place title="Server" onBack={() => left.push("Server")} />
            <Place title="Files" />
            <Place title="a.txt" onBack={() => left.push("a.txt")} />
        </>
    ));
    goTo(1);
    goTo(0);
    goTo(-1);
    goTo(2);
    expect(left).toEqual(["a.txt", "a.txt", "Server"]);
});

test("a dialog is not a place: what is in it stays out of the trail, and it closes before a crumb goes anywhere", async () => {
    const [open, setOpen] = createSignal(true);
    const left: string[] = [];
    render(() => (
        <>
            <Place title="Server" onBack={() => left.push("Server")} />
            <PaperModal open={open()} title="Delete it?" onClose={() => setOpen(false)}>
                <Place title="Inside" />
            </PaperModal>
        </>
    ));
    expect(await trail()).toEqual(["Server <"]);
    goTo(-1);
    expect([open(), left]).toEqual([false, []]);
    goTo(-1);
    expect(left).toEqual(["Server"]);
});

test("a place in a dialog is left by Back before the dialog closes", () => {
    const [inner, setInner] = createSignal(true);
    const [open, setOpen] = createSignal(true);
    render(() => (
        <PaperModal open={open()} title="Library" onClose={() => setOpen(false)}>
            <Place title="Step" open={inner()} onBack={() => setInner(false)} />
        </PaperModal>
    ));
    systemBack();
    expect([inner(), open()]).toEqual([false, true]);
    systemBack();
    expect(open()).toBe(false);
});

test("a place that can be left only now keeps its order under a dialog", () => {
    const [can, setCan] = createSignal(false);
    const [open, setOpen] = createSignal(true);
    const left: string[] = [];
    render(() => (
        <>
            <Place title="Tab" onBack={() => left.push("Tab")} canBack={can()} />
            <PaperModal open={open()} title="Dialog" onClose={() => setOpen(false)}>Text</PaperModal>
        </>
    ));
    setCan(true);
    systemBack();
    expect([open(), left]).toEqual([false, []]);
});

test("a place that opens under a dialog stays under it, and Back says it has something to close", async () => {
    let back: boolean | undefined;
    const hear = (event: Event) => (back = (event as CustomEvent<PageCrumbsDetail>).detail.back);
    window.addEventListener(PAGE_CRUMBS_EVENT, hear);
    const [page, setPage] = createSignal(false);
    const [open, setOpen] = createSignal(true);
    render(() => (
        <>
            <Place title="Page" open={page()} onBack={() => setPage(false)} />
            <PaperModal open={open()} title="Menu" onClose={() => setOpen(false)}>Text</PaperModal>
        </>
    ));
    await Promise.resolve();
    expect(back).toBe(true);
    setPage(true);
    systemBack();
    expect([open(), page()]).toEqual([false, true]);
    systemBack();
    await Promise.resolve();
    expect([page(), back]).toEqual([false, false]);
    window.removeEventListener(PAGE_CRUMBS_EVENT, hear);
});

test("a crumb asks the places inside before it leaves the one around them", async () => {
    let leave = false;
    const left: string[] = [];
    function File() {
        createPlace({ open: () => true, title: () => "a.txt", onBack: () => left.push("a.txt"), onBeforeLeave: () => Promise.resolve(leave) });
        return null;
    }
    render(() => (
        <>
            <Place title="Server" onBack={() => left.push("Server")} />
            <Place title="Files" onBack={() => left.push("Files")} />
            <File />
        </>
    ));
    goTo(0);
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
    expect(left).toEqual([]);
    leave = true;
    goTo(0);
    await vi.waitFor(() => expect(left).toEqual(["Files"]));
});

test("a page that is sliding away is no longer a place, nor is anything in it", async () => {
    const [open, setOpen] = createSignal(true);
    render(() => (
        <PaperPlaceScope open={open()}>
            <Show when><Place title="Inside" onBack={() => undefined} /></Show>
        </PaperPlaceScope>
    ));
    expect(await trail()).toEqual(["Inside <"]);
    setOpen(false);
    expect(await trail()).toEqual([]);
    expect(systemBack()).toBe(true);
});

test("a slide page's own Back leaves what is open inside it before the page", async () => {
    const [folder, setFolder] = createSignal(true);
    const left: string[] = [];
    const { getByLabelText } = render(() => (
        <PaperSlidePage enabled open title="Drive" onBack={() => left.push("Drive")}>
            <Place title="Photos" open={folder()} onBack={() => setFolder(false)} />
        </PaperSlidePage>
    ));
    getByLabelText("Back").click();
    expect([folder(), left]).toEqual([false, []]);
    getByLabelText("Back").click();
    expect(left).toEqual(["Drive"]);
});
