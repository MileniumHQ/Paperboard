// The panel is a menu and the page it picked. PaperPanel lays them out side
// by side, and on a phone turns the menu into the first screen.
import { createSignal } from "solid-js";
import {
    PaperPanel,
    PaperList,
    PaperListItem,
    PaperInterfaceGroup,
    PaperInterfaceItem,
} from "@mileniumhq/paperui";
import "@mileniumhq/paperui/style.css";
import "@mileniumhq/paperui/panel.css";
import CounterPage from "./pages/CounterPage";
import NotesPage from "./pages/NotesPage";
import { t } from "./lang";
// @if service
import ServicePage from "./pages/ServicePage";
// @endif

export default function App() {
    const [activeTab, setActiveTab] = createSignal("counter");

    return (
        <PaperPanel>
            <PaperList
                variant="menu"
                name="starter-menu"
                value={activeTab()}
                onValueChange={(val) => setActiveTab(String(val))}
            >
                <PaperListItem value="counter" icon="add">
                    {t("counter.title")}
                </PaperListItem>
                <PaperListItem value="notes" icon="edit">
                    {t("notes.title")}
                </PaperListItem>
                {/* @if service */}
                <PaperListItem value="service" icon="sync_alt">
                    {t("service.title")}
                </PaperListItem>
                {/* @endif */}
            </PaperList>

            <PaperInterfaceGroup value={activeTab()}>
                <PaperInterfaceItem value="counter">
                    <CounterPage />
                </PaperInterfaceItem>
                <PaperInterfaceItem value="notes">
                    <NotesPage />
                </PaperInterfaceItem>
                {/* @if service */}
                <PaperInterfaceItem value="service">
                    <ServicePage />
                </PaperInterfaceItem>
                {/* @endif */}
            </PaperInterfaceGroup>
        </PaperPanel>
    );
}
