// Game Server's own blocks for the Blocks panel: the ones
// that run the panel itself, as its home screen does. Each server's own
// blocks are its Blocks project (blocks.ts); these make, rename, remove,
// start and stop servers by picking one. The templates are flows of them
// that a new Blocks project can start with.
//
// What the blocks do is the service's: the same code the home screen and
// each server's own blocks run. This file only says what they take and give.
import type { Server } from "./server";
import type { BlockChoice, BlockEventDefinition, BlockSet, BlockTemplateDefinition, BlockTypeDefinition } from "@mileniumhq/paperapi";
import type { GameServerState } from "./types";
import { TRIGGER_IDS } from "./contract";
import { restartFromBlocks, startFromBlocks, stopFromBlocks } from "./blocks";
import { t } from "../lang";


/** One server as the panel's own blocks read it. */
export interface ServerView {
    name: string;
    /** the game's name, as Minecraft */
    game: string;
    status: GameServerState["serverStatus"];
}

/** What the panel's own blocks run against: the service's server list and the code its home screen uses. */
export interface ServersBlocksHost {
    /** every server's id, in the home screen's order */
    ids(): string[];
    /** the server, or why there is none */
    server(id: unknown): ServerView;
    /** the games a server can be made for */
    games(): BlockChoice[];
    /** makes a server, as New server does; gives its id */
    create(name: string, game: string): Promise<string>;
    /** the servers the computer reaches backups of, other computers' too */
    backedUp(): Promise<BlockChoice[]>;
    /** makes a server from the newest backup of one of those; gives its id */
    createFromBackup(backedUp: string, name: string): Promise<string>;
    rename(id: string, name: string): Promise<void>;
    remove(id: string): Promise<void>;
    /** runs work on the server as one of its operations, as its own blocks run */
    operate(id: string, work: (ctx: Server) => Promise<void>): Promise<void>;
}

/** The ones the panel's events fire, with the server they happened to. */
export const SERVER_EVENTS: readonly string[] = [TRIGGER_IDS.serverStarted, TRIGGER_IDS.serverStopped, TRIGGER_IDS.serverCrashed];

export function serverType(host: ServersBlocksHost): BlockTypeDefinition<string> {
    return {
        id: "server",
        name: t("blocks.server"),
        icon: "dns",
        description: t("blocks.servers.type.description"),
        base: "text",
        choices: () => host.ids().map((id) => ({ label: host.server(id).name, value: id })),
        fields: {
            name: { type: "text", name: t("common.name"), resolve: (id) => host.server(id).name },
            game: { type: "text", name: t("blocks.servers.type.game"), description: t("blocks.servers.type.gameDescription"), resolve: (id) => host.server(id).game },
            status: { type: "text", name: t("blocks.servers.type.status"), description: t("blocks.servers.type.statusDescription"), resolve: (id) => host.server(id).status },
        },
    };
}

function templates(): BlockTemplateDefinition[] {
    return [
        {
            id: "nightly-restart",
            name: t("blocks.servers.templates.nightlyRestart.name"),
            description: t("blocks.servers.templates.nightlyRestart.description"),
            icon: "restart_alt",
            needs: "server",
            when: { everyDay: "04:00" },
            steps: [{ command: "restart-server" }],
        },
        {
            id: "backup-failed",
            name: t("blocks.servers.templates.backupFailed.name"),
            description: t("blocks.servers.templates.backupFailed.description"),
            icon: "error",
            needs: "server",
            eachProject: true,
            when: { event: "backup-failed" },
            steps: [{ log: t("blocks.servers.templates.backupFailed.log") }],
        },
    ];
}

