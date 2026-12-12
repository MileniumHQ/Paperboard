import { Show } from "solid-js";
import { PaperCopyButton, PaperFlex, PaperQuote, PaperTable, formatBytes } from "@mileniumhq/paperui";
import { PANEL_ID } from "../../service/contract";
import { createGenerationForm } from "../../components/GameOptions";
import WorldsPage from "../../components/WorldsPage";
import { options } from "./index";
import { gameModeLabel, worldSizeLabel, type TerrariaWorldHeader } from "./worldFile";
import type { TerrariaWorld } from "./worldStore";
import { useServer } from "../../lib/server";
import { t } from "../../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

const WLD_FILTERS = [{ name: t("games.terraria.worlds.filterName"), extensions: ["wld"] }];
const UPLOAD_DIR = ".terraria-upload";
const NAME_PATTERN = /^[\p{L}\p{N} _-]{1,80}$/u;

/** 1.4.5 stores special-seed flags before the number: "pumpkinseason|345702611" */
function seedParts(seed: string): { number: string; flags: string[] } {
    const parts = seed.split("|");
    return { number: parts.at(-1) ?? "", flags: parts.slice(0, -1).filter(Boolean) };
}

function summary(header: TerrariaWorldHeader | null, generated = true): string {
    if (!generated) return t("games.terraria.worlds.notGenerated");
    return header ? `${worldSizeLabel(header.width)} · ${gameModeLabel(header.gameMode)}` : t("games.terraria.worlds.cantBeRead");
}

/** Terraria's worlds: each one .wld file in the server's worlds folder. */
export default function TerrariaWorlds() {
    const { calls, files } = useServer();
    // made once here: the page reads its game prop again on each use
    const create = createGenerationForm(options(), (name, generation) => calls.terrariaWorld({ name, create: true, generation }), t("games.terraria.worlds.generatedNextStart"));

    return (
        <WorldsPage
            list={() => calls.terrariaWorlds()}
            game={{
                title: (world) => world.header?.name ?? world.name,
                summary: (world) => summary(world.header, world.generated),
                details: (world) => (
                    <>
                        <Show when={world().error}>
                            <PaperQuote variant="warning" icon="warning" title={t("games.terraria.worlds.cantBeReadTitle")}>
                                {world().error}
                            </PaperQuote>
                        </Show>
                        <PaperTable>
                            <tbody>
                                <Show when={world().header}>
                                    {(header) => (
                                        <>
                                            <tr>
                                                <th>{t("games.terraria.worlds.size")}</th>
                                                <td>{t("games.terraria.worlds.sizeTiles", { size: worldSizeLabel(header().width), width: String(header().width), height: String(header().height) })}</td>
                                            </tr>
                                            <tr>
                                                <th>{t("games.terraria.worlds.difficulty")}</th>
                                                <td>{gameModeLabel(header().gameMode)}</td>
                                            </tr>
                                            <tr>
                                                <th>{t("games.terraria.worlds.seed")}</th>
                                                <td>
                                                    <PaperFlex direction="row" gap="half" align="center">
                                                        {seedParts(header().seed).number}
                                                        <PaperCopyButton text={seedParts(header().seed).number} />
                                                    </PaperFlex>
                                                </td>
                                            </tr>
                                            <Show when={seedParts(header().seed).flags.length > 0}>
                                                <tr>
                                                    <th>{t("games.terraria.worlds.specialSeeds")}</th>
                                                    <td>{seedParts(header().seed).flags.join(", ")}</td>
                                                </tr>
                                            </Show>
                                        </>
                                    )}
                                </Show>
                                <Show
                                    when={world().generated}
                                    fallback={
                                        <tr>
                                            <th>{t("games.terraria.worlds.world")}</th>
                                            <td>{t("games.terraria.worlds.generatedNextStartCell")}</td>
                                        </tr>
                                    }
                                >
                                    <tr>
                                        <th>{t("games.terraria.worlds.file")}</th>
                                        <td>{t("games.terraria.worlds.fileAndSize", { file: `${world().name}.wld`, size: formatBytes(world().bytes) })}</td>
                                    </tr>
                                    <tr>
                                        <th>{t("games.terraria.worlds.lastSaved")}</th>
                                        <td>{new Date(world().modified).toLocaleString(currentLanguage(), { dateStyle: "medium", timeStyle: "short" })}</td>
                                    </tr>
                                </Show>
                            </tbody>
                        </PaperTable>
                    </>
                ),
                canDelete: (world) => world.generated,
                canSwitch: (world) => world.header !== null,
                download: (world) => files.exportFile(`worlds/${world.name}.wld`, PANEL_ID, { suggestedName: `${world.name}.wld`, filters: WLD_FILTERS }),
                switchTo: (world) => calls.terrariaWorld({ name: world.name, create: false }),
                remove: (world) => calls.terrariaWorldDelete({ name: world.name }),
                deleteNote: (world) => world.active ? t("games.terraria.worlds.deleteNoteActive", { world: world.name }) : t("games.terraria.worlds.deleteNote", { world: world.name }),
                takenNames: (worlds) => worlds.map((w) => w.name),
                namePattern: NAME_PATTERN,
                nameHint: t("games.terraria.worlds.nameHint"),
                create,
                // the page brings the .wld in and the service checks it is a world
                upload: {
                    choose: async () => {
                        const file = `upload-${crypto.randomUUID()}.wld`;
                        const result = await files.importFile(`${UPLOAD_DIR}/${file}`, PANEL_ID, { filters: WLD_FILTERS });
                        if (result.status === "canceled") return null;
                        const { header, suggestedName } = await calls.terrariaWorldInspect({ file });
                        return { file, name: suggestedName, note: t("games.terraria.worlds.uploadNote", { name: header.name, summary: summary(header) }) };
                    },
                    discard: (file) => calls.terrariaWorldDiscard({ file }),
                    add: (file, name) => calls.terrariaWorldImport({ file, name }),
                    label: t("games.terraria.worlds.fileName"),
                },
            }}
        />
    );
}
