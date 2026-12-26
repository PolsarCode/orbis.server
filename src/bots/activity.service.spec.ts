import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { canViewProfile } from '../posts/wall-access';
import { PrismaService } from '../prisma.service';
import { ActivityService } from './activity.service';
import { assertBotAccess } from './bot-access';

jest.mock('./bot-access');
jest.mock('../posts/wall-access');

describe('ActivityService', () => {
  const prisma = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
    communityBot: { findUnique: jest.fn() },
    membership: { findUnique: jest.fn() },
    oAuthAccount: { findMany: jest.fn() },
  };
  let service: ActivityService;

  const saved = (call: number) =>
    JSON.parse(prisma.$executeRaw.mock.calls[call][1]);

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: new Date('2026-12-26T18:30:00Z') });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    service = new ActivityService(prisma as unknown as PrismaService);
  });

  afterEach(() => jest.useRealTimers());

  it('adds up each person’s messages by the hour', async () => {
    service.add('discord', 3, '30', new Date('2026-12-26T10:05:00Z'));
    service.add('discord', 3, '30', new Date('2026-12-26T10:59:59Z'));
    service.add('discord', 3, '30', new Date('2026-12-26T11:00:00Z'));
    await service.flush();

    expect(
      saved(0).map(({ hour, messages }: { hour: string; messages: number }) => [
        hour,
        messages,
      ]),
    ).toEqual([
      ['2026-12-26T10:00:00.000Z', 2],
      ['2026-12-26T11:00:00.000Z', 1],
    ]);

    await service.flush();
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('keeps counts to try again when saving fails', async () => {
    prisma.$executeRaw.mockRejectedValueOnce(new Error('down'));
    service.add('twitch', 3, '40', new Date());
    await service.flush();
    service.add('twitch', 3, '40', new Date());
    await service.flush();
    expect(saved(1)).toMatchObject([{ messages: 2 }]);
  });

  it('saves what’s left when the server stops', async () => {
    service.add('discord', 3, '30', new Date());
    await service.onModuleDestroy();
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('fills quiet days, using the viewer’s own dates', async () => {
    prisma.$queryRaw.mockResolvedValue([
      { day: null, discord: 4, twitch: 2, exp: 30, members: 2 },
      { day: '2026-12-27', discord: 4, twitch: 2, exp: 30, members: 2 },
    ]);
    const activity = await service.find(1, 3, 7, 'Asia/Manila');

    expect(activity).toMatchObject({ messages: 6, members: 2, exp: 30 });
    expect(activity.days).toHaveLength(7);
    expect(activity.days[0]).toEqual({
      date: '2026-12-21',
      discord: 0,
      twitch: 0,
      members: 0,
    });
    expect(activity.days[6]).toMatchObject({ date: '2026-12-27', discord: 4 });
  });

  it.each(['Nowhere/City', '+08:00', ''])(
    'refuses the time zone “%s”',
    async (timeZone) => {
      await expect(service.find(1, 3, 7, timeZone)).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it('shows a year of your own messages, starting on a Sunday', async () => {
    prisma.$queryRaw.mockResolvedValue([
      { day: '2026-12-27', discord: 5, twitch: 3 },
    ]);
    prisma.communityBot.findUnique.mockResolvedValue({
      discordGuildId: '9',
      twitchUserId: null,
    });
    prisma.oAuthAccount.findMany.mockResolvedValue([{ provider: 'twitch' }]);

    const year = await service.year(1, 3, 1, 'Asia/Manila');

    expect(year).toMatchObject({
      counting: ['discord'],
      connected: ['twitch'],
    });
    expect(year.days).toHaveLength(365);
    expect(year.days[0]).toEqual({ date: '2025-12-28', discord: 0, twitch: 0 });
    expect(new Date(year.days[0].date).getUTCDay()).toBe(0);
    expect(year.days.at(-1)).toEqual({
      date: '2026-12-27',
      discord: 5,
      twitch: 3,
    });
    expect(prisma.membership.findUnique).not.toHaveBeenCalled();
  });

  it('shows another member’s year without saying what they connected', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    prisma.membership.findUnique.mockResolvedValue({ showChatActivity: true });
    jest.mocked(canViewProfile).mockResolvedValue(true);

    await expect(service.year(1, 3, 2, 'UTC')).resolves.toMatchObject({
      connected: null,
    });
    expect(prisma.oAuthAccount.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ['isn’t a member', null, true],
    ['hides it', { showChatActivity: false }, true],
    ['has a profile you can’t see', { showChatActivity: true }, false],
  ])('refuses when the other person %s', async (_, membership, visible) => {
    jest.mocked(canViewProfile).mockResolvedValue(visible);
    prisma.membership.findUnique.mockResolvedValue(membership);

    await expect(service.year(1, 3, 2, 'UTC')).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('only shows activity to people with bot access', async () => {
    jest.mocked(assertBotAccess).mockRejectedValueOnce(new Error('no'));
    await expect(service.find(1, 3, 7, 'UTC')).rejects.toThrow('no');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});
