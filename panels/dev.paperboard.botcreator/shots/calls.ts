// Bot Creator's calls that would ask Discord, answered from made-up data. The
// service copies its calls when it loads, so these are set before it does:
// standIn.ts imports this module first.
import { ago, art, now } from "shotkit/standIn";
import { serviceCalls } from "../src/calls";
import type { GuildDetail } from "../src/types";
import { BLOCK_BUILDERS_CHANNELS, BLOCK_BUILDERS_ROLES, GUILDS, MEMBERS, PICTURES, memberAvatarUrl, memberPicture } from "./data";

// the same object the service copies, its handlers open to replacing
const calls: { -readonly [K in keyof typeof serviceCalls]: (typeof serviceCalls)[K] } = serviceCalls;

const pictures: Record<string, string> = Object.fromEntries(Object.entries(PICTURES).map(([url, file]) => [url, art(file)]));
for (const [username, , , color] of MEMBERS) pictures[memberAvatarUrl(username)] = memberPicture(color);
calls.getPicture = async ({ url }) => {
    const picture = pictures[url];
    if (!picture) throw new Error(`Bot Creator's stand-in has no picture for ${url}; add one to shots/data.ts`);
    return picture;
};

// a steady day: busier in the evening, quiet at night
const HOURLY = [3, 1, 0, 0, 0, 1, 2, 4, 6, 9, 11, 8, 12, 14, 10, 13, 17, 22, 27, 31, 24, 19, 12, 7];
calls.getCommandActivity = async () => {
    const hour = 3_600_000;
    const current = Math.floor(now() / hour) * hour;
    const thisHour = new Date(now()).getHours();
    const counts = Array.from({ length: 24 }, (_, i) => HOURLY[(thisHour - 23 + i + 24) % 24]!);
    return { counts, currentBucketStart: current, bucketMs: hour, since: ago("9d"), total: counts.reduce((a, b) => a + b, 0) };
};

calls.getGuildDetail = async ({ guildId }): Promise<GuildDetail> => {
    const guild = Object.values(GUILDS).find((g) => g.id === guildId);
    if (!guild) throw new Error(`Bot Creator's stand-in has no server ${guildId}`);
    return {
        id: guild.id,
        name: guild.name,
        icon: guild.icon,
        memberCount: guild.memberCount,
        ownerId: guild.ownerId,
        createdAt: "2023-04-29T18:12:44.000Z",
        channels: BLOCK_BUILDERS_CHANNELS,
        roles: [...BLOCK_BUILDERS_ROLES, { id: guild.id, name: "@everyone", color: 0, position: 0, managed: false }],
    };
};
calls.searchGuildMembers = async ({ query }) => {
    const wanted = query.trim().toLowerCase();
    return MEMBERS.filter(([username, displayName]) => !wanted || `${username} ${displayName}`.toLowerCase().includes(wanted)).map(([username, displayName, joinedAt], i) => ({
        id: `1102938475610${200001 + i}`,
        username,
        displayName,
        avatar: memberAvatarUrl(username),
        joinedAt,
        bot: false,
    }));
};
