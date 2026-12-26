import { BadRequestException, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { ActivityService } from './activity.service';
import { assertBotAccess } from './bot-access';

jest.mock('./bot-access');

describe('ActivityService', () => {
  const prisma = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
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

  it('only shows activity to people with bot access', async () => {
    jest.mocked(assertBotAccess).mockRejectedValueOnce(new Error('no'));
    await expect(service.find(1, 3, 7, 'UTC')).rejects.toThrow('no');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});
