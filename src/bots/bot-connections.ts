import { Logger } from '@nestjs/common';
import { AuthProvider } from '../../prisma/generated/client';
import { PrismaService } from '../prisma.service';
import { deleteWebhook } from '../discord-channel/discord-webhook';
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
  discord: {
    discordGuildId: null,
    discordGuildName: null,
    discordInviteChannelId: null,
    discordInviteUrl: null,
  },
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

export async function removeDiscordServer(
  prisma: PrismaService,
  communityIds: number[],
  guildIds: string[],
) {
  const channels = {
    communityId: { in: communityIds },
    guildId: { in: guildIds },
  };
  const select = { webhookId: true, webhookToken: true } as const;
  const [feeds, charts] = await Promise.all([
    prisma.discordChannel.findMany({ where: channels, select }),
    prisma.discordChartChannel.findMany({ where: channels, select }),
  ]);
  await prisma.$transaction([
    prisma.discordChannel.deleteMany({ where: channels }),
    prisma.discordChartChannel.deleteMany({ where: channels }),
    prisma.communityBot.updateMany({
      where: {
        communityId: { in: communityIds },
        discordGuildId: { in: guildIds },
      },
      data: disconnected.discord,
    }),
  ]);
  await Promise.all(
    [...feeds, ...charts].map(({ webhookId, webhookToken }) =>
      deleteWebhook({ id: webhookId, token: webhookToken }).catch(
        (error: Error) =>
          logger.warn(`Couldn’t remove a Discord webhook: ${error.message}`),
      ),
    ),
  );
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
  if (platform === 'twitch') {
    await prisma.communityBot.update({
      where: { communityId },
      data: disconnected.twitch,
    });
  } else if (bot.discordGuildId) {
    await removeDiscordServer(prisma, [communityId], [bot.discordGuildId]);
  }
  await releaseBot(bot, platform);
}
