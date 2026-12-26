import { DiscordAPIError, REST, RESTOptions } from '@discordjs/rest';
import { OAUTH_TIMEOUT_MS } from '../auth/oauth/oauth-providers';
import { IncomingWebhook } from '../discord-channel/discord-webhook';
import { DiscordMessage } from './command-card';
import { commands } from './commands';

const ADMINISTRATOR = BigInt(0x8);
const CREATE_INVITE = BigInt(0x1);
const VIEW_CHANNELS = BigInt(0x400);
const MANAGE_WEBHOOKS = BigInt(0x20000000);
const BOT_PERMISSIONS = CREATE_INVITE | VIEW_CHANNELS | MANAGE_WEBHOOKS;
const SEND_MESSAGES = BigInt(0x800);
const EMBED_LINKS = BigInt(0x4000);
const READ_MESSAGE_HISTORY = BigInt(0x10000);
const SEND_MESSAGES_IN_THREADS = BigInt(0x4000000000);
export const BOT_PERMISSIONS_PARAM = String(
  BOT_PERMISSIONS |
    SEND_MESSAGES |
    EMBED_LINKS |
    READ_MESSAGE_HISTORY |
    SEND_MESSAGES_IN_THREADS,
);

const MESSAGE_CONTENT_FLAGS = (1 << 18) | (1 << 19);

const STATUS_TIMEOUT_MS = 3000;
const UNKNOWN_CHANNEL = 10003;
const UNKNOWN_INVITE = 10006;
const TOO_MANY_WEBHOOKS = 30007;
const MISSING_ACCESS = 50001;
const MISSING_PERMISSIONS = 50013;

const MESSAGE_CHANNEL_TYPES = [0, 2, 5, 15, 16];

export type DiscordTextChannel = { id: string; name: string };

export function discordBotToken() {
  return process.env.DISCORD_BOT_TOKEN || null;
}

export function discordRest(options: Partial<RESTOptions> = {}) {
  const token = discordBotToken();
  if (!token) throw new Error('The Discord bot isn’t set up');
  return new REST({ timeout: OAUTH_TIMEOUT_MS, ...options }).setToken(token);
}

export async function registerDiscordCommands(applicationId: string) {
  await discordRest().put(`/applications/${applicationId}/commands`, {
    body: commands.map(({ name, description }) => ({ name, description })),
  });
}

export async function discordBotReadsText(): Promise<boolean> {
  const { flags = 0 } = (await discordRest().get('/applications/@me')) as {
    flags?: number;
  };
  return (flags & MESSAGE_CONTENT_FLAGS) !== 0;
}

export async function replyInDiscord(
  channelId: string,
  messageId: string,
  message: DiscordMessage,
) {
  await discordRest().post(`/channels/${channelId}/messages`, {
    body: {
      ...message,
      message_reference: { message_id: messageId, fail_if_not_exists: false },
      allowed_mentions: { parse: [], replied_user: true },
    },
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

export async function discordOnline(guildId: string): Promise<number | null> {
  const guild = (await discordRest({
    timeout: STATUS_TIMEOUT_MS,
    retries: 0,
  }).get(`/guilds/${guildId}`, {
    query: new URLSearchParams({ with_counts: 'true' }),
  })) as { approximate_presence_count?: number };
  return guild.approximate_presence_count ?? null;
}

export async function discordBotCanPost(guildId: string): Promise<boolean> {
  const guilds = (await discordRest({
    timeout: STATUS_TIMEOUT_MS,
    retries: 0,
  }).get('/users/@me/guilds', {
    query: new URLSearchParams({
      after: String(BigInt(guildId) - BigInt(1)),
      limit: '1',
    }),
  })) as { id: string; permissions: string }[];
  const guild = guilds.find(({ id }) => id === guildId);
  if (!guild) return false;
  const permissions = BigInt(guild.permissions);
  return (
    (permissions & ADMINISTRATOR) !== BigInt(0) ||
    (permissions & BOT_PERMISSIONS) === BOT_PERMISSIONS
  );
}

export async function createChannelWebhook(
  channelId: string,
): Promise<IncomingWebhook> {
  const webhook = (await discordRest().post(`/channels/${channelId}/webhooks`, {
    body: { name: 'Orbis' },
  })) as { id: string; token: string; guild_id: string; channel_id: string };
  return {
    id: webhook.id,
    token: webhook.token,
    guildId: webhook.guild_id,
    channelId: webhook.channel_id,
  };
}

export async function createInvite(channelId: string): Promise<string> {
  const { code } = (await discordRest().post(`/channels/${channelId}/invites`, {
    body: { max_age: 0, max_uses: 0 },
  })) as { code: string };
  return `https://discord.gg/${code}`;
}

export async function inviteExists(inviteUrl: string): Promise<boolean> {
  const code = inviteUrl.split('/').pop();
  try {
    await discordRest({ timeout: STATUS_TIMEOUT_MS, retries: 0 }).get(
      `/invites/${code}`,
    );
    return true;
  } catch (error) {
    if (error instanceof DiscordAPIError && error.code === UNKNOWN_INVITE) {
      return false;
    }
    throw error;
  }
}

export function channelProblem(error: unknown): string {
  switch (error instanceof DiscordAPIError ? error.code : null) {
    case UNKNOWN_CHANNEL:
      return 'That channel was deleted in Discord. Pick another one';
    case TOO_MANY_WEBHOOKS:
      return 'That channel has too many webhooks. Remove one in Discord or pick another channel';
    case MISSING_ACCESS:
      return 'Orbis can’t see that channel. Give the Orbis bot access to it in Discord, or pick another one';
    case MISSING_PERMISSIONS:
      return 'Orbis isn’t allowed to do that in this channel. Check the Orbis bot’s permissions for it in Discord, or pick another one';
    default:
      return 'Discord didn’t accept that channel. Please try again';
  }
}
