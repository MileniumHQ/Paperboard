// What a bot does in Discord, once: each operation takes the bot's client
// and plain inputs. Blocks (blocks/) calls these and only shapes what it
// returns.
import { t } from "./lang";
import type {
    Client,
    ColorResolvable,
    Guild,
    GuildMember,
    Message,
} from "discord.js";
import { loadDiscord } from "./discord";
import { MessageOps, parseMoment, permissionNames, resolveGuild, resolveMember } from "./discordOps";
import { fetchPublic, type PublicFetchResponse } from "@mileniumhq/paperapi/net";
import { buildMessagePayload, buildPoll, type MessagePayloadInput } from "./payloads";
import { SNOWFLAKE_PATTERN } from "./types";
import { errorMessage } from "@mileniumhq/paperapi";

// discord presence statuses — the only legal values for set-status
export const PRESENCE_STATUSES = ["online", "idle", "dnd", "invisible"] as const;
type PresenceStatus = (typeof PRESENCE_STATUSES)[number];

function validatePresenceStatus(status: unknown): PresenceStatus {
    if (typeof status === "string" && (PRESENCE_STATUSES as readonly string[]).includes(status)) {
        return status as PresenceStatus;
    }
    throw new Error(
        t("discord.errors.unknownStatusExpectedOneOf", { status: String(status), statuses: PRESENCE_STATUSES.join(", ") }),
    );
}

/** The most members List Role Members (and a role's Members) gives. */
const MAX_LISTED_MEMBERS = 100;

// ─── finding things ─────────────────────────────────────────────────────────

/** A member's roles, highest first, without the server's everyone role. */
export function memberRoles(member: GuildMember) {
    return [...member.roles.cache.values()]
        .filter((role) => role.id !== member.guild.id)
        .sort((a, b) => b.position - a.position);
}

export async function roleMembers(bot: Client, roleId: string, guildId?: string) {
    const guild = await resolveGuild(bot, guildId);
    const role = await guild.roles.fetch(roleId.trim());
    if (!role) throw new Error(t("discord.errors.roleNotFound", { roleId }));
    // the whole member list once, so the role's members aren't only the cached ones
    await guild.members.fetch();
    const members = [...role.members.values()];
    return { role, total: members.length, members: members.slice(0, MAX_LISTED_MEMBERS) };
}

export async function pinnedMessages(bot: Client, channelId: string): Promise<{ message: any; pinnedAt: Date }[]> {
    const channel = await new MessageOps(bot).textChannel(channelId);
    const pins = await channel.messages.fetchPins();
    return pins.items;
}

export async function messageReactions(bot: Client, channelId: string, messageId: string) {
    const message = await new MessageOps(bot).fetchMessage(channelId, messageId);
    const out = [];
    for (const reaction of message.reactions.cache.values()) {
        const users = await reaction.users.fetch({ limit: 100 });
        out.push({
            emoji: reaction.emoji.id ? `<:${reaction.emoji.name}:${reaction.emoji.id}>` : String(reaction.emoji.name ?? ""),
            count: reaction.count as number,
            users: [...users.values()].map((user: any) => ({ userId: String(user.id), username: String(user.username) })),
        });
    }
    return out;
}

export async function pollResults(bot: Client, channelId: string, messageId: string) {
    const message = await new MessageOps(bot).fetchMessage(channelId, messageId);
    if (!message.poll) throw new Error(t("discord.errors.messageIsntAPoll", { messageId }));
    const poll = message.poll;
    return {
        question: poll.question.text ?? "",
        closed: Boolean(poll.resultsFinalized) || (poll.expiresTimestamp !== null && poll.expiresTimestamp <= Date.now()),
        answers: [...poll.answers.values()].map((answer: any) => ({ text: answer.text ?? "", votes: answer.voteCount ?? 0 })),
    };
}

// ─── messages ───────────────────────────────────────────────────────────────

async function sendableChannel(bot: Client, channelId: string) {
    const channel = await new MessageOps(bot).fetchChannel(channelId);
    if (!("send" in channel)) throw new Error(t("discord.errors.channelCantTakeMessages", { channelId }));
    return channel;
}

export async function sendPoll(bot: Client, inputs: { channel: string; question: unknown; answers: unknown; hours?: unknown; multiple?: unknown }): Promise<Message> {
    const poll = buildPoll(inputs);
    const channel = await sendableChannel(bot, inputs.channel);
    return channel.send({ poll });
}

