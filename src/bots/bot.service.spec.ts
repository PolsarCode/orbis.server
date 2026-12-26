import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Prisma } from '../../prisma/generated/client';
import { ADMINISTRATOR } from '../communities/permissions';
import { PrismaService } from '../prisma.service';
import { BotService } from './bot.service';
import { deleteWebhook } from '../discord-channel/discord-webhook';
import {
  createInvite,
  discordBotCanPost,
  discordTextChannels,
  leaveDiscordServer,
} from './discord-rest';
import { SaveExpDto } from './dto/save-exp.dto';
import { ExpService } from './exp.service';
import { ShoutoutService } from './shoutout.service';
import {
  subscribeToTwitchChat,
  twitchBotModerates,
  unsubscribeFromTwitchChat,
} from './twitch-api';

jest.mock('../discord-channel/discord-webhook', () => ({
  deleteWebhook: jest.fn(() => Promise.resolve()),
}));
jest.mock('../communities/discord-status', () => ({
  discordStatus: jest.fn(() =>
    Promise.resolve({ online: 40, inviteUrl: null }),
  ),
}));
jest.mock('./discord-rest', () => ({
  discordBotToken: () => 'token',
  discordBotCanPost: jest.fn(),
  createInvite: jest.fn(),
  channelProblem: () => 'Problem',
  discordTextChannels: jest.fn(),
  leaveDiscordServer: jest.fn(() => Promise.resolve()),
}));
jest.mock('./twitch-api', () => ({
  twitchBotReady: () => true,
  twitchBotLogin: () => Promise.resolve('orbisbot'),
  twitchBotModerates: jest.fn(),
  subscribeToTwitchChat: jest.fn(),
  unsubscribeFromTwitchChat: jest.fn(() => Promise.resolve()),
}));

const OWNER = 1;
const USER = 2;
const COMMUNITY = 3;
const adminRole = [{ role: { permissions: ADMINISTRATOR } }];

