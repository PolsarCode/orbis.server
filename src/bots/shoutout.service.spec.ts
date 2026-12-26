import { Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../prisma.service';
import { SaveShoutoutDto } from './dto/save-shoutout.dto';
import { ShoutoutService } from './shoutout.service';
import { lastTwitchGame, twitchIsLive, twitchUserType } from './twitch-api';
import { TwitchChatService } from './twitch-chat.service';

jest.mock('./twitch-api', () => ({
  lastTwitchGame: jest.fn(),
  twitchIsLive: jest.fn(),
  twitchUserType: jest.fn(),
}));

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-12-26T12:00:00Z');

describe('ShoutoutService', () => {
  const prisma = {
    shoutout: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
    shoutoutSent: { findUnique: jest.fn(), deleteMany: jest.fn() },
    $executeRaw: jest.fn(),
  };
  const chat = { send: jest.fn() };
  const settings = {
    communityId: 3,
    enabled: true,
    message: 'Hi {name}, {link} on {channel}',
    audience: 'affiliate',
    cooldownHours: 12,
    skip: ['nightbot'],
  };
  const milo = {
    channelId: '10',
    channelName: 'Orbis',
    botId: '20',
    id: '30',
    login: 'milo',
    name: 'Milo',
  };
  let service: ShoutoutService;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    prisma.shoutout.findFirst.mockResolvedValue(settings);
    prisma.shoutoutSent.findUnique.mockResolvedValue(null);
    prisma.$executeRaw.mockResolvedValue(1);
    chat.send.mockResolvedValue(true);
    jest.mocked(twitchIsLive).mockResolvedValue(true);
    jest.mocked(twitchUserType).mockResolvedValue('affiliate');
    service = new ShoutoutService(
      prisma as unknown as PrismaService,
      chat as unknown as TwitchChatService,
    );
  });

  afterEach(() => jest.useRealTimers());

  const use = (changes: object) =>
    prisma.shoutout.findFirst.mockResolvedValue({ ...settings, ...changes });

  it('is off with a 12-hour cooldown until someone sets it up', async () => {
    prisma.shoutout.findUnique.mockResolvedValue(null);
    await expect(service.settings(3)).resolves.toMatchObject({
      enabled: false,
      audience: 'affiliate',
      cooldownHours: 12,
    });
  });

  it('posts the message once, with the variables filled in', async () => {
    await service.greet(milo);
    await service.greet(milo);

    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(chat.send).toHaveBeenCalledWith({
      broadcaster_id: '10',
      sender_id: '20',
      message: 'Hi Milo, https://twitch.tv/milo on Orbis',
    });
  });

  it.each([
    ['Chess', 'Playing Chess {other}'],
    ['', 'Playing something new {other}'],
  ])('fills in the last game %p', async (game, message) => {
    use({ message: 'Playing {game}\n{other}' });
    jest.mocked(lastTwitchGame).mockResolvedValue(game);
    await service.greet(milo);
    expect(chat.send).toHaveBeenCalledWith(
      expect.objectContaining({ message }),
    );
  });

  it.each([
    ['everyone', '', true],
    ['affiliate', '', false],
    ['affiliate', 'affiliate', true],
    ['affiliate', 'partner', true],
    ['partner', 'affiliate', false],
    ['partner', 'partner', true],
  ])('for %s, answers a %p account: %p', async (audience, type, sent) => {
    use({ audience });
    jest.mocked(twitchUserType).mockResolvedValue(type);
    await service.greet(milo);
    expect(chat.send).toHaveBeenCalledTimes(sent ? 1 : 0);
  });

  it.each([
    ['nothing is set up', null],
    ['it’s off', { ...settings, enabled: false }],
    ['the person is skipped', { ...settings, skip: ['milo'] }],
  ])('stays quiet when %s', async (_, channel) => {
    prisma.shoutout.findFirst.mockResolvedValue(channel);
    await service.greet(milo);
    expect(twitchIsLive).not.toHaveBeenCalled();
    expect(chat.send).not.toHaveBeenCalled();
  });

  it('waits until the channel is live', async () => {
    jest.mocked(twitchIsLive).mockResolvedValue(false);
    await service.greet(milo);
    expect(chat.send).not.toHaveBeenCalled();

    jest.mocked(twitchIsLive).mockResolvedValue(true);
    jest.advanceTimersByTime(61_000);
    await service.greet(milo);
    expect(chat.send).toHaveBeenCalledTimes(1);
  });

  it('remembers a saved shoutout until its cooldown ends', async () => {
    prisma.shoutoutSent.findUnique.mockResolvedValue({
      sentAt: new Date(NOW.getTime() - 11 * HOUR),
    });
    await service.greet(milo);
    expect(chat.send).not.toHaveBeenCalled();

    jest.advanceTimersByTime(HOUR + 1);
    await service.greet(milo);
    expect(chat.send).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when another server already claimed it', async () => {
    prisma.$executeRaw.mockResolvedValue(0);
    await service.greet(milo);
    expect(chat.send).not.toHaveBeenCalled();
  });

  it('tries again later when Twitch doesn’t post it', async () => {
    chat.send.mockResolvedValueOnce(false);
    await service.greet(milo);
    expect(prisma.shoutoutSent.deleteMany).toHaveBeenLastCalledWith({
      where: { communityId: 3, accountId: '30' },
    });

    jest.advanceTimersByTime(61_000);
    await service.greet(milo);
    expect(chat.send).toHaveBeenCalledTimes(2);
  });

  it('spaces shoutouts out and saves the rest for later messages', async () => {
    const other = { ...milo, id: '31', login: 'kuro', name: 'Kuro' };
    await service.greet(milo);
    await service.greet(other);
    expect(chat.send).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(5_000);
    await service.greet(other);
    expect(chat.send).toHaveBeenCalledTimes(2);
  });

  it('stays under Twitch’s limit across channels', async () => {
    for (let n = 0; n < 12; n += 1) {
      await service.greet({ ...milo, channelId: String(100 + n) });
    }
    expect(chat.send).toHaveBeenCalledTimes(10);
  });

  it.each([
    ['an hour', { cooldownHours: 1 }, true],
    ['less than an hour', { cooldownHours: 0 }, false],
    ['over a week', { cooldownHours: 169 }, false],
    ['a blank message', { message: '  ' }, false],
    ['an unknown audience', { audience: 'mods' }, false],
    ['a name that isn’t a username', { skip: ['not a name'] }, false],
  ])('checks %s', async (_, changes, valid) => {
    const errors = await validate(
      plainToInstance(SaveShoutoutDto, {
        message: 'Hi',
        audience: 'everyone',
        cooldownHours: 12,
        skip: ['milo'],
        ...changes,
      }),
    );
    expect(errors.length === 0).toBe(valid);
  });
});
