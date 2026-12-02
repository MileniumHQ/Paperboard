// Each platform's logo: a banner for its card in New bot, and a mark that
// says which platform a bot is on.
import type { Platform } from "../platforms";
import discordBanner from "../assets/platforms/discord.svg";
import discordMark from "../assets/platforms/discord-mark.svg";
import telegramBanner from "../assets/platforms/telegram.svg";
import telegramMark from "../assets/platforms/telegram-mark.svg";
import slackBanner from "../assets/platforms/slack.svg";
import slackMark from "../assets/platforms/slack-mark.svg";

export const PLATFORM_ART: Record<Platform, { banner: string; mark: string }> = {
    discord: { banner: discordBanner, mark: discordMark },
    telegram: { banner: telegramBanner, mark: telegramMark },
    slack: { banner: slackBanner, mark: slackMark },
};
