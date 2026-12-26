import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AuthProvider } from '../../prisma/generated/client';
import { author, Author } from '../common/author';
import { PAGE_SIZE } from '../common/pagination';
import { isUniqueViolation } from '../common/prisma-errors';
import { isAdministrator } from '../communities/permissions';
import { PrismaService } from '../prisma.service';
import { blockedWith } from '../safety/blocks';
import { discordStatus } from '../communities/discord-status';
import { assertBotAccess } from './bot-access';
import {
  disconnectBot,
  disconnected,
  removeDiscordServer,
} from './bot-connections';
import { commands } from './commands';
import { inServerChannel, serverChannels } from './discord-channels';
import {
  createInvite,
  discordBotCanPost,
  discordBotToken,
  discordTextChannels,
  leaveDiscordServer,
} from './discord-rest';
import { ExpRuleDto, SaveExpDto } from './dto/save-exp.dto';
import { SaveShoutoutDto } from './dto/save-shoutout.dto';
import { ExpService } from './exp.service';
import { SHOUTOUT, ShoutoutService } from './shoutout.service';
import {
  subscribeToTwitchChat,
  twitchBotLogin,
  twitchBotModerates,
  twitchBotReady,
} from './twitch-api';

const labels: Record<AuthProvider, string> = {
  discord: 'Discord server',
  twitch: 'Twitch channel',
};
const DEFAULT_AMOUNT: Record<AuthProvider, number> = { discord: 5, twitch: 3 };

export type ExpMember = {
  key: string;
  name: string;
  platform: AuthProvider | null;
  exp: number;
  user: Author | null;
};

type ExpRow = {
  userId: number | null;
  platform: AuthProvider | null;
  accountId: string | null;
  name: string;
  exp: number;
};

export const MAX_PAGE = 10_000;

@Injectable()
export class BotService {
  private readonly logger = new Logger(BotService.name);

  constructor(
    private prisma: PrismaService,
    private exp: ExpService,
    private shoutouts: ShoutoutService,
  ) {}

  async find(userId: number, communityId: number) {
    await assertBotAccess(this.prisma, userId, communityId);
    const [bot, disabled, { enabled: shoutoutOn, ...shoutout }, rules] =
      await Promise.all([
        this.prisma.communityBot.findUnique({ where: { communityId } }),
        this.prisma.disabledCommand.findMany({ where: { communityId } }),
        this.shoutouts.settings(communityId),
        this.prisma.expRule.findMany({
          where: { communityId },
          orderBy: [{ platform: 'asc' }, { id: 'asc' }],
          select: {
            platform: true,
            channelId: true,
            channelName: true,
            amount: true,
            waitMinutes: true,
            enabled: true,
          },
        }),
      ]);
    const connected = {
      discord: Boolean(bot?.discordGuildId),
      twitch: Boolean(bot?.twitchUserId),
    };
    const isOn = (command: string, platform: AuthProvider) =>
      !disabled.some(
        (off) => off.name === command && off.platform === platform,
      );
    return {
      discord: connected.discord ? { name: bot!.discordGuildName } : null,
      twitch: connected.twitch ? { name: bot!.twitchLogin } : null,
      expEnabled: bot?.expEnabled ?? false,
      commands: [
        ...commands.map(({ name, description }) => ({
          name,
          description,
          twitch: isOn(name, 'twitch'),
          discord: isOn(name, 'discord'),
        })),
        { ...SHOUTOUT, twitch: shoutoutOn, discord: null },
      ],
      shoutout,
      rules: rules
        .filter(({ platform }) => connected[platform])
        .sort(
          (a, b) => Number(a.channelId !== '') - Number(b.channelId !== ''),
        ),
    };
  }

  async toggleCommand(
    userId: number,
    communityId: number,
    name: string,
    platform: AuthProvider,
    enabled: boolean,
  ) {
    await assertBotAccess(this.prisma, userId, communityId);
    if (name === SHOUTOUT.name && platform === 'twitch') {
      await this.shoutouts.save(communityId, { enabled });
      return;
    }
    if (!commands.some((command) => command.name === name)) {
      throw new NotFoundException('That command doesn’t exist');
    }
    const command = { communityId, platform, name };
    if (enabled) {
      await this.prisma.disabledCommand.deleteMany({ where: command });
      return;
    }
    await this.prisma.disabledCommand.upsert({
      where: { communityId_platform_name: command },
      create: command,
      update: {},
    });
  }

