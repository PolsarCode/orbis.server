import { Injectable } from '@nestjs/common';
import { AuthProvider } from '../../prisma/generated/client';
import { webUrl } from '../common/web-url';
import { PrismaService } from '../prisma.service';
import { isSuspended } from '../users/suspension';
import { commandCard, DiscordMessage, ListedCommand } from './command-card';
import { commands } from './commands';

const labels: Record<AuthProvider, string> = {
  discord: 'Discord',
  twitch: 'Twitch',
};

export type CommandSender = {
  platform: AuthProvider;
  serverId: string | null;
  accountId: string;
};

const communitySelect = {
  id: true,
  isPublic: true,
  bot: { select: { discordGuildId: true, twitchUserId: true } },
  disabledCommands: { select: { platform: true, name: true } },
} as const;

type CommandCommunity = {
  id: number;
  isPublic: boolean;
  bot: { discordGuildId: string | null; twitchUserId: string | null } | null;
  disabledCommands: { platform: AuthProvider; name: string }[];
};

@Injectable()
export class CommandService {
  constructor(private prisma: PrismaService) {}

  async run(name: string, sender: CommandSender): Promise<DiscordMessage> {
    switch (name) {
      case 'profile':
        return { content: await this.profile(sender) };
      case 'commands':
        return sender.platform === 'discord'
          ? this.card(sender.serverId, 1)
          : { content: await this.twitchList(sender.serverId) };
      default:
        return { content: '🏓 Pong!' };
    }
  }

  async card(guildId: string | null, page: number): Promise<DiscordMessage> {
    const community = await this.community('discord', guildId);
    if (!community) {
      return commandCard(
        commands.map((command) => ({
          ...command,
          twitch: true,
          discord: true,
        })),
        page,
      );
    }
    return commandCard(
      this.available(community),
      page,
      community.isPublic ? this.listUrl(community.id) : undefined,
    );
  }

  async list(communityId: number): Promise<ListedCommand[]> {
    const community = await this.prisma.community.findUnique({
      where: { id: communityId },
      select: communitySelect,
    });
    return community ? this.available(community) : [];
  }

  private async twitchList(channelId: string | null) {
    const community = await this.community('twitch', channelId);
    if (community?.isPublic) {
      return `Here’s everything I can do: ${this.listUrl(community.id)}`;
    }
    const names = (community ? this.available(community) : [])
      .filter(({ twitch }) => twitch)
      .map(({ name }) => `!${name}`);
    return `Here’s everything I can do: ${names.join(', ')}`;
  }

  private async profile({ platform, accountId }: CommandSender) {
    const account = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerAccountId: {
          provider: platform,
          providerAccountId: accountId,
        },
      },
      select: {
        user: {
          select: {
            username: true,
            suspendedAt: true,
            suspendedUntil: true,
            deleteAt: true,
          },
        },
      },
    });
    if (!account || isSuspended(account.user) || account.user.deleteAt) {
      return `Connect your ${labels[platform]} account to Orbis first, then try again: ${webUrl()}/settings?tab=connections`;
    }
    const { username } = account.user;
    return `${username} is on Orbis: ${webUrl()}/users/${encodeURIComponent(username)}`;
  }

  private listUrl(communityId: number) {
    return `${webUrl()}/communities/${communityId}?commands=1`;
  }

  private community(
    platform: AuthProvider,
    serverId: string | null,
  ): Promise<CommandCommunity | null> {
    if (!serverId) return Promise.resolve(null);
    return this.prisma.community.findFirst({
      where: {
        bot:
          platform === 'discord'
            ? { discordGuildId: serverId }
            : { twitchUserId: serverId },
      },
      select: communitySelect,
    });
  }

  private available({
    bot,
    disabledCommands,
  }: CommandCommunity): ListedCommand[] {
    const connected = {
      discord: Boolean(bot?.discordGuildId),
      twitch: Boolean(bot?.twitchUserId),
    };
    const isOn = (name: string, platform: AuthProvider) =>
      connected[platform] &&
      !disabledCommands.some(
        (off) => off.name === name && off.platform === platform,
      );
    return commands
      .map((command) => ({
        ...command,
        twitch: isOn(command.name, 'twitch'),
        discord: isOn(command.name, 'discord'),
      }))
      .filter(({ twitch, discord }) => twitch || discord);
  }
}
