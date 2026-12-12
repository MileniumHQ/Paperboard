import { createMemo, Show } from "solid-js";
import GameRoster, { CopyRow, createRosterState, type RosterPlayer } from "../../components/GameRoster";
import { byName, withUniqueNames } from "../rosterNames";
import PlayerAvatar from "../../components/PlayerAvatar";
import PlayerPicturesFailure from "../../components/PlayerPicturesFailure";
import { createSteamPictures } from "../../lib/steamAvatars";
import { durationLabel } from "../../core/format";
import type { RustBan, RustSeen } from "./roster";
import type { RustPlayer } from "./webrcon";
import { useServer } from "../../lib/server";
import { t } from "../../lang";

interface Player extends RosterPlayer {
    steamId: string;
    ping?: number;
    /** seconds since they connected */
    connected?: number;
    /** why they were banned, as the ban says */
    reason?: string;
}

export default function RustPlayers() {
    const { calls } = useServer();
    const state = createRosterState(() => calls.rustPlayers());
    const pictures = createSteamPictures();
    const seen = () => state.roster()?.seen ?? [];
    const bans = () => state.roster()?.bans ?? [];
    const online = () => state.roster()?.online ?? [];

    // Rust names need not be unique, so a clash gets the Steam id
    const players = createMemo(() => {
        const byId = new Map<string, Player>();
        const banned = new Map(bans().map((ban) => [ban.steamId, ban]));
        for (const p of seen()) byId.set(p.steamId, { name: p.name, steamId: p.steamId, lastSeen: p.lastSeen, online: false, banned: banned.has(p.steamId), reason: banned.get(p.steamId)?.reason });
        for (const p of online()) byId.set(p.steamId, { name: p.name, steamId: p.steamId, ping: p.ping, connected: p.connected, lastSeen: byId.get(p.steamId)?.lastSeen, online: true, banned: banned.has(p.steamId), reason: banned.get(p.steamId)?.reason });
        for (const ban of bans()) if (!byId.has(ban.steamId)) byId.set(ban.steamId, { name: ban.name || ban.steamId, steamId: ban.steamId, online: false, banned: true, reason: ban.reason });
        return withUniqueNames([...byId.values()], (p) => p.steamId).sort(byName);
    });

    return (
        <GameRoster
            state={state}
            players={players()}
            playerId={(player) => player.steamId}
            searchTerms={(player) => [player.steamId]}
            avatar={(player, size) => <PlayerAvatar name={player.name} size={size} picture={pictures.of(player.steamId, size)} />}
            notice={<PlayerPicturesFailure pictures={pictures} />}
            playing={(player) => (player.connected !== undefined ? t("games.rust.players.playingFor", { duration: durationLabel(player.connected) }) : t("games.rust.players.playing"))}
            pickHint={t("games.rust.players.pickHint")}
            moderation={{
                kick: (player) => calls.rustKick({ steamId: player.steamId }),
                ban: (player) => calls.rustBan({ steamId: player.steamId }),
                unban: (player) => calls.rustUnban({ steamId: player.steamId }),
                banNote: t("games.rust.players.banNote"),
                needsServer: t("games.rust.players.needsServer"),
            }}
            details={(player) => (
                <>
                    <Show when={player().online && player().ping !== undefined}>
                        <tr><th>{t("games.rust.players.ping")}</th><td>{Math.round(player().ping!)} ms</td></tr>
                    </Show>
                    <Show when={player().banned && player().reason}>
                        <tr><th>{t("games.rust.players.banReason")}</th><td>{player().reason}</td></tr>
                    </Show>
                    <CopyRow label={t("games.rust.players.steamId")} value={player().steamId} />
                </>
            )}
        />
    );
}