  async twitchModerator(userId: number, communityId: number) {
    await assertBotAccess(this.prisma, userId, communityId);
    const unknown = { isModerator: null, botLogin: null };
    const bot = await this.prisma.communityBot.findUnique({
      where: { communityId },
      select: { twitchUserId: true },
    });
    if (!bot?.twitchUserId || !twitchBotReady()) return unknown;
    try {
      const [isModerator, botLogin] = await Promise.all([
        twitchBotModerates(bot.twitchUserId),
        twitchBotLogin(),
      ]);
      return { isModerator, botLogin };
    } catch (error) {
      this.logger.warn(
        `Couldn’t check if the bot is a Twitch mod: ${(error as Error).message}`,
      );
      return unknown;
    }
  }

  async saveShoutout(
    userId: number,
    communityId: number,
    settings: SaveShoutoutDto,
  ) {
    await assertBotAccess(this.prisma, userId, communityId);
    await this.shoutouts.save(communityId, settings);
    return this.find(userId, communityId);
  }

  async commandIsOn(platform: AuthProvider, serverId: string, name: string) {
    const disabled = await this.prisma.disabledCommand.count({
      where: {
        platform,
        name,
        community: {
          bot:
            platform === 'discord'
              ? { discordGuildId: serverId }
              : { twitchUserId: serverId },
        },
      },
    });
    return disabled === 0;
  }

  async assertCanConnect(
    userId: number,
    communityId: number,
    platform: AuthProvider,
  ): Promise<string | null> {
    await assertBotAccess(this.prisma, userId, communityId);
    if (platform === 'discord' ? !discordBotToken() : !twitchBotReady()) {
      throw new ServiceUnavailableException(
        `The ${platform === 'discord' ? 'Discord' : 'Twitch'} bot isn’t set up yet`,
      );
    }
    const bot = await this.prisma.communityBot.findUnique({
      where: { communityId },
      select: { discordGuildId: true, twitchUserId: true },
    });
    if (platform === 'twitch') {
      if (bot?.twitchUserId) throw this.alreadyConnected(platform);
      return null;
    }
    return bot?.discordGuildId ?? null;
  }

  async discord(userId: number, communityId: number) {
    await assertBotAccess(this.prisma, userId, communityId);
    const bot = await this.prisma.communityBot.findUnique({
      where: { communityId },
    });
    if (!bot?.discordGuildId) return { server: null };

    const [status, canPost] = await Promise.all([
      discordStatus(this.prisma, bot.discordGuildId, bot),
      discordBotCanPost(bot.discordGuildId).catch(() => true),
    ]);
    return {
      server: {
        name: bot.discordGuildName,
        needsPermissions: !canPost,
        inviteChannelId: bot.discordInviteChannelId,
        ...status,
      },
    };
  }

  async setInvite(userId: number, communityId: number, channelId: string) {
    await assertBotAccess(this.prisma, userId, communityId);
    const { result: inviteUrl } = await inServerChannel(
      this.prisma,
      communityId,
      channelId,
      createInvite,
    );
    await this.prisma.communityBot.update({
      where: { communityId },
      data: {
        discordInviteChannelId: channelId,
        discordInviteUrl: inviteUrl,
      },
    });
    return { inviteUrl, inviteChannelId: channelId };
  }

  async removeInvite(userId: number, communityId: number) {
    await assertBotAccess(this.prisma, userId, communityId);
    await this.prisma.communityBot.updateMany({
      where: { communityId },
      data: { discordInviteChannelId: null, discordInviteUrl: null },
    });
  }

