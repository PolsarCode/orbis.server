import { Logger } from '@nestjs/common';
import { AuthProvider } from '../../prisma/generated/client';
import { PrismaService } from '../prisma.service';
import { leaveDiscordServer } from './discord-rest';
import { unsubscribeFromTwitchChat } from './twitch-api';

const logger = new Logger('BotConnections');

export const connectionSelect = {
  discordGuildId: true,
  twitchUserId: true,
  twitchSubscriptionId: true,
} as const;

export type BotConnection = {
  discordGuildId: string | null;
  twitchUserId: string | null;
  twitchSubscriptionId: string | null;
};

export const disconnected = {
  discord: { discordGuildId: null, discordGuildName: null },
  twitch: {
    twitchUserId: null,
    twitchLogin: null,
    twitchSubscriptionId: null,
  },
} as const;

export async function releaseBot(
  { discordGuildId, twitchSubscriptionId }: BotConnection,
  platform: AuthProvider,
) {
  try {
    if (platform === 'discord' && discordGuildId) {
      await leaveDiscordServer(discordGuildId);
    }
    if (platform === 'twitch' && twitchSubscriptionId) {
      await unsubscribeFromTwitchChat(twitchSubscriptionId);
    }
  } catch (error) {
    logger.warn(`Couldn’t leave ${platform}: ${(error as Error).message}`);
  }
}

export async function disconnectBot(
  prisma: PrismaService,
  communityId: number,
  platform: AuthProvider,
) {
  const bot = await prisma.communityBot.findUnique({
    where: { communityId },
    select: connectionSelect,
  });
  if (!bot) return;
  await prisma.communityBot.update({
    where: { communityId },
    data: disconnected[platform],
  });
  await releaseBot(bot, platform);
}
