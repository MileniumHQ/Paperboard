import { PaperTable, formatBytes } from "@mileniumhq/paperui";
import { PANEL_ID } from "../../service/contract";
import { createGenerationForm } from "../../components/GameOptions";
import WorldsPage from "../../components/WorldsPage";
import { useServer } from "../../lib/server";
import { options } from "./index";
import { SAVE_NAME } from "./settings";
import type { FactorioWorld } from "./saves";
import { t } from "../../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

const SAVE_FILTERS = [{ name: t("games.factorio.worlds.filterName"), extensions: ["zip"] }];
const UPLOAD_DIR = ".factorio-upload";

/** Factorio's worlds: its saves, one zip each in the server's saves folder. */
export default function FactorioWorlds() {
    const { calls, files } = useServer();
    // made once here: the page reads its game prop again on each use
    const create = createGenerationForm(options(), (name, generation) => calls.factorioWorld({ name, create: true, generation }), t("games.factorio.worlds.generatedNow"));

    return (
        <WorldsPage
            list={() => calls.factorioWorlds()}
            game={{
                title: (world: FactorioWorld) => world.name,
                summary: (world) => t("games.factorio.worlds.summary", { size: formatBytes(world.bytes), date: new Date(world.modified).toLocaleDateString(currentLanguage()) }),
                details: (world) => (
                    <PaperTable>
                        <tbody>
                            <tr>
                                <th>{t("games.factorio.worlds.file")}</th>
                                <td>{t("games.factorio.worlds.fileAndSize", { file: `${world().name}.zip`, size: formatBytes(world().bytes) })}</td>
                            </tr>
                            <tr>
                                <th>{t("games.factorio.worlds.lastSaved")}</th>
                                <td>{new Date(world().modified).toLocaleString(currentLanguage(), { dateStyle: "medium", timeStyle: "short" })}</td>
                            </tr>
                        </tbody>
                    </PaperTable>
                ),
                download: (world) => files.exportFile(`data/saves/${world.name}.zip`, PANEL_ID, { suggestedName: `${world.name}.zip`, filters: SAVE_FILTERS }),
                switchTo: (world) => calls.factorioWorld({ name: world.name, create: false }),
                remove: (world) => calls.factorioWorldDelete({ name: world.name }),
                deleteNote: (world) => world.active ? t("games.factorio.worlds.deleteNoteActive", { world: world.name }) : t("games.factorio.worlds.deleteNote", { world: world.name }),
                takenNames: (worlds) => worlds.map((w) => w.name),
                namePattern: SAVE_NAME,
                nameHint: t("games.factorio.worlds.nameHint"),
                create,
                // the page brings the zip in and the service checks it is a save
                upload: {
                    choose: async () => {
                        const file = `upload-${crypto.randomUUID()}.zip`;
                        const result = await files.importFile(`${UPLOAD_DIR}/${file}`, PANEL_ID, { filters: SAVE_FILTERS });
                        if (result.status === "canceled") return null;
                        const { suggestedName } = await calls.factorioWorldInspect({ file });
                        return { file, name: suggestedName, note: t("games.factorio.worlds.uploadNote") };
                    },
                    discard: (file) => calls.factorioWorldDiscard({ file }),
                    add: (file, name) => calls.factorioWorldImport({ file, name }),
                    label: t("games.factorio.worlds.worldName"),
                },
            }}
        />
    );
}