  async connectDiscord(
    userId: number,
    communityId: number,
    guild: { id: string; name: string },
  ) {
    await assertBotAccess(this.prisma, userId, communityId);
    try {
      await this.claim(communityId, 'discord', {
        discordGuildId: guild.id,
        discordGuildName: guild.name,
      });
    } catch (error) {
      const used = await this.prisma.communityBot.count({
        where: { discordGuildId: guild.id },
      });
      if (used === 0) await leaveDiscordServer(guild.id).catch(() => {});
      throw error;
    }
    await this.dropMissingChannels(communityId, guild.id);
    this.exp.forget();
  }

  async connectTwitch(
    userId: number,
    communityId: number,
    channel: { id: string; login: string },
  ) {
    await assertBotAccess(this.prisma, userId, communityId);
    await this.claim(communityId, 'twitch', {
      twitchUserId: channel.id,
      twitchLogin: channel.login,
    });
    try {
      const twitchSubscriptionId = await subscribeToTwitchChat(channel.id);
      await this.prisma.communityBot.update({
        where: { communityId },
        data: { twitchSubscriptionId },
      });
    } catch (error) {
      this.logger.warn(
        `Couldn’t listen to Twitch chat: ${(error as Error).message}`,
      );
      await this.prisma.communityBot.updateMany({
        where: { communityId, twitchUserId: channel.id },
        data: disconnected.twitch,
      });
      throw new BadGatewayException(
        'Twitch didn’t let the bot join your chat. Please try again',
      );
    }
    await this.prisma.community.update({
      where: { id: communityId },
      data: { twitchUserId: channel.id, twitchLogin: channel.login },
    });
    this.exp.forget();
  }

  async disconnect(
    userId: number,
    communityId: number,
    platform: AuthProvider,
  ) {
    await assertBotAccess(this.prisma, userId, communityId);
    await disconnectBot(this.prisma, communityId, platform);
    this.exp.forget();
  }

  async removedFromDiscord(guildIds: string[]) {
    if (guildIds.length === 0) return;
    const bots = await this.prisma.communityBot.findMany({
      where: { discordGuildId: { in: guildIds } },
      select: { communityId: true },
    });
    if (bots.length === 0) return;
    await removeDiscordServer(
      this.prisma,
      bots.map(({ communityId }) => communityId),
      guildIds,
    );
    this.exp.forget();
  }

  async removedFromTwitch(subscriptionId: string) {
    await this.prisma.communityBot.updateMany({
      where: { twitchSubscriptionId: subscriptionId },
      data: disconnected.twitch,
    });
    this.exp.forget();
  }

  async connectedGuilds() {
    const bots = await this.prisma.communityBot.findMany({
      where: { discordGuildId: { not: null } },
      select: { discordGuildId: true },
    });
    return bots.map(({ discordGuildId }) => discordGuildId!);
  }

  async channels(userId: number, communityId: number) {
    await assertBotAccess(this.prisma, userId, communityId);
    const bot = await this.prisma.communityBot.findUnique({
      where: { communityId },
      select: { discordGuildId: true },
    });
    if (!bot?.discordGuildId) {
      throw new NotFoundException('Connect a Discord server first');
    }
    return serverChannels(bot.discordGuildId);
  }

