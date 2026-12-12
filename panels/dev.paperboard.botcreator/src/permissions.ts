// The Discord permissions the Invite page offers, by Discord's names, and
// the ones it starts with (Invite Link in Blocks asks for those too).
import { t } from "./lang";

export interface PermissionDefinition {
    id: string;
    name: string;
    category: "general" | "text" | "voice";
}

/** The permissions in the order the page lists them; `name` is what the page calls each one. */
export function permissionDefinitions(): PermissionDefinition[] {
    return [
        { id: "Administrator", name: t("invite.permissions.administrator"), category: "general" },
        { id: "ViewChannel", name: t("invite.permissions.viewChannel"), category: "general" },
        { id: "ManageChannels", name: t("invite.permissions.manageChannels"), category: "general" },
        { id: "ManageRoles", name: t("invite.permissions.manageRoles"), category: "general" },
        { id: "ManageGuild", name: t("invite.permissions.manageGuild"), category: "general" },
        { id: "ViewAuditLog", name: t("invite.permissions.viewAuditLog"), category: "general" },
        { id: "ChangeNickname", name: t("invite.permissions.changeNickname"), category: "general" },
        { id: "ManageNicknames", name: t("invite.permissions.manageNicknames"), category: "general" },
        { id: "KickMembers", name: t("invite.permissions.kickMembers"), category: "general" },
        { id: "BanMembers", name: t("invite.permissions.banMembers"), category: "general" },

        { id: "SendMessages", name: t("invite.permissions.sendMessages"), category: "text" },
        { id: "SendMessagesInThreads", name: t("invite.permissions.sendMessagesInThreads"), category: "text" },
        { id: "CreatePublicThreads", name: t("invite.permissions.createPublicThreads"), category: "text" },
        { id: "CreatePrivateThreads", name: t("invite.permissions.createPrivateThreads"), category: "text" },
        { id: "EmbedLinks", name: t("invite.permissions.embedLinks"), category: "text" },
        { id: "AttachFiles", name: t("invite.permissions.attachFiles"), category: "text" },
        { id: "ReadMessageHistory", name: t("invite.permissions.readMessageHistory"), category: "text" },
        { id: "MentionEveryone", name: t("invite.permissions.mentionEveryone"), category: "text" },
        { id: "UseExternalEmojis", name: t("invite.permissions.useExternalEmojis"), category: "text" },
        { id: "AddReactions", name: t("invite.permissions.addReactions"), category: "text" },
        { id: "ManageMessages", name: t("invite.permissions.manageMessages"), category: "text" },

        { id: "Connect", name: t("invite.permissions.connect"), category: "voice" },
        { id: "Speak", name: t("invite.permissions.speak"), category: "voice" },
        { id: "Stream", name: t("invite.permissions.stream"), category: "voice" },
        { id: "MuteMembers", name: t("invite.permissions.muteMembers"), category: "voice" },
        { id: "DeafenMembers", name: t("invite.permissions.deafenMembers"), category: "voice" },
        { id: "MoveMembers", name: t("invite.permissions.moveMembers"), category: "voice" },
        { id: "PrioritySpeaker", name: t("invite.permissions.prioritySpeaker"), category: "voice" },
    ];
}

export const DEFAULT_SELECTED_PERMISSIONS = [
    "ViewChannel",
    "SendMessages",
    "EmbedLinks",
    "AttachFiles",
    "ReadMessageHistory",
    "AddReactions",
    "UseApplicationCommands",
];