/** The biggest file a bot may upload to `channel`: 10 MiB, more on a server boosted to level 2 or 3. */
function uploadLimit(channel: { guild?: Guild }): number {
    const tier = channel.guild?.premiumTier ?? 0;
    return (tier >= 3 ? 100 : tier === 2 ? 50 : 10) * 1024 * 1024;
}

/**
 * The file at a web address, uploaded to Discord. The address comes from a
 * flow, and so maybe from anyone in Discord: the service fetches it under the
 * public-address rule (never this computer or its network) and no bigger than
 * the channel takes, then hands discord.js the bytes.
 */
export async function sendFile(bot: () => Client, inputs: { channel: string; url: unknown; name?: unknown; content?: string }): Promise<Message> {
    // a refused address is refused whether or not the bot is on: `bot` is asked for after
    const url = typeof inputs.url === "string" && URL.canParse(inputs.url.trim()) ? new URL(inputs.url.trim()) : null;
    if (url?.protocol !== "http:" && url?.protocol !== "https:") {
        throw new Error(t("discord.errors.isntAWebAddressSend", { url: String(inputs.url ?? "").slice(0, 200) }));
    }
    const channel = await sendableChannel(bot(), inputs.channel);
    let file: PublicFetchResponse;
    try {
        file = await fetchPublic(url.href, { maxBytes: uploadLimit(channel) });
    } catch (err) {
        throw new Error(t("discord.errors.couldntGetTheFileTo", { error: errorMessage(err) }));
    }
    const named = typeof inputs.name === "string" ? inputs.name.trim() : "";
    const name = named || decodeURIComponent(new URL(file.url).pathname.split("/").pop() ?? "") || "file";
    return channel.send({ ...(inputs.content ? { content: inputs.content } : {}), files: [{ attachment: Buffer.from(file.body), name }] });
}

export async function showTyping(bot: Client, channelId: string): Promise<void> {
    const channel = await new MessageOps(bot).fetchChannel(channelId);
    if (!("sendTyping" in channel)) throw new Error(t("discord.errors.channelIsntOnePeopleType", { channelId }));
    await channel.sendTyping();
}

// ─── the bot ────────────────────────────────────────────────────────────────

export async function setActivity(bot: Client, activity: string, status?: string): Promise<void> {
    const presence = validatePresenceStatus(status || "online");
    const { ActivityType } = await loadDiscord();
    bot.user?.setPresence({
        activities: [{ name: activity, type: ActivityType.Custom }],
        status: presence,
    });
}

// ─── roles ──────────────────────────────────────────────────────────────────

export async function addRole(bot: Client, userId: string, roleId: string, guildId?: string): Promise<void> {
    const member = await resolveMember(bot, userId, guildId);
    await member.roles.add(roleId.trim());
}

export async function removeRole(bot: Client, userId: string, roleId: string, guildId?: string): Promise<void> {
    const member = await resolveMember(bot, userId, guildId);
    await member.roles.remove(roleId.trim());
}

export async function createRole(bot: Client, inputs: { name: string; color?: string; guildId?: string }) {
    const guild = await resolveGuild(bot, inputs.guildId);
    return guild.roles.create({
        name: inputs.name.trim(),
        ...(inputs.color ? { color: inputs.color as ColorResolvable } : {}),
    });
}

async function fetchRole(guild: Guild, roleId: string) {
    const role = await guild.roles.fetch(roleId.trim());
    if (!role) throw new Error(t("discord.errors.roleNotFound", { roleId }));
    return role;
}

export async function deleteRole(bot: Client, roleId: string, guildId?: string): Promise<void> {
    const role = await fetchRole(await resolveGuild(bot, guildId), roleId);
    await role.delete();
}

export async function editRole(
    bot: Client,
    roleId: string,
    inputs: { name?: string; color?: string; hoist?: boolean; mentionable?: boolean; guildId?: string },
): Promise<void> {
    const changes = {
        ...(inputs.name ? { name: inputs.name.trim() } : {}),
        ...(inputs.color ? { color: inputs.color as ColorResolvable } : {}),
        ...(typeof inputs.hoist === "boolean" ? { hoist: inputs.hoist } : {}),
        ...(typeof inputs.mentionable === "boolean" ? { mentionable: inputs.mentionable } : {}),
    };
    if (!Object.keys(changes).length) throw new Error(t("discord.errors.editRoleNeedsAName"));
    const role = await fetchRole(await resolveGuild(bot, inputs.guildId), roleId);
    await role.edit(changes);
}

