import { createMemo, Show } from "solid-js";
import {
    PaperBadge,
    PaperGrid,
    PaperSeparator,
    PaperSettingItem,
    PaperSettingList,
    PaperStatTile,
    PaperText,
    PaperToggle,
} from "@mileniumhq/paperui";
import GameRoster, { CopyRow, createRosterState, type RosterPlayer } from "../../components/GameRoster";
import { byName, withUniqueNames } from "../rosterNames";
import PlayerAvatar from "../../components/PlayerAvatar";
import PlayerPicturesFailure from "../../components/PlayerPicturesFailure";
import { createSteamPictures } from "../../lib/steamAvatars";
import { type SourceGameSpec } from "./index";
import { noStats, type SourceBan, type SourceSeen, type SourceStats } from "./roster";
import type { SourceOnline } from "./people";
import { useServer } from "../../lib/server";
import { t } from "../../lang";
import { currentLanguage } from "@mileniumhq/paperapi/strings";

interface Player extends RosterPlayer {
    /** what tells two players apart, even when they share a name */
    key: string;
    steamId: string;
    bot: boolean;
    userId?: number;
    /** "Red", "Blue", "Spectator"; empty before they pick one */
    team?: string;
    /** "Medic", once they have picked a class */
    role?: string;
    /** a person's totals across visits; a bot's since it joined */
    stats: SourceStats;
    since?: number;
}