describe('BotService', () => {
  const prisma = {
    membership: { findUnique: jest.fn(), findMany: jest.fn() },
    block: { findMany: jest.fn() },
    user: { findMany: jest.fn() },
    $queryRaw: jest.fn(),
    community: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    discordChannel: { findMany: jest.fn(), deleteMany: jest.fn() },
    discordChartChannel: { findMany: jest.fn(), deleteMany: jest.fn() },
    communityBot: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    expRule: {
      findMany: jest.fn(),
      count: jest.fn(),
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    },
    botAccess: { upsert: jest.fn(), deleteMany: jest.fn() },
    disabledCommand: {
      findMany: jest.fn(),
      count: jest.fn(),
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    },
    $transaction: jest.fn((operations: unknown[]) => Promise.all(operations)),
  };
  const exp = { forget: jest.fn() };
  const shoutout = {
    message: 'Hi {name}',
    audience: 'affiliate' as const,
    cooldownHours: 12,
    skip: [],
  };
  const shoutouts = { settings: jest.fn(), save: jest.fn() };
  const service = new BotService(
    prisma as unknown as PrismaService,
    exp as unknown as ExpService,
    shoutouts as unknown as ShoutoutService,
  );
  const connected = {
    discordGuildId: '9',
    discordGuildName: 'Server',
    discordInviteChannelId: null,
    discordInviteUrl: null,
    twitchUserId: '10',
    twitchLogin: 'channel',
    twitchSubscriptionId: 'sub',
    expEnabled: true,
  };
  const rule = (overrides: object = {}) => ({
    platform: 'discord' as const,
    channelId: '',
    amount: 5,
    waitMinutes: 1,
    enabled: true,
    ...overrides,
  });

  function as(roles: object[], botAccess: object | null) {
    prisma.membership.findUnique.mockResolvedValue({
      community: { ownerId: OWNER },
      roles,
      botAccess,
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    as([], null);
    prisma.community.findUnique.mockResolvedValue({ ownerId: OWNER });
    prisma.communityBot.findUnique.mockResolvedValue(connected);
    prisma.communityBot.updateMany.mockResolvedValue({ count: 1 });
    prisma.communityBot.count.mockResolvedValue(0);
    prisma.discordChannel.findMany.mockResolvedValue([]);
    prisma.discordChartChannel.findMany.mockResolvedValue([]);
    prisma.expRule.findMany.mockResolvedValue([]);
    prisma.expRule.count.mockResolvedValue(0);
    prisma.disabledCommand.findMany.mockResolvedValue([]);
    shoutouts.settings.mockResolvedValue({ enabled: false, ...shoutout });
  });

  describe('commands', () => {
    const ping = { communityId: COMMUNITY, platform: 'twitch', name: 'ping' };

    beforeEach(() => as(adminRole, { userId: USER }));

    it('are on until they’re turned off for one platform', async () => {
      const found = async () =>
        (await service.find(USER, COMMUNITY)).commands.find(
          ({ name }) => name === 'ping',
        );
      expect(await found()).toMatchObject({ twitch: true, discord: true });

      prisma.disabledCommand.findMany.mockResolvedValue([ping]);
      expect(await found()).toMatchObject({ twitch: false, discord: true });
    });

    it('can be turned off and on again', async () => {
      await service.toggleCommand(USER, COMMUNITY, 'ping', 'twitch', false);
      expect(prisma.disabledCommand.upsert).toHaveBeenCalledWith({
        where: { communityId_platform_name: ping },
        create: ping,
        update: {},
      });

      await service.toggleCommand(USER, COMMUNITY, 'ping', 'twitch', true);
      expect(prisma.disabledCommand.deleteMany).toHaveBeenCalledWith({
        where: ping,
      });
    });

    it('turns shoutouts on for Twitch only', async () => {
      const page = await service.find(USER, COMMUNITY);
      expect(page.shoutout).toEqual(shoutout);
      expect(page.commands).toContainEqual(
        expect.objectContaining({
          name: 'shoutout',
          twitch: false,
          discord: null,
        }),
      );

      await service.toggleCommand(USER, COMMUNITY, 'shoutout', 'twitch', true);
      expect(shoutouts.save).toHaveBeenCalledWith(COMMUNITY, { enabled: true });
      await expect(
        service.toggleCommand(USER, COMMUNITY, 'shoutout', 'discord', true),
      ).rejects.toThrow(NotFoundException);
      expect(shoutouts.save).toHaveBeenCalledTimes(1);
    });

    it('refuses a command that doesn’t exist', async () => {
      await expect(
        service.toggleCommand(USER, COMMUNITY, 'nope', 'twitch', false),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.disabledCommand.upsert).not.toHaveBeenCalled();
    });

    it.each([
      ['discord' as const, { discordGuildId: '9' }],
      ['twitch' as const, { twitchUserId: '9' }],
    ])('checks the community connected on %s', async (platform, bot) => {
      prisma.disabledCommand.count.mockResolvedValue(1);
      await expect(service.commandIsOn(platform, '9', 'ping')).resolves.toBe(
        false,
      );
      expect(prisma.disabledCommand.count).toHaveBeenCalledWith({
        where: { platform, name: 'ping', community: { bot } },
      });

      prisma.disabledCommand.count.mockResolvedValue(0);
      await expect(service.commandIsOn(platform, '9', 'ping')).resolves.toBe(
        true,
      );
    });
  });

  describe('the Twitch mod check', () => {
    beforeEach(() => as(adminRole, { userId: USER }));

    it.each([true, false])('says when it’s %p', async (isModerator) => {
      jest.mocked(twitchBotModerates).mockResolvedValue(isModerator);
      await expect(service.twitchModerator(USER, COMMUNITY)).resolves.toEqual({
        isModerator,
        botLogin: 'orbisbot',
      });
      expect(twitchBotModerates).toHaveBeenCalledWith('10');
    });

    it('says nothing when Twitch doesn’t answer', async () => {
      jest.mocked(twitchBotModerates).mockRejectedValue(new Error('401'));
      await expect(service.twitchModerator(USER, COMMUNITY)).resolves.toEqual({
        isModerator: null,
        botLogin: null,
      });
    });

    it('doesn’t ask when Twitch isn’t connected', async () => {
      prisma.communityBot.findUnique.mockResolvedValue({ twitchUserId: null });
      await service.twitchModerator(USER, COMMUNITY);
      expect(twitchBotModerates).not.toHaveBeenCalled();
    });
  });

  it('leaves blocked people and people who hide their chat off the leaderboard', async () => {
    prisma.block.findMany.mockResolvedValue([{ blockerId: 8, blockedId: 5 }]);
    prisma.membership.findMany.mockResolvedValue([{ userId: 9 }]);
    prisma.$queryRaw.mockResolvedValue([
      { userId: 5, platform: null, accountId: null, name: 'a', exp: 30 },
      { userId: null, platform: 'twitch', accountId: '7', name: 'b', exp: 10 },
    ]);
    prisma.user.findMany.mockResolvedValue([{ id: 5, username: 'me' }]);

    await expect(service.leaderboard(5, COMMUNITY, 1)).resolves.toMatchObject({
      items: [
        { key: 'user:5', exp: 30, user: { username: 'me' } },
        { key: 'twitch:7', name: 'b', platform: 'twitch', user: null },
      ],
      nextPage: null,
    });
    expect(prisma.$queryRaw.mock.calls[0]).toContainEqual([8, 9]);
  });

  describe('access', () => {
    const calls: [string, () => Promise<unknown>][] = [
      ['open the page', () => service.find(USER, COMMUNITY)],
      [
        'change shoutouts',
        () => service.saveShoutout(USER, COMMUNITY, shoutout),
      ],
      ['check for a mod', () => service.twitchModerator(USER, COMMUNITY)],
      ['list members', () => service.members(USER, COMMUNITY, 1)],
      [
        'save EXP',
        () => service.saveExp(USER, COMMUNITY, { enabled: true, rules: [] }),
      ],
      [
        'turn off a command',
        () => service.toggleCommand(USER, COMMUNITY, 'ping', 'twitch', false),
      ],
      [
        'start connecting',
        () => service.assertCanConnect(USER, COMMUNITY, 'discord'),
      ],
      [
        'connect Discord',
        () => service.connectDiscord(USER, COMMUNITY, { id: '9', name: 'S' }),
      ],
      [
        'connect Twitch',
        () => service.connectTwitch(USER, COMMUNITY, { id: '9', login: 's' }),
      ],
      ['disconnect', () => service.disconnect(USER, COMMUNITY, 'discord')],
    ];

    it.each(calls)(
      'stops members and unchecked admins who %s',
      async (_, call) => {
        await expect(call()).rejects.toThrow(ForbiddenException);
        as(adminRole, null);
        await expect(call()).rejects.toThrow(ForbiddenException);
        as([], { userId: USER });
        await expect(call()).rejects.toThrow(ForbiddenException);
      },
    );

    it('lets in the owner and checked admins', async () => {
      await expect(service.find(OWNER, COMMUNITY)).resolves.toBeDefined();
      as(adminRole, { userId: USER });
      await expect(service.find(USER, COMMUNITY)).resolves.toBeDefined();
    });

    it('only lets the owner see and change the list', async () => {
      as(adminRole, { userId: USER });
      await expect(service.accessList(USER, COMMUNITY)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.allow(USER, COMMUNITY, 5)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.disallow(USER, COMMUNITY, 5)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('lists and accepts admins only', async () => {
      prisma.membership.findMany.mockResolvedValue([
        { user: { id: 5 }, roles: adminRole, botAccess: null },
        {
          user: { id: 6 },
          roles: [{ role: { permissions: BigInt(0) } }],
          botAccess: null,
        },
      ]);
      await expect(service.accessList(OWNER, COMMUNITY)).resolves.toEqual([
        { id: 5, allowed: false },
      ]);
      await service.allow(OWNER, COMMUNITY, 5);
      expect(prisma.botAccess.upsert).toHaveBeenCalledTimes(1);
      await expect(service.allow(OWNER, COMMUNITY, 6)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('connecting', () => {
    const taken = new Prisma.PrismaClientKnownRequestError('Unique', {
      code: 'P2002',
      clientVersion: 'test',
    });

    it('refuses a second channel before going to Twitch', async () => {
      await expect(
        service.assertCanConnect(OWNER, COMMUNITY, 'twitch'),
      ).rejects.toThrow(ConflictException);
    });

    it('goes back to the same Discord server to update permissions', async () => {
      await expect(
        service.assertCanConnect(OWNER, COMMUNITY, 'discord'),
      ).resolves.toBe('9');
    });

    it('lets a community without the bot pick any server', async () => {
      prisma.communityBot.findUnique.mockResolvedValue(null);
      await expect(
        service.assertCanConnect(OWNER, COMMUNITY, 'discord'),
      ).resolves.toBeNull();
    });

    it('stops admins without access from connecting or disconnecting', async () => {
      as(adminRole, null);
      await expect(
        service.assertCanConnect(USER, COMMUNITY, 'discord'),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.disconnect(USER, COMMUNITY, 'discord'),
      ).rejects.toThrow(ForbiddenException);
      expect(leaveDiscordServer).not.toHaveBeenCalled();
    });

    it('takes the feed, charts and invite along when disconnected', async () => {
      prisma.discordChannel.findMany.mockResolvedValue([
        { webhookId: '1', webhookToken: 'a' },
      ]);
      prisma.discordChartChannel.findMany.mockResolvedValue([
        { webhookId: '2', webhookToken: 'b' },
      ]);
      await service.disconnect(OWNER, COMMUNITY, 'discord');

      const where = {
        communityId: { in: [COMMUNITY] },
        guildId: { in: ['9'] },
      };
      expect(prisma.discordChannel.deleteMany).toHaveBeenCalledWith({ where });
      expect(prisma.discordChartChannel.deleteMany).toHaveBeenCalledWith({
        where,
      });
      expect(deleteWebhook).toHaveBeenCalledTimes(2);
      expect(prisma.communityBot.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            discordGuildId: null,
            discordGuildName: null,
            discordInviteChannelId: null,
            discordInviteUrl: null,
          },
        }),
      );
    });

    it('leaves channels alone when no server is connected', async () => {
      prisma.communityBot.findUnique.mockResolvedValue({
        ...connected,
        discordGuildId: null,
      });
      await service.disconnect(OWNER, COMMUNITY, 'discord');
      expect(prisma.discordChannel.deleteMany).not.toHaveBeenCalled();
      expect(prisma.discordChartChannel.deleteMany).not.toHaveBeenCalled();
      expect(leaveDiscordServer).not.toHaveBeenCalled();
    });

    it('clears the connection when the bot is removed in Discord', async () => {
      prisma.communityBot.findMany.mockResolvedValue([
        { communityId: COMMUNITY },
      ]);
      await service.removedFromDiscord(['9']);
      expect(prisma.communityBot.updateMany).toHaveBeenCalledWith({
        where: {
          communityId: { in: [COMMUNITY] },
          discordGuildId: { in: ['9'] },
        },
        data: expect.objectContaining({ discordGuildId: null }),
      });
      expect(leaveDiscordServer).not.toHaveBeenCalled();
    });

    it('keeps the bot in a server another community uses', async () => {
      prisma.communityBot.updateMany.mockRejectedValue(taken);
      prisma.communityBot.count.mockResolvedValue(1);
      await expect(
        service.connectDiscord(OWNER, COMMUNITY, { id: '9', name: 'S' }),
      ).rejects.toThrow('Another community already uses this Discord server');
      expect(leaveDiscordServer).not.toHaveBeenCalled();
      expect(prisma.community.update).not.toHaveBeenCalled();
    });

    it('leaves an extra server when one is already connected', async () => {
      prisma.communityBot.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.connectDiscord(OWNER, COMMUNITY, { id: '8', name: 'S' }),
      ).rejects.toThrow('Disconnect it first');
      expect(leaveDiscordServer).toHaveBeenCalledWith('8');
    });

    it('saves the Twitch subscription', async () => {
      jest.mocked(subscribeToTwitchChat).mockResolvedValue('sub-2');
      await service.connectTwitch(OWNER, COMMUNITY, { id: '10', login: 'c' });
      expect(prisma.communityBot.update).toHaveBeenCalledWith({
        where: { communityId: COMMUNITY },
        data: { twitchSubscriptionId: 'sub-2' },
      });
    });

    it('frees the Twitch channel when Twitch refuses', async () => {
      jest.mocked(subscribeToTwitchChat).mockRejectedValue(new Error('403'));
      await expect(
        service.connectTwitch(OWNER, COMMUNITY, { id: '10', login: 'c' }),
      ).rejects.toThrow(BadGatewayException);
      expect(prisma.communityBot.updateMany).toHaveBeenLastCalledWith({
        where: { communityId: COMMUNITY, twitchUserId: '10' },
        data: {
          twitchUserId: null,
          twitchLogin: null,
          twitchSubscriptionId: null,
        },
      });
      expect(prisma.community.update).not.toHaveBeenCalled();
    });

    it('leaves the platform when disconnected', async () => {
      await service.disconnect(OWNER, COMMUNITY, 'discord');
      expect(leaveDiscordServer).toHaveBeenCalledWith('9');
      await service.disconnect(OWNER, COMMUNITY, 'twitch');
      expect(unsubscribeFromTwitchChat).toHaveBeenCalledWith('sub');
      expect(exp.forget).toHaveBeenCalledTimes(2);
    });
  });

  describe('Discord on the Bot page', () => {
    beforeEach(() => {
      as(adminRole, { userId: USER });
      jest
        .mocked(discordTextChannels)
        .mockResolvedValue([{ id: '77', name: 'general' }]);
    });

    it('shows the server and whether it needs permissions', async () => {
      jest.mocked(discordBotCanPost).mockResolvedValue(false);
      await expect(service.discord(USER, COMMUNITY)).resolves.toEqual({
        server: {
          name: 'Server',
          needsPermissions: true,
          inviteChannelId: null,
          online: 40,
          inviteUrl: null,
        },
      });
    });

    it('doesn’t ask for permissions when Discord can’t be reached', async () => {
      jest.mocked(discordBotCanPost).mockRejectedValue(new Error('timeout'));
      await expect(service.discord(USER, COMMUNITY)).resolves.toMatchObject({
        server: { needsPermissions: false },
      });
    });

    it('hides it from admins without bot access', async () => {
      as(adminRole, null);
      await expect(service.discord(USER, COMMUNITY)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.channels(USER, COMMUNITY)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.setInvite(USER, COMMUNITY, '77')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('creates an invite for a channel in the server', async () => {
      jest.mocked(createInvite).mockResolvedValue('https://discord.gg/a');
      await expect(service.setInvite(USER, COMMUNITY, '77')).resolves.toEqual({
        inviteUrl: 'https://discord.gg/a',
        inviteChannelId: '77',
      });
      expect(prisma.communityBot.update).toHaveBeenCalledWith({
        where: { communityId: COMMUNITY },
        data: {
          discordInviteChannelId: '77',
          discordInviteUrl: 'https://discord.gg/a',
        },
      });
    });

    it('refuses a channel from another server', async () => {
      await expect(service.setInvite(USER, COMMUNITY, '78')).rejects.toThrow(
        'Pick a channel from your Discord server',
      );
      expect(createInvite).not.toHaveBeenCalled();
    });

    it('explains why Discord refused a channel', async () => {
      jest.mocked(createInvite).mockRejectedValue(new Error('403'));
      await expect(service.setInvite(USER, COMMUNITY, '77')).rejects.toThrow(
        'Problem',
      );
      expect(prisma.communityBot.update).not.toHaveBeenCalled();
    });
  });

  describe('saving EXP', () => {
    const save = (rules: ReturnType<typeof rule>[]) =>
      service.saveExp(OWNER, COMMUNITY, { enabled: true, rules });

    it('takes the name of a new channel from Discord', async () => {
      jest
        .mocked(discordTextChannels)
        .mockResolvedValue([{ id: '77', name: 'lfg' }]);
      await save([rule(), rule({ channelId: '77', amount: 15 })]);
      expect(prisma.expRule.upsert.mock.calls[1][0].create).toMatchObject({
        channelId: '77',
        channelName: 'lfg',
        amount: 15,
      });
      expect(prisma.expRule.deleteMany).toHaveBeenCalledWith({
        where: {
          communityId: COMMUNITY,
          platform: 'discord',
          channelId: { notIn: ['', '77'] },
        },
      });
    });

    it('refuses channels from another server', async () => {
      jest.mocked(discordTextChannels).mockResolvedValue([]);
      await expect(save([rule({ channelId: '77' })])).rejects.toThrow(
        BadRequestException,
      );
    });

    it('refuses repeated channels and Twitch channel amounts', async () => {
      await expect(save([rule(), rule()])).rejects.toThrow(BadRequestException);
      await expect(
        save([{ ...rule({ channelId: '77' }), platform: 'twitch' as never }]),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses amounts before anything is connected', async () => {
      prisma.communityBot.findUnique.mockResolvedValue(null);
      await expect(save([])).rejects.toThrow(BadRequestException);
    });

    it.each([
      ['an amount of 0', { amount: 0 }, false],
      ['an amount over 1,000', { amount: 1001 }, false],
      ['a part of a point', { amount: 1.5 }, false],
      ['an unlisted wait', { waitMinutes: 2 }, false],
      ['a normal row', {}, true],
    ])('checks %s', async (_, overrides, valid) => {
      const body = plainToInstance(SaveExpDto, {
        enabled: true,
        rules: [rule(overrides)],
      });
      expect((await validate(body)).length === 0).toBe(valid);
    });
  });
});