  async saveExp(
    userId: number,
    communityId: number,
    { enabled, rules }: SaveExpDto,
  ) {
    await assertBotAccess(this.prisma, userId, communityId);
    const [bot, saved] = await Promise.all([
      this.prisma.communityBot.findUnique({ where: { communityId } }),
      this.prisma.expRule.findMany({
        where: { communityId, platform: 'discord', channelId: { not: '' } },
        select: { channelId: true, channelName: true },
      }),
    ]);
    const connected = {
      discord: Boolean(bot?.discordGuildId),
      twitch: Boolean(bot?.twitchUserId),
    };
    this.checkRules(rules, connected);

    const names = new Map(
      saved.map(({ channelId, channelName }) => [channelId, channelName]),
    );
    const custom = rules.filter(({ channelId }) => channelId !== '');
    if (custom.some(({ channelId }) => !names.has(channelId))) {
      for (const { id, name } of await serverChannels(bot!.discordGuildId!)) {
        names.set(id, name);
      }
      if (custom.some(({ channelId }) => !names.has(channelId))) {
        throw new BadRequestException(
          'Pick a channel from your Discord server that the bot can see',
        );
      }
    }

    await this.prisma.$transaction([
      this.prisma.communityBot.update({
        where: { communityId },
        data: { expEnabled: enabled },
      }),
      ...(connected.discord
        ? [
            this.prisma.expRule.deleteMany({
              where: {
                communityId,
                platform: 'discord',
                channelId: {
                  notIn: ['', ...custom.map(({ channelId }) => channelId)],
                },
              },
            }),
          ]
        : []),
      ...rules.map(({ platform, channelId, ...settings }) =>
        this.prisma.expRule.upsert({
          where: {
            communityId_platform_channelId: {
              communityId,
              platform,
              channelId,
            },
          },
          create: {
            communityId,
            platform,
            channelId,
            channelName: names.get(channelId) ?? null,
            amount: settings.amount,
            waitMinutes: settings.waitMinutes,
            enabled: settings.enabled,
          },
          update: {
            amount: settings.amount,
            waitMinutes: settings.waitMinutes,
            enabled: settings.enabled,
          },
        }),
      ),
    ]);
    this.exp.forget();
    return this.find(userId, communityId);
  }

  async members(userId: number, communityId: number, page: number) {
    await assertBotAccess(this.prisma, userId, communityId);
    return this.topMembers(communityId, page);
  }

  async leaderboard(userId: number, communityId: number, page: number) {
    const [blocked, hiding] = await Promise.all([
      blockedWith(this.prisma, userId),
      this.prisma.membership.findMany({
        where: {
          communityId,
          showChatActivity: false,
          userId: { not: userId },
        },
        select: { userId: true },
      }),
    ]);
    return this.topMembers(communityId, page, [
      ...blocked,
      ...hiding.map((member) => member.userId),
    ]);
  }

