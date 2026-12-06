import { For } from "solid-js";
import { withBase } from "../../utils/base";

// A chat in the style of a Discord channel (learn.css, .bot-chat): Ash asks
// a Bot Creator bot who is on the server with a slash command, and the bot
// answers with them. Ash's picture is Ash's own model, drawn by the worlds'
// renderer (learn/world/stills.ts).

const ONLINE = ["Kat", "Cam", "Pxl", "Lucas"];

export function BotChat() {
    return (
        <div class="bot-chat" role="img" aria-label="Ash asks the server's Discord bot who is online with /players, and it answers: 4 of 20, Kat, Cam, Pxl and Lucas">
            <div class="bot-chat-channel" aria-hidden="true">
                <span class="bot-chat-hash">#</span> smp-chat
            </div>
            <div class="bot-chat-log" aria-hidden="true">
                <div class="bot-chat-message is-reply">
                    <div class="bot-chat-used">
                        <img class="bot-chat-portrait" src={withBase("/renders/world-ash.png")} alt="" width="16" height="16" />
                        <span>
                            <b>Ash</b> used <span class="bot-chat-command">/players</span>
                        </span>
                    </div>
                    <img class="bot-chat-avatar" src={withBase("/pictures/discord-bot.png")} alt="" width="40" height="40" />
                    <div class="bot-chat-body">
                        <div class="bot-chat-author">
                            SMP Bot <span class="bot-chat-tag">APP</span> <span class="bot-chat-time">Today at 4:20 PM</span>
                        </div>
                        <div class="bot-chat-embed">
                            <div class="bot-chat-embed-title">Block Builders SMP</div>
                            <div class="bot-chat-embed-count">
                                <b>4</b> of 20 players online
                            </div>
                            <div class="bot-chat-embed-players">
                                <For each={ONLINE}>{(name) => <span>{name}</span>}</For>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <div class="bot-chat-input" aria-hidden="true">
                Message #smp-chat
            </div>
        </div>
    );
}