// ─── members ────────────────────────────────────────────────────────────────

export async function banUser(bot: Client, userId: string, inputs: { deleteDays?: number; reason?: string; guildId?: string }): Promise<void> {
    const guild = await resolveGuild(bot, inputs.guildId);
    const days = Math.max(0, Math.min(7, Math.floor(Number(inputs.deleteDays ?? 0))));
    await guild.members.ban(userId.trim(), {
        deleteMessageSeconds: days * 86_400,
        ...(inputs.reason ? { reason: inputs.reason } : {}),
    });
}

export async function unbanUser(bot: Client, userId: string, guildId?: string): Promise<void> {
    const guild = await resolveGuild(bot, guildId);
    await guild.members.unban(userId.trim());
}

/** The bot leaves a server it's in. Discord never lets a bot leave a server it owns. */
export async function leaveServer(bot: Client, guildId: string): Promise<void> {
    const guild = bot.guilds.cache.get(guildId.trim());
    if (!guild) throw new Error(t("discord.errors.theBotIsntInServer", { server: guildId.trim() }));
    if (guild.ownerId === bot.user?.id) throw new Error(t("discord.errors.theBotOwnsAndDiscord", { name: guild.name }));
    await guild.leave();
}

export async function kickMember(bot: Client, userId: string, reason?: string, guildId?: string): Promise<void> {
    const member = await resolveMember(bot, userId, guildId);
    await member.kick(reason ?? undefined);
}

export async function timeoutMember(bot: Client, userId: string, inputs: { minutes?: number; reason?: string; guildId?: string }): Promise<void> {
    const member = await resolveMember(bot, userId, inputs.guildId);
    const minutes = Math.max(1, Math.min(40_320, Math.floor(Number(inputs.minutes ?? 10))));
    await member.timeout(minutes * 60_000, inputs.reason ?? undefined);
}

export async function removeTimeout(bot: Client, userId: string, reason?: string, guildId?: string): Promise<void> {
    const member = await resolveMember(bot, userId, guildId);
    await member.timeout(null, reason || undefined);
}

export async function setNickname(bot: Client, userId: string, inputs: { nickname?: string; reason?: string; guildId?: string }): Promise<void> {
    const nickname = (inputs.nickname ?? "").trim();
    if (nickname.length > 32) throw new Error(t("discord.errors.aNicknameIsAtMost"));
    const member = await resolveMember(bot, userId, inputs.guildId);
    await member.setNickname(nickname || null, inputs.reason || undefined);
}

async function memberInVoice(bot: Client, userId: string, guildId?: string): Promise<GuildMember> {
    const member = await resolveMember(bot, userId, guildId);
    if (!member.voice.channel) throw new Error(t("discord.errors.userIsNotConnectedTo", { userId }));
    return member;
}

export async function moveMember(bot: Client, userId: string, channelId: string, guildId?: string): Promise<void> {
    const member = await memberInVoice(bot, userId, guildId);
    await member.voice.setChannel(channelId.trim());
}

export async function disconnectMember(bot: Client, userId: string, guildId?: string): Promise<void> {
    const member = await memberInVoice(bot, userId, guildId);
    await member.voice.disconnect();
}

// ─── channels ───────────────────────────────────────────────────────────────

export async function createChannel(bot: Client, inputs: { name: string; kind?: string; topic?: string; guildId?: string }) {
    const guild = await resolveGuild(bot, inputs.guildId);
    const { ChannelType } = await loadDiscord();
    const CHANNEL_KINDS = {
        text: ChannelType.GuildText,
        voice: ChannelType.GuildVoice,
        announcement: ChannelType.GuildAnnouncement,
        category: ChannelType.GuildCategory,
    } as const;
    const kind = (CHANNEL_KINDS as Record<string, (typeof CHANNEL_KINDS)[keyof typeof CHANNEL_KINDS]>)[(inputs.kind || "text").toLowerCase()];
    if (kind === undefined) throw new Error(t("discord.errors.unknownChannelKind", { kind: String(inputs.kind) }));
    return guild.channels.create({
        name: inputs.name.trim(),
        type: kind,
        ...(inputs.topic && kind === ChannelType.GuildText ? { topic: inputs.topic } : {}),
    });
}

