import { REST } from '@discordjs/rest';
import { OAUTH_TIMEOUT_MS } from '../auth/oauth/oauth-providers';
import { commands } from './commands';

const MESSAGE_CHANNEL_TYPES = [0, 2, 5, 15, 16];

export type DiscordTextChannel = { id: string; name: string };

export function discordBotToken() {
  return process.env.DISCORD_BOT_TOKEN || null;
}

export function discordRest() {
  const token = discordBotToken();
  if (!token) throw new Error('The Discord bot isn’t set up');
  return new REST({ timeout: OAUTH_TIMEOUT_MS }).setToken(token);
}

export async function registerDiscordCommands(applicationId: string) {
  await discordRest().put(`/applications/${applicationId}/commands`, {
    body: commands.map(({ name, description }) => ({ name, description })),
  });
}

export async function leaveDiscordServer(guildId: string) {
  await discordRest().delete(`/users/@me/guilds/${guildId}`);
}

export async function discordTextChannels(
  guildId: string,
): Promise<DiscordTextChannel[]> {
  const channels = (await discordRest().get(`/guilds/${guildId}/channels`)) as {
    id: string;
    name: string;
    type: number;
    position: number;
  }[];
  return channels
    .filter(({ type }) => MESSAGE_CHANNEL_TYPES.includes(type))
    .sort((a, b) => a.position - b.position)
    .map(({ id, name }) => ({ id, name }));
}
