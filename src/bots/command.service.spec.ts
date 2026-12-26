import { PrismaService } from '../prisma.service';
import { CommandService } from './command.service';

describe('CommandService', () => {
  const prisma = {
    community: { findFirst: jest.fn(), findUnique: jest.fn() },
    oAuthAccount: { findUnique: jest.fn() },
  };
  const service = new CommandService(prisma as unknown as PrismaService);
  const community = {
    id: 3,
    isPublic: true,
    bot: { discordGuildId: '9', twitchUserId: '10' },
    disabledCommands: [
      { platform: 'twitch', name: 'ping' },
      { platform: 'discord', name: 'profile' },
    ],
  };
  const from = (platform: 'discord' | 'twitch', serverId: string | null) => ({
    platform,
    serverId,
    accountId: '30',
  });
  const user = {
    username: 'milo',
    suspendedAt: null,
    suspendedUntil: null,
    deleteAt: null,
  };
  const original = process.env.WEB_URL;

  beforeEach(() => {
    jest.resetAllMocks();
    process.env.WEB_URL = 'https://orbis.test';
    prisma.community.findFirst.mockResolvedValue(community);
  });

  afterAll(() => {
    if (original === undefined) delete process.env.WEB_URL;
    else process.env.WEB_URL = original;
  });

  it('answers ping', async () => {
    await expect(service.run('ping', from('twitch', '10'))).resolves.toEqual({
      content: '🏓 Pong!',
    });
  });

  it('links to the profile of whoever asks', async () => {
    prisma.oAuthAccount.findUnique.mockResolvedValue({ user });
    await expect(service.run('profile', from('discord', '9'))).resolves.toEqual(
      { content: 'milo is on Orbis: https://orbis.test/users/milo' },
    );
    expect(prisma.oAuthAccount.findUnique.mock.calls[0][0].where).toEqual({
      provider_providerAccountId: {
        provider: 'discord',
        providerAccountId: '30',
      },
    });
  });

  it('links to the profile again once a suspension has ended', async () => {
    const ended = new Date(Date.now() - 1000);
    prisma.oAuthAccount.findUnique.mockResolvedValue({
      user: { ...user, suspendedAt: ended, suspendedUntil: ended },
    });
    const { content } = await service.run('profile', from('twitch', '10'));
    expect(content).toContain('/users/milo');
  });

  it.each([
    ['isn’t connected', null],
    ['is suspended', { user: { ...user, suspendedAt: new Date() } }],
    ['is being deleted', { user: { ...user, deleteAt: new Date() } }],
  ])('explains how to connect when the account %s', async (_, account) => {
    prisma.oAuthAccount.findUnique.mockResolvedValue(account);
    const { content } = await service.run('profile', from('twitch', '10'));
    expect(content).toContain('Connect your Twitch account');
    expect(content).toContain('https://orbis.test/settings?tab=connections');
    expect(content).not.toContain('milo');
  });

  it('links Twitch to the list of a public community', async () => {
    await expect(
      service.run('commands', from('twitch', '10')),
    ).resolves.toEqual({
      content:
        'Here’s everything I can do: https://orbis.test/communities/3?commands=1',
    });
  });

  it('lists commands in chat for a private community', async () => {
    prisma.community.findFirst.mockResolvedValue({
      ...community,
      isPublic: false,
    });
    await expect(
      service.run('commands', from('twitch', '10')),
    ).resolves.toEqual({
      content: 'Here’s everything I can do: !profile, !commands',
    });
    const card = await service.run('commands', from('discord', '9'));
    expect(card.embeds![0]).not.toHaveProperty('url');
  });

  it('shows Discord a card with what’s on', async () => {
    const { embeds } = await service.run('commands', from('discord', '9'));
    expect(embeds![0]).toMatchObject({
      url: 'https://orbis.test/communities/3?commands=1',
      fields: [
        { name: '!ping', value: expect.stringContaining('*Discord ·') },
        { name: '!profile', value: expect.stringContaining('*Twitch ·') },
        {
          name: '!commands',
          value: expect.stringContaining('*Twitch and Discord ·'),
        },
      ],
    });
  });

  it('shows every command in a direct message', async () => {
    const { embeds } = await service.run('commands', from('discord', null));
    expect(embeds![0]).toMatchObject({ fields: { length: 3 } });
    expect(prisma.community.findFirst).not.toHaveBeenCalled();
  });

  it('lists only what’s connected and on', async () => {
    prisma.community.findUnique.mockResolvedValue({
      ...community,
      bot: { discordGuildId: null, twitchUserId: '10' },
    });
    await expect(service.list(3)).resolves.toMatchObject([
      { name: 'profile', twitch: true, discord: false },
      { name: 'commands', twitch: true, discord: false },
    ]);

    prisma.community.findUnique.mockResolvedValue({ ...community, bot: null });
    await expect(service.list(3)).resolves.toEqual([]);
  });
});
