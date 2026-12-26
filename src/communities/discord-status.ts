import { discordOnline } from '../bots/discord-rest';

const CACHE_MS = 2 * 60 * 1000;

export type DiscordStatus = { online: number | null; inviteUrl: string | null };

const cache = new Map<string, { value: number | null; expiresAt: number }>();

async function online(guildId: string): Promise<number | null> {
  const cached = cache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const value = await discordOnline(guildId).catch(() => null);
  cache.set(guildId, { value, expiresAt: Date.now() + CACHE_MS });
  return value;
}

export async function discordStatus(
  guildId: string,
  inviteUrl: string | null,
): Promise<DiscordStatus> {
  return { online: await online(guildId), inviteUrl };
}
