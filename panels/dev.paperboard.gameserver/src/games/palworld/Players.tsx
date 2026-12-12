import { createMemo, Show } from "solid-js";
import GameRoster, { CopyRow, createRosterState, type RosterPlayer } from "../../components/GameRoster";
import { byName, withUniqueNames } from "../rosterNames";
import PlayerAvatar from "../../components/PlayerAvatar";
import PlayerPicturesFailure from "../../components/PlayerPicturesFailure";
import { createSteamPictures } from "../../lib/steamAvatars";
import type { PalworldSeen } from "./roster";
import type { PalworldPlayer } from "./rest";
import { useServer } from "../../lib/server";
import { t } from "../../lang";

interface Player extends RosterPlayer {
    userId: string;
    level?: number;
    ping?: number;
}

export default function PalworldPlayers() {
    const { calls } = useServer();
    const state = createRosterState(() => calls.palworldPlayers());
    // a Steam player's user id is "steam_" and their Steam id; other platforms' players have no picture to ask for
    const pictures = createSteamPictures();
    const seen = () => state.roster()?.seen ?? [];
    const bans = () => state.roster()?.bans ?? [];
    const online = () => state.roster()?.online ?? [];

    // Palworld names need not be unique, so a clash gets the user id
    const players = createMemo(() => {
        const byId = new Map<string, Player>();
        const banned = new Set(bans());
        for (const p of seen()) byId.set(p.userId, { name: p.name, userId: p.userId, level: p.level, lastSeen: p.lastSeen, online: false, banned: banned.has(p.userId) });
        for (const p of online()) byId.set(p.userId, { name: p.name, userId: p.userId, level: p.level, ping: p.ping, lastSeen: byId.get(p.userId)?.lastSeen, online: true, banned: banned.has(p.userId) });
        for (const id of bans()) if (!byId.has(id)) byId.set(id, { name: id, userId: id, online: false, banned: true });
        return withUniqueNames([...byId.values()], (p) => p.userId).sort(byName);
    });

    return (
        <GameRoster
            state={state}
            players={players()}
            playerId={(player) => player.userId}
            searchTerms={(player) => [player.userId]}
            avatar={(player, size) => <PlayerAvatar name={player.name} size={size} picture={pictures.of(player.userId, size)} />}
            notice={<PlayerPicturesFailure pictures={pictures} />}
            playing={(player) => t("games.palworld.players.playing", { level: player.level ?? 0 })}
            pickHint={t("games.palworld.players.pickHint")}
            moderation={{
                kick: (player) => calls.palworldKick({ userId: player.userId }),
                ban: (player) => calls.palworldBan({ userId: player.userId }),
                unban: (player) => calls.palworldUnban({ userId: player.userId }),
                banNote: t("games.palworld.players.banNote"),
                needsServer: t("games.palworld.players.needsServer"),
            }}
            details={(player) => (
                <>
                    <Show when={player().level !== undefined}>
                        <tr><th>{t("games.palworld.players.level")}</th><td>{player().level}</td></tr>
                    </Show>
                    <Show when={player().online && player().ping !== undefined}>
                        <tr><th>{t("games.palworld.players.ping")}</th><td>{Math.round(player().ping!)} ms</td></tr>
                    </Show>
                    <CopyRow label={t("games.palworld.players.userId")} value={player().userId} />
                </>
            )}
        />
    );
}