export default function SourcePlayers(props: { spec: SourceGameSpec }) {
    const { calls } = useServer();
    const state = createRosterState(() => calls.sourcePlayers());
    const pictures = createSteamPictures();
    const seen = () => state.roster()?.seen ?? [];
    const bans = () => state.roster()?.bans ?? [];
    const online = () => state.roster()?.online ?? [];
    /** Steam ids SourceMod makes admins; null while SourceMod is off */
    const admins = () => state.roster()?.admins ?? null;
    // the Admin tag on a row; the Permissions switch reads the same list
    const isAdmin = (player: Player) => !player.bot && !!admins()?.includes(player.steamId);

    // a clash between names gets the Steam id
    const players = createMemo(() => {
        const byKey = new Map<string, Player>();
        const banned = new Set(bans().map((b) => b.steamId));
        for (const p of seen()) byKey.set(p.steamId, { name: p.name, key: p.steamId, steamId: p.steamId, bot: false, stats: { ...noStats(), ...p }, lastSeen: p.lastSeen, online: false, banned: banned.has(p.steamId) });
        for (const p of online()) {
            const bot = p.steamId === "BOT";
            const key = bot ? `bot-${p.userId}` : p.steamId;
            const stats = bot ? p.stats : byKey.get(key)?.stats ?? noStats();
            byKey.set(key, { name: p.name, key, steamId: p.steamId, bot, userId: p.userId, team: p.team && p.team !== "Unassigned" ? p.team : undefined, role: roleName(props.spec, p.role), stats, since: p.since, lastSeen: byKey.get(key)?.lastSeen, online: true, banned: banned.has(p.steamId) });
        }
        for (const b of bans()) if (!byKey.has(b.steamId)) byKey.set(b.steamId, { name: b.name, key: b.steamId, steamId: b.steamId, bot: false, stats: noStats(), online: false, banned: true });
        return withUniqueNames([...byKey.values()], (p) => p.steamId, (p) => p.bot).sort(byName);
    });

    return (
        <GameRoster
            state={state}
            players={players()}
            playerId={(player) => player.key}
            searchTerms={(player) => [player.steamId]}
            avatar={(player, size) => <PlayerAvatar name={player.name} size={size} bot={player.bot} picture={pictures.of(player.bot ? undefined : player.steamId, size)} />}
            notice={<PlayerPicturesFailure pictures={pictures} />}
            playing={(player) => [player.team, player.role, player.bot ? t("games.source.players.bot") : t("games.source.players.playingFor", { duration: duration(player.since) })].filter(Boolean).join(" · ")}
            pickHint={t("games.source.players.pickHint")}
            badges={(player) => (
                <>
                    <Show when={player().team}>
                        <PaperBadge>{player().team}</PaperBadge>
                    </Show>
                    <Show when={player().role}>
                        <PaperBadge>{player().role}</PaperBadge>
                    </Show>
                    <Show when={player().bot}>
                        <PaperBadge>{t("games.source.players.bot")}</PaperBadge>
                    </Show>
                </>
            )}
            rowBadges={(player) => (
                <Show when={isAdmin(player)}>
                    <PaperBadge variant="primary">{t("games.source.players.admin")}</PaperBadge>
                </Show>
            )}
            moderation={{
                kick: (player) => {
                    // only a player on the server has a user id to kick by
                    if (player.userId === undefined) throw new Error(t("games.shared.playerNotOnline"));
                    return calls.sourceKick({ userId: player.userId });
                },
                ban: (player) => calls.sourceBan({ steamId: player.steamId }),
                unban: (player) => calls.sourceUnban({ steamId: player.steamId }),
                banNote: t("games.source.players.banNote"),
                canBan: (player) => !player.bot,
            }}
            sections={(player) => (
                <>
                    <PaperSeparator />

                    <PaperText size={2} weight={700} color="text-subtle">{player().bot ? t("games.source.players.sinceJoining") : t("games.source.players.stats")}</PaperText>
                    <PaperGrid min="field">
                        <PaperStatTile icon="swords" label={t("games.source.players.kills")} value={player().stats.kills.toLocaleString(currentLanguage())} tone="success" />
                        <PaperStatTile icon="skull" label={t("games.source.players.deaths")} value={player().stats.deaths.toLocaleString(currentLanguage())} tone="danger" />
                        <PaperStatTile icon="handshake" label={t("games.source.players.assists")} value={player().stats.assists.toLocaleString(currentLanguage())} />
                        <PaperStatTile icon="military_tech" label={t("games.source.players.dominations")} value={player().stats.dominations.toLocaleString(currentLanguage())} tone="warning" />
                        <Show when={!player().bot}>
                            <PaperStatTile icon="schedule" label={t("games.source.players.totalPlaytime")} value={playtime(player().stats.playtime)} />
                        </Show>
                    </PaperGrid>

                    <Show when={!player().bot && admins()}>
                        {(list) => {
                            // the open player's switch: it flips at once and saves in turn
                            const admin = state.setting(
                                `admin:${player().steamId}`,
                                (value) => value ? t("games.source.players.adminNotMade", { player: player().name }) : t("games.source.players.adminNotRemoved", { player: player().name }),
                                () => list().includes(player().steamId),
                                (value) => calls.sourceAdmin({ steamId: player().steamId, admin: value }),
                            );
                            return (
                                <>
                                    <PaperSeparator />

                                    <PaperText size={2} weight={700} color="text-subtle">{t("games.source.players.permissions")}</PaperText>
                                    <PaperSettingList autoHeight>
                                        <PaperSettingItem title={t("games.source.players.adminTitle")} description={t("games.source.players.adminDescription")}>
                                            <PaperToggle checked={admin.value()} onChange={admin.set} />
                                        </PaperSettingItem>
                                    </PaperSettingList>
                                </>
                            );
                        }}
                    </Show>
                </>
            )}
            hasDetails={(player) => !player.bot}
            details={(player) => <CopyRow label={t("games.source.players.steamId")} value={player().steamId} />}
        />
    );
}

/** A class as the log names it ("heavyweapons") in the game's own words. */
function roleName(spec: SourceGameSpec, role: string | undefined): string | undefined {
    if (!role) return undefined;
    return spec.roleNames?.[role] ?? role.charAt(0).toUpperCase() + role.slice(1);
}
function playtime(ms: number): string {
    const minutes = Math.floor(ms / 60_000);
    return minutes < 60 ? t("games.shared.duration.minutes", { minutes: String(minutes) }) : t("games.shared.duration.hoursMinutes", { hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60) });
}
function duration(since: number | undefined): string {
    const minutes = since ? Math.max(0, Math.floor((Date.now() - since) / 60_000)) : 0;
    return minutes < 60 ? t("games.shared.duration.minutes", { minutes: String(minutes) }) : t("games.shared.duration.hoursMinutes", { hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60) });
}
