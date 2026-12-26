import {
  BadGatewayException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import {
  channelProblem,
  createChannelWebhook,
  DiscordTextChannel,
  discordTextChannels,
} from './discord-rest';

export async function serverChannels(
  guildId: string,
): Promise<DiscordTextChannel[]> {
  try {
    return await discordTextChannels(guildId);
  } catch {
    throw new BadGatewayException(
      'Couldn’t get your Discord channels. Please try again',
    );
  }
}

export async function inServerChannel<T>(
  prisma: PrismaService,
  communityId: number,
  channelId: string,
  action: (channelId: string) => Promise<T>,
) {
  const bot = await prisma.communityBot.findUnique({
    where: { communityId },
    select: { discordGuildId: true, discordGuildName: true },
  });
  if (!bot?.discordGuildId) {
    throw new NotFoundException('Connect a Discord server first');
  }
  const channels = await serverChannels(bot.discordGuildId);
  if (!channels.some(({ id }) => id === channelId)) {
    throw new BadRequestException('Pick a channel from your Discord server');
  }
  try {
    return { result: await action(channelId), guildName: bot.discordGuildName };
  } catch (error) {
    throw new BadRequestException(channelProblem(error));
  }
}

export async function addChannelWebhook(
  prisma: PrismaService,
  communityId: number,
  channelId: string,
) {
  const { result: webhook, guildName } = await inServerChannel(
    prisma,
    communityId,
    channelId,
    createChannelWebhook,
  );
  return { webhook, guildName };
}
