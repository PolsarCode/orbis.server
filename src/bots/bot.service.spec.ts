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
import { discordTextChannels, leaveDiscordServer } from './discord-rest';
import { SaveExpDto } from './dto/save-exp.dto';
import { ExpService } from './exp.service';
import { subscribeToTwitchChat, unsubscribeFromTwitchChat } from './twitch-api';

jest.mock('./discord-rest', () => ({
  discordBotToken: () => 'token',
  discordTextChannels: jest.fn(),
  leaveDiscordServer: jest.fn(() => Promise.resolve()),
}));
jest.mock('./twitch-api', () => ({
  twitchBotReady: () => true,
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
    community: { findUnique: jest.fn(), update: jest.fn() },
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
    $transaction: jest.fn((operations: unknown[]) => Promise.all(operations)),
  };
  const exp = { forget: jest.fn() };
  const service = new BotService(
    prisma as unknown as PrismaService,
    exp as unknown as ExpService,
  );
  const connected = {
    discordGuildId: '9',
    discordGuildName: 'Server',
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
    prisma.expRule.findMany.mockResolvedValue([]);
    prisma.expRule.count.mockResolvedValue(0);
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
      ['list channels', () => service.channels(USER, COMMUNITY)],
      ['list members', () => service.members(USER, COMMUNITY, 1)],
      [
        'save EXP',
        () => service.saveExp(USER, COMMUNITY, { enabled: true, rules: [] }),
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

    it('refuses a second server before going to Discord', async () => {
      await expect(
        service.assertCanConnect(OWNER, COMMUNITY, 'discord'),
      ).rejects.toThrow(ConflictException);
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
