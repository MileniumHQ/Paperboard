import { For } from "solid-js";
import { PaperAvatar, PaperMediaCard, PaperMediaCardGroup } from "@mileniumhq/paperui";
import type { GameDefinition } from "../games";
import { t } from "../lang";
/** Every game as the card its servers get: its banner, with its icon and name. */
export default function GamePicker(props: { games: readonly GameDefinition[]; onPick(id: string): void }) {
    return (
        <PaperMediaCardGroup minCardWidth="card-min">
            <For each={props.games}>
                {(game) => (
                    <PaperMediaCard
                        banner={game.art.banner}
                        bannerAlt={t("gamePicker.bannerAlt", { game: game.name })}
                        icon={<PaperAvatar size="large" shape="square" src={game.art.icon} alt="" fallbackIcon={game.icon} />}
                        title={game.name}
                        description={game.art.tagline}
                        onClick={() => props.onPick(game.id)}
                    />
                )}
            </For>
        </PaperMediaCardGroup>
    );
}
