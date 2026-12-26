import { Logger } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { ActivityService } from './activity.service';
import { ExpService } from './exp.service';

const message = {
  accountId: '30',
  name: 'Milo',
  channelId: 'general',
  sentAt: new Date('2026-12-25T10:00:00Z'),
};

describe('ExpService', () => {
  const prisma = {
    communityBot: { findUnique: jest.fn() },
    $executeRaw: jest.fn(),
  };
  const activity = { add: jest.fn() };
  let service: ExpService;

  const rule = (id: number, channelId: string, overrides: object = {}) => ({
    id,
    channelId,
    amount: id * 5,
    waitMinutes: 1,
    enabled: true,
    ...overrides,
  });

  function bot(rules: object[], expEnabled = true) {
    prisma.communityBot.findUnique.mockResolvedValue({
      communityId: 3,
      expEnabled,
      community: { expRules: rules },
    });
  }

  const after = (minutes: number) => ({
    ...message,
    sentAt: new Date(message.sentAt.getTime() + minutes * 60_000),
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    prisma.$executeRaw.mockResolvedValue(1);
    service = new ExpService(
      prisma as unknown as PrismaService,
      activity as unknown as ActivityService,
    );
  });

  it('uses the channel’s own amount before the normal one', async () => {
    bot([rule(1, ''), rule(2, 'lfg')]);

    await service.count('discord', '9', message);
    await service.count('discord', '9', { ...message, channelId: 'lfg' });

    const amounts = prisma.$executeRaw.mock.calls.map((call) => call[1]);
    expect(amounts).toEqual([1, 2]);
    expect(prisma.communityBot.findUnique).toHaveBeenCalledTimes(1);
  });

  it('gives nothing in a channel that is switched off', async () => {
    bot([rule(1, ''), rule(2, 'lfg', { enabled: false })]);
    await service.count('discord', '9', { ...message, channelId: 'lfg' });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('records messages but gives nothing while EXP is off', async () => {
    bot([rule(1, '')], false);
    await service.count('discord', '9', message);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(activity.add).toHaveBeenCalledTimes(1);
  });

  it('ignores a server that isn’t connected', async () => {
    prisma.communityBot.findUnique.mockResolvedValue(null);
    await service.count('discord', '10', message);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(activity.add).not.toHaveBeenCalled();
  });

  it('records every message, even ones that earn nothing', async () => {
    bot([rule(1, ''), rule(2, 'lfg', { enabled: false })]);
    await service.count('discord', '9', message);
    await service.count('discord', '9', after(0.5));
    await service.count('discord', '9', { ...message, channelId: 'lfg' });
    expect(activity.add).toHaveBeenCalledTimes(3);
    expect(activity.add).toHaveBeenCalledWith(
      'discord',
      3,
      '30',
      message.sentAt,
    );
  });

  it('skips the database until the wait is over', async () => {
    bot([rule(1, '')]);

    await service.count('discord', '9', message);
    await service.count('discord', '9', after(0.5));
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);

    await service.count('discord', '9', after(1));
    await service.count('discord', '9', { ...message, accountId: '31' });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
  });

  it('reads the rules again after they change', async () => {
    bot([rule(1, '')]);
    await service.count('discord', '9', message);
    bot([rule(1, '', { enabled: false })]);
    service.forget();
    await service.count('discord', '9', after(5));
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('never throws, so chat keeps working', async () => {
    bot([rule(1, '')]);
    prisma.$executeRaw.mockRejectedValue(new Error('down'));
    await expect(
      service.count('discord', '9', message),
    ).resolves.toBeUndefined();
  });
});
