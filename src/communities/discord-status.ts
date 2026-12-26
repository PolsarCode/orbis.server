import {
  createInvite,
  discordOnline,
  inviteExists,
} from '../bots/discord-rest';
import { MINUTE } from '../common/throttle';
import { PrismaService } from '../prisma.service';

const CACHE_MS = 2 * MINUTE;
const INVITE_CACHE_MS = 10 * MINUTE;

export type DiscordStatus = { online: number | null; inviteUrl: string | null };

type SavedInvite = {
  communityId: number;
  discordInviteChannelId: string | null;
  discordInviteUrl: string | null;
};

const invites = new Map<
  number,
  { saved: string; working: Promise<string | null>; expiresAt: number }
>();
const cache = new Map<string, { value: number | null; expiresAt: number }>();

async function online(guildId: string): Promise<number | null> {
  const cached = cache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const value = await discordOnline(guildId).catch(() => null);
  cache.set(guildId, { value, expiresAt: Date.now() + CACHE_MS });
  return value;
}

async function replaceIfDeleted(
  prisma: PrismaService,
  communityId: number,
  channelId: string,
  url: string,
): Promise<string | null> {
  if (await inviteExists(url).catch(() => true)) return url;
  try {
    const replacement = await createInvite(channelId);
    await prisma.communityBot.updateMany({
      where: {
        communityId,
        discordInviteChannelId: channelId,
        discordInviteUrl: url,
      },
      data: { discordInviteUrl: replacement },
    });
    return replacement;
  } catch {
    return null;
  }
}

function workingInvite(
  prisma: PrismaService,
  {
    communityId,
    discordInviteChannelId: channelId,
    discordInviteUrl: saved,
  }: SavedInvite,
) {
  if (!saved || !channelId) return null;
  const known = invites.get(communityId);
  if (known?.saved === saved && known.expiresAt > Date.now()) {
    return known.working;
  }
  const working = replaceIfDeleted(prisma, communityId, channelId, saved);
  invites.set(communityId, {
    saved,
    working,
    expiresAt: Date.now() + INVITE_CACHE_MS,
  });
  return working;
}

export async function discordStatus(
  prisma: PrismaService,
  guildId: string,
  invite: SavedInvite,
): Promise<DiscordStatus> {
  const [count, inviteUrl] = await Promise.all([
    online(guildId),
    workingInvite(prisma, invite),
  ]);
  return { online: count, inviteUrl };
}
