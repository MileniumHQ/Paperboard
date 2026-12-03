// Each platform's official logo, unaltered apart from the room around it
// (square, so it neither stretches in a card's icon nor clips in a round
// avatar): the card icon in New bot, and a bot's picture until it has its own.
import type { Platform } from "../platforms";
import discord from "../assets/platforms/discord.svg";
import telegram from "../assets/platforms/telegram.svg";
import slack from "../assets/platforms/slack.svg";

export const PLATFORM_LOGO: Record<Platform, string> = { discord, telegram, slack };