export async function deleteChannel(bot: Client, channelId: string): Promise<void> {
    const channel = await new MessageOps(bot).fetchChannel(channelId);
    await channel.delete();
}

export async function editChannel(bot: Client, channelId: string, inputs: { name?: string; topic?: string; slowmode?: number }): Promise<void> {
    const channel = await new MessageOps(bot).fetchChannel(channelId);
    if (inputs.name === undefined && inputs.topic === undefined && inputs.slowmode === undefined) {
        throw new Error(t("discord.errors.editChannelNeedsAName"));
    }
    await channel.edit({
        ...(inputs.name !== undefined ? { name: inputs.name } : {}),
        ...(inputs.topic !== undefined ? { topic: inputs.topic } : {}),
        ...(inputs.slowmode !== undefined
            ? { rateLimitPerUser: Math.max(0, Math.min(21_600, Math.floor(Number(inputs.slowmode)))) }
            : {}),
    });
}

export async function createInvite(bot: Client, channelId: string, maxUses?: number): Promise<string> {
    const channel = await new MessageOps(bot).fetchChannel(channelId);
    if (!("createInvite" in channel)) throw new Error(t("discord.errors.channelCannotHaveInvites", { channelId }));
    const uses = Math.max(0, Math.min(100, Math.floor(Number(maxUses ?? 0))));
    const invite = await channel.createInvite({ maxUses: uses, maxAge: 0, unique: true });
    return invite.url;
}

/** Set Channel Permissions' inputs as one overwrite: true allows, false denies, null resets. */
async function channelPermissionChanges(inputs: { allow?: unknown; deny?: unknown; reset?: unknown }): Promise<Record<string, boolean | null>> {
    const changes: Record<string, boolean | null> = {};
    const lists: [unknown, boolean | null][] = [[inputs.allow, true], [inputs.deny, false], [inputs.reset, null]];
    for (const [list, value] of lists) {
        for (const name of await permissionNames(list)) {
            if (name in changes && changes[name] !== value) throw new Error(t("discord.errors.isNamedInMoreThan", { name }));
            changes[name] = value;
        }
    }
    if (!Object.keys(changes).length) throw new Error(t("discord.errors.nameAtLeastOnePermission"));
    return changes;
}

export async function setChannelPermissions(
    bot: Client,
    inputs: { channel: string; target: string; allow?: unknown; deny?: unknown; reset?: unknown; reason?: string },
): Promise<void> {
    const changes = await channelPermissionChanges(inputs);
    const channel = await new MessageOps(bot).fetchChannel(inputs.channel);
    if (!channel.guild || !channel.permissionOverwrites) throw new Error(t("discord.errors.channelIsntAServerChannel", { channel: inputs.channel }));
    const raw = inputs.target.trim();
    const target = raw.toLowerCase() === "everyone" || raw === "@everyone" ? channel.guild.id : raw;
    if (!SNOWFLAKE_PATTERN.test(target)) throw new Error(t("discord.errors.isntARoleIdA", { raw }));
    await channel.permissionOverwrites.edit(target, changes, { reason: inputs.reason || undefined });
}

/** A thread started in a text channel with no message to hang from: anyone can join a public one, a private one is by invitation. */
export async function startChannelThread(bot: Client, channelId: string, inputs: { name: string; private: boolean }): Promise<string> {
    const name = inputs.name.trim();
    if (!name || name.length > 100) throw new Error(t("discord.errors.aThreadsNameIs1"));
    const { ChannelType } = await loadDiscord();
    const channel = await new MessageOps(bot).fetchChannel(channelId);
    if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) {
        throw new Error(t("discord.errors.channelIsntATextOr", { channelId }));
    }
    if (inputs.private && channel.type !== ChannelType.GuildText) throw new Error(t("discord.errors.onlyATextChannelHas"));
    const thread = await channel.threads.create({ name, type: inputs.private ? ChannelType.PrivateThread : ChannelType.PublicThread });
    return thread.id;
}