  private async topMembers(
    communityId: number,
    page: number,
    hidden: number[] = [],
  ): Promise<{ items: ExpMember[]; nextPage: number | null }> {
    const rows = await this.prisma.$queryRaw<ExpRow[]>`
      WITH people AS (
        SELECT m."userId", e."exp", e."name", e."platform"::text AS platform,
          CASE WHEN m."userId" IS NULL THEN e."platform"::text END AS outside,
          CASE WHEN m."userId" IS NULL THEN e."accountId" END AS account
        FROM "MemberExp" e
        LEFT JOIN "OAuthAccount" a
          ON a."provider" = e."platform"
          AND a."providerAccountId" = e."accountId"
        LEFT JOIN "Membership" m
          ON m."userId" = a."userId" AND m."communityId" = e."communityId"
        WHERE e."communityId" = ${communityId}
          AND (a."userId" IS NULL OR a."userId" <> ALL(${hidden}::int[]))
      )
      SELECT "userId", outside AS platform, account AS "accountId",
        max("name") AS name, sum("exp")::float8 AS exp
      FROM people
      GROUP BY "userId", outside, account
      ORDER BY exp DESC, "userId", outside, account
      LIMIT ${PAGE_SIZE + 1} OFFSET ${(page - 1) * PAGE_SIZE}
    `;
    const items = rows.slice(0, PAGE_SIZE);
    const users = await this.prisma.user.findMany({
      where: {
        id: {
          in: items.map((row) => row.userId).filter((id) => id !== null),
        },
      },
      ...author,
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    return {
      items: items.map((row) => ({
        key: row.userId
          ? `user:${row.userId}`
          : `${row.platform}:${row.accountId}`,
        name: row.name,
        platform: row.platform,
        exp: row.exp,
        user: row.userId ? (byId.get(row.userId) ?? null) : null,
      })),
      nextPage: rows.length > PAGE_SIZE ? page + 1 : null,
    };
  }

  async accessList(userId: number, communityId: number) {
    const ownerId = await this.requireOwner(userId, communityId);
    const memberships = await this.prisma.membership.findMany({
      where: {
        communityId,
        userId: { not: ownerId },
        roles: { some: {} },
      },
      orderBy: { joinedAt: 'asc' },
      select: {
        user: author,
        roles: { select: { role: { select: { permissions: true } } } },
        botAccess: { select: { userId: true } },
      },
    });
    return memberships
      .filter(({ roles }) =>
        roles.some(({ role }) => isAdministrator(role.permissions)),
      )
      .map(({ user, botAccess }) => ({
        ...user,
        allowed: botAccess !== null,
      }));
  }

  async allow(userId: number, communityId: number, adminId: number) {
    const admins = await this.accessList(userId, communityId);
    if (!admins.some(({ id }) => id === adminId)) {
      throw new NotFoundException('Only this community’s admins can be added');
    }
    await this.prisma.botAccess.upsert({
      where: { userId_communityId: { userId: adminId, communityId } },
      create: { userId: adminId, communityId },
      update: {},
    });
  }

  async disallow(userId: number, communityId: number, adminId: number) {
    await this.requireOwner(userId, communityId);
    await this.prisma.botAccess.deleteMany({
      where: { userId: adminId, communityId },
    });
  }

  private async requireOwner(userId: number, communityId: number) {
    const community = await this.prisma.community.findUnique({
      where: { id: communityId },
      select: { ownerId: true },
    });
    if (community?.ownerId !== userId) {
      throw new ForbiddenException('Only the owner can do this');
    }
    return community.ownerId;
  }

  private async claim(
    communityId: number,
    platform: AuthProvider,
    data: {
      discordGuildId?: string;
      discordGuildName?: string;
      twitchUserId?: string;
      twitchLogin?: string;
    },
  ) {
    await this.prisma.communityBot.upsert({
      where: { communityId },
      create: { communityId },
      update: {},
    });
    try {
      const { count } = await this.prisma.communityBot.updateMany({
        where: {
          communityId,
          ...(platform === 'discord'
            ? {
                OR: [
                  { discordGuildId: null },
                  { discordGuildId: data.discordGuildId },
                ],
              }
            : { twitchUserId: null }),
        },
        data,
      });
      if (count === 0) throw this.alreadyConnected(platform);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      throw new ConflictException(
        `Another community already uses this ${labels[platform]}`,
      );
    }
    await this.prisma.expRule.upsert({
      where: {
        communityId_platform_channelId: {
          communityId,
          platform,
          channelId: '',
        },
      },
      create: { communityId, platform, amount: DEFAULT_AMOUNT[platform] },
      update: {},
    });
  }

  private alreadyConnected(platform: AuthProvider) {
    return new ConflictException(
      `This community already has a ${labels[platform]}. Disconnect it first`,
    );
  }

  private async dropMissingChannels(communityId: number, guildId: string) {
    const custom = {
      communityId,
      platform: 'discord' as const,
      channelId: { not: '' },
    };
    if ((await this.prisma.expRule.count({ where: custom })) === 0) return;
    try {
      const channels = await discordTextChannels(guildId);
      await this.prisma.expRule.deleteMany({
        where: {
          ...custom,
          channelId: { notIn: ['', ...channels.map(({ id }) => id)] },
        },
      });
    } catch (error) {
      this.logger.warn(
        `Couldn’t check Discord channels: ${(error as Error).message}`,
      );
    }
  }

  private checkRules(
    rules: ExpRuleDto[],
    connected: Record<AuthProvider, boolean>,
  ) {
    if (!connected.discord && !connected.twitch) {
      throw new BadRequestException('Connect Discord or Twitch first');
    }
    const keys = new Set(
      rules.map(({ platform, channelId }) => `${platform}:${channelId}`),
    );
    if (keys.size !== rules.length) {
      throw new BadRequestException('Each channel can only have one amount');
    }
    if (rules.some(({ platform }) => !connected[platform])) {
      throw new BadRequestException('Connect Discord or Twitch first');
    }
    if (
      rules.some(
        ({ platform, channelId }) => platform === 'twitch' && channelId !== '',
      )
    ) {
      throw new BadRequestException(
        'Only Discord channels can have a custom amount',
      );
    }
  }
}