/** The blocks that run the panel itself (making, removing, starting and stopping its servers), and the templates made of them. */
export function serversBlocks(host: ServersBlocksHost): BlockSet {
    const server = { type: "server", name: t("blocks.server") } as const;
    const idOf = (value: unknown) => (host.server(value), value as string);
    const event = (id: string, name: string, icon: string, text: string, valueName: string, description: string): BlockEventDefinition => ({
        id,
        name,
        category: t("blocks.categories.servers"),
        icon,
        description,
        text,
        inputs: { server: { ...server, optional: true } },
        values: { server: { ...server, name: valueName } },
        filters: { server: "server" },
    });
    return {
        values: [
            {
                id: "servers",
                name: t("blocks.servers.list.name"),
                category: t("blocks.categories.servers"),
                icon: "dns",
                description: t("blocks.servers.list.description"),
                type: "list<server>",
                changes: true,
                read: () => host.ids(),
            },
            {
                id: "server",
                name: t("blocks.server"),
                category: t("blocks.categories.servers"),
                icon: "dns",
                text: t("blocks.servers.value.text"),
                inputs: {
                    server,
                },
                type: "server",
                read: ({ server }: { server: string }) => idOf(server),
            },
        ],
        commands: [
            {
                id: "create-server",
                name: t("blocks.servers.create.name"),
                category: t("blocks.categories.servers"),
                icon: "add",
                description: t("blocks.servers.create.description"),
                text: t("blocks.servers.create.text"),
                inputs: {
                    game: { type: "text", name: t("blocks.servers.type.game"), choices: () => host.games() },
                    name: { type: "text", name: t("blocks.servers.serverName"), maxLength: 100 },
                },
                output: "server",
                run: ({ name, game }: { name: string; game: string }) => host.create(name, game),
            },
            {
                id: "create-server-from-backup",
                name: t("blocks.servers.fromBackup.name"),
                category: t("blocks.categories.servers"),
                icon: "settings_backup_restore",
                description: t("blocks.servers.fromBackup.description"),
                text: t("blocks.servers.fromBackup.text"),
                inputs: {
                    name: { type: "text", name: t("blocks.servers.serverName"), maxLength: 100 },
                    server: { type: "text", name: t("blocks.servers.fromBackup.backedUp"), choices: () => host.backedUp() },
                },
                output: "server",
                run: ({ name, server }: { name: string; server: string }) => host.createFromBackup(server, name),
            },
            {
                id: "rename-server",
                name: t("blocks.servers.rename.name"),
                category: t("blocks.categories.servers"),
                icon: "edit",
                text: t("blocks.servers.rename.text"),
                inputs: { server, name: { type: "text", name: t("blocks.servers.rename.newName"), maxLength: 100 } },
                run: ({ server, name }: { server: string; name: string }) => host.rename(idOf(server), name),
            },
            {
                id: "remove-server",
                name: t("blocks.servers.remove.name"),
                category: t("blocks.categories.servers"),
                icon: "delete",
                description: t("blocks.servers.remove.description"),
                text: t("blocks.servers.remove.text"),
                inputs: { server },
                run: ({ server }: { server: string }) => host.remove(idOf(server)),
            },
            {
                id: "start-server",
                name: t("blocks.servers.start.name"),
                category: t("blocks.categories.servers"),
                icon: "power",
                description: t("blocks.servers.start.description"),
                text: t("blocks.servers.start.text"),
                inputs: { server },
                run: ({ server }: { server: string }, run) => host.operate(idOf(server), (ctx) => startFromBlocks(ctx, run.signal)),
            },
            {
                id: "stop-server",
                name: t("blocks.servers.stop.name"),
                category: t("blocks.categories.servers"),
                icon: "stop",
                description: t("blocks.servers.stop.description"),
                text: t("blocks.servers.stop.text"),
                inputs: { server },
                run: ({ server }: { server: string }) => host.operate(idOf(server), stopFromBlocks),
            },
            {
                id: "restart-server",
                name: t("blocks.servers.restart.name"),
                category: t("blocks.categories.servers"),
                icon: "restart_alt",
                description: t("blocks.servers.restart.description"),
                text: t("blocks.servers.restart.text"),
                inputs: { server },
                run: ({ server }: { server: string }) => host.operate(idOf(server), restartFromBlocks),
            },
        ],
        events: [
            event(TRIGGER_IDS.serverStarted, t("blocks.servers.events.started.name"), "play_arrow", t("blocks.servers.events.started.text"), t("blocks.servers.events.started.server"), t("blocks.servers.events.started.description")),
            event(TRIGGER_IDS.serverStopped, t("blocks.servers.events.stopped.name"), "stop", t("blocks.servers.events.stopped.text"), t("blocks.servers.events.stopped.server"), t("blocks.servers.events.stopped.description")),
            event(TRIGGER_IDS.serverCrashed, t("blocks.servers.events.crashed.name"), "error", t("blocks.servers.events.crashed.text"), t("blocks.servers.events.crashed.server"), t("blocks.servers.events.crashed.description")),
        ],
        templates: templates(),
    };
}