/** A post in a forum or media channel: a thread whose first message is `payload`. */
export async function createForumPost(bot: Client, forumId: string, name: string, payload: MessagePayloadInput): Promise<string> {
    const title = name.trim();
    if (!title || title.length > 100) throw new Error(t("discord.errors.aPostsTitleIs1"));
    const { ChannelType } = await loadDiscord();
    const forum = await new MessageOps(bot).fetchChannel(forumId);
    if (forum.type !== ChannelType.GuildForum && forum.type !== ChannelType.GuildMedia) throw new Error(t("discord.errors.channelIsntAForumOr", { forumId }));
    const thread = await forum.threads.create({ name: title, message: await buildMessagePayload(payload) });
    return thread.id;
}

/** Adds someone to a thread, or takes them out of it. */
export async function setThreadMember(bot: Client, threadId: string, userId: string, member: boolean): Promise<void> {
    const thread = await new MessageOps(bot).fetchChannel(threadId);
    if (!thread.isThread?.()) throw new Error(t("discord.errors.channelIsntAThread", { threadId }));
    if (member) await thread.members.add(userId);
    else await thread.members.remove(userId);
}

export async function editThread(bot: Client, threadId: string, inputs: { name?: string; archived?: boolean; locked?: boolean }): Promise<void> {
    const changes = {
        ...(inputs.name ? { name: inputs.name.trim() } : {}),
        ...(typeof inputs.archived === "boolean" ? { archived: inputs.archived } : {}),
        ...(typeof inputs.locked === "boolean" ? { locked: inputs.locked } : {}),
    };
    if (!Object.keys(changes).length) throw new Error(t("discord.errors.editThreadNeedsAName"));
    const channel = await new MessageOps(bot).fetchChannel(threadId);
    if (!channel.isThread?.()) throw new Error(t("discord.errors.channelIsntAThread", { threadId }));
    await channel.edit(changes);
}

// ─── scheduled events ───────────────────────────────────────────────────────

/** Create Scheduled Event's inputs as Discord's options, refused with what's missing. */
async function scheduledEventOptions(
    bot: Client,
    inputs: { name: string; start: unknown; end?: unknown; channel?: string; location?: string; description?: string },
) {
    const name = (inputs.name ?? "").trim();
    if (!name || name.length > 100) throw new Error(t("discord.errors.anEventsNameIs1"));
    const start = parseMoment(inputs.start, t("discord.shared.momentStarts"));
    if (start.getTime() <= Date.now()) throw new Error(t("discord.errors.anEventStartsInThe"));
    const end = inputs.end === undefined || inputs.end === "" ? undefined : parseMoment(inputs.end, t("discord.shared.momentEnds"));
    if (end && end.getTime() <= start.getTime()) throw new Error(t("discord.errors.anEventEndsAfterIt"));
    const description = inputs.description?.trim() ? { description: inputs.description.trim() } : {};
    const { ChannelType, GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel } = await loadDiscord();
    const base = { name, scheduledStartTime: start, privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly, ...description };
    if (inputs.channel && inputs.channel.trim()) {
        const channel = await bot.channels.fetch(inputs.channel.trim());
        const type = (channel as any)?.type;
        if (type !== ChannelType.GuildVoice && type !== ChannelType.GuildStageVoice) throw new Error(t("discord.errors.channelIsntAVoiceOr", { channel: inputs.channel }));
        return {
            ...base,
            ...(end ? { scheduledEndTime: end } : {}),
            entityType: type === ChannelType.GuildStageVoice ? GuildScheduledEventEntityType.StageInstance : GuildScheduledEventEntityType.Voice,
            channel: channel!.id,
        };
    }
    const location = inputs.location?.trim() ?? "";
    if (!location) throw new Error(t("discord.errors.anEventOutsideAVoice"));
    if (!end) throw new Error(t("discord.errors.anEventOutsideAVoice2"));
    return { ...base, scheduledEndTime: end, entityType: GuildScheduledEventEntityType.External, entityMetadata: { location } };
}

export async function createScheduledEvent(
    bot: Client,
    inputs: { name: string; start: unknown; end?: unknown; channel?: string; location?: string; description?: string; guildId?: string },
): Promise<string> {
    const options = await scheduledEventOptions(bot, inputs);
    const guild = await resolveGuild(bot, inputs.guildId);
    const event = await guild.scheduledEvents.create(options);
    return event.url;
}
