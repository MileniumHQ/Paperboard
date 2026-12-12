import { createMemo, Show } from "solid-js";
import GameRoster, { CopyRow, createRosterState, type RosterPlayer } from "../../components/GameRoster";
import { byName } from "../rosterNames";
import PlayerAvatar from "../../components/PlayerAvatar";
import { useServer } from "../../lib/server";
import type { BanEntry, SeenPlayer } from "./roster";
import { t } from "../../lang";

interface Player extends RosterPlayer {
    address?: string;
}

const key = (name: string) => name.toLowerCase();

export default function TerrariaPlayers() {
    const { calls, onlinePlayerNames } = useServer();
    const state = createRosterState(() => calls.terrariaPlayers());
    const seen = () => state.roster()?.seen ?? [];
    const bans = () => state.roster()?.bans ?? [];

    // everyone who has joined, who is online now, or who is banned by name
    const players = createMemo(() => {
        const online = new Set([...onlinePlayerNames()].map(key));
        const banned = new Set(bans().map((ban) => key(ban.name)).filter(Boolean));
        const byKey = new Map<string, Player>();
        for (const p of seen()) byKey.set(key(p.name), { name: p.name, lastSeen: p.lastSeen, address: p.address, online: online.has(key(p.name)), banned: banned.has(key(p.name)) });
        for (const name of onlinePlayerNames()) if (!byKey.has(key(name))) byKey.set(key(name), { name, online: true, banned: banned.has(key(name)) });
        for (const ban of bans()) if (ban.name && !byKey.has(key(ban.name))) byKey.set(key(ban.name), { name: ban.name, address: ban.address, online: online.has(key(ban.name)), banned: true });
        return [...byKey.values()].sort(byName);
    });

    return (
        <GameRoster
            state={state}
            players={players()}
            avatar={(player, size) => <PlayerAvatar name={player.name} size={size} />}
            playing={() => t("games.terraria.players.playing")}
            pickHint={t("games.terraria.players.pickHint")}
            moderation={{
                kick: (player) => calls.terrariaKick({ name: player.name }),
                ban: (player) => calls.terrariaBan({ name: player.name }),
                unban: (player) => calls.terrariaUnban({ name: player.name }),
                banNote: t("games.terraria.players.banNote"),
            }}
            details={(player) => (
                <Show when={player().address} fallback={<tr><th>{t("games.terraria.players.address")}</th><td>{t("games.terraria.players.notSeen")}</td></tr>}>
                    {(address) => <CopyRow label={t("games.terraria.players.address")} value={address()} />}
                </Show>
            )}
        />
    );
}
