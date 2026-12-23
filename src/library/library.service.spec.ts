import { validate } from 'class-validator';
import { LibraryService } from './library.service';
import { loadGame } from './games';
import { type Media } from './media';
import { AddLibraryEntryDto } from './dto/add-library-entry.dto';
import { PrismaService } from '../prisma.service';
import { DiscordChannelService } from '../discord-channel/discord-channel.service';

jest.mock('./games', () => ({
  ...jest.requireActual('./games'),
  loadGame: jest.fn(),
}));

const discordChannel = {
  entryChanged: jest.fn(),
  activitiesDeleted: jest.fn(),
} as unknown as DiscordChannelService;

const media: Media = {
  id: 'GAME_1',
  type: 'GAME',
  sourceId: '1',
  title: 'Hollow Knight',
  coverImage: null,
  year: 2017,
  score: null,
};

describe('Adding and updating titles', () => {
  const prisma = {
    libraryEntry: {
      create: jest.fn(({ data }) => Promise.resolve({ id: 7, ...data })),
      findFirst: jest.fn(),
      update: jest.fn(({ data }) => Promise.resolve({ id: 7, ...data })),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ showNsfw: false }) },
    steamGame: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const service = new LibraryService(
    prisma as unknown as PrismaService,
    discordChannel,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(loadGame).mockResolvedValue(media);
  });

  it('adds a game as planned and public unless told otherwise', async () => {
    expect(await service.add(1, { type: 'game', sourceId: '1' })).toMatchObject(
      { status: 'planned', isPublic: true },
    );
    expect(
      await service.add(1, {
        type: 'game',
        sourceId: '1',
        status: 'current',
        isPublic: false,
      }),
    ).toMatchObject({ status: 'current', isPublic: false });
  });

  it('logs an update only when the status changes', async () => {
    prisma.libraryEntry.findFirst.mockResolvedValue({
      status: 'planned',
      isPublic: true,
    });

    await service.update(1, 7, { status: 'planned' });
    await service.update(1, 7, { status: 'current' });

    const [[same], [changed]] = prisma.libraryEntry.update.mock.calls;
    expect(same.data).not.toHaveProperty('activities');
    expect(changed.data.activities).toEqual({ create: { status: 'current' } });
  });

  it.each(['anime', 'manga'])('refuses to add %s', async (type) => {
    const dto = Object.assign(new AddLibraryEntryDto(), {
      type,
      sourceId: '1',
    });
    expect((await validate(dto)).map(({ property }) => property)).toEqual([
      'type',
    ]);
  });
});

describe('Listing the library', () => {
  const findMany = jest.fn().mockResolvedValue([]);
  const findUser = jest.fn();
  const service = new LibraryService(
    {
      libraryEntry: { findMany },
      user: { findUnique: findUser },
    } as unknown as PrismaService,
    discordChannel,
  );

  beforeEach(() => jest.clearAllMocks());

  it('puts the most recently updated titles first', async () => {
    findUser.mockResolvedValue({ showNsfw: true });

    await service.list(1);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 1 },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      }),
    );
  });

  it('hides 18+ titles unless NSFW is turned on', async () => {
    findUser.mockResolvedValue({ showNsfw: false });

    await service.list(1);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 1, isAdult: false } }),
    );
  });

  it('returns the saved cover', async () => {
    findUser.mockResolvedValue({ showNsfw: true });
    findMany.mockResolvedValueOnce([
      { id: 1, sourceId: '4', coverImage: 'cover.jpg', steamAppId: null },
    ]);

    expect((await service.list(1))[0].coverImage).toBe('cover.jpg');
  });
});

describe('Adding 18+ titles', () => {
  const create = jest.fn(({ data }) => Promise.resolve({ id: 7, ...data }));
  const findUser = jest.fn();
  const findSteamGame = jest.fn().mockResolvedValue(null);
  const steamGames = jest.fn().mockResolvedValue([]);
  const steamAccounts = jest.fn().mockResolvedValue([]);
  const service = new LibraryService(
    {
      libraryEntry: { create },
      user: { findUnique: findUser },
      steamGame: { findFirst: findSteamGame, findMany: steamGames },
      steamAccount: { findMany: steamAccounts },
    } as unknown as PrismaService,
    discordChannel,
  );

  beforeEach(() => jest.clearAllMocks());

  it('links a game you own on Steam and shows your playtime', async () => {
    findUser.mockResolvedValue({ showNsfw: false });
    jest.mocked(loadGame).mockResolvedValue({
      ...media,
      id: 'GAME_14593',
      type: 'GAME',
      sourceId: '14593',
    });
    findSteamGame.mockResolvedValueOnce({ appId: '367520' });
    steamGames.mockResolvedValueOnce([
      {
        userId: 1,
        appId: '367520',
        minutes: 754,
        achieved: 12,
        achievementTotal: 63,
      },
    ]);
    steamAccounts.mockResolvedValueOnce([
      { userId: 1, steamId: '76561197960287930' },
    ]);

    const entry = await service.add(1, { type: 'game', sourceId: '14593' });

    expect(findSteamGame).toHaveBeenCalledWith({
      where: { userId: 1, igdbId: '14593' },
      select: { appId: true },
    });
    expect(create.mock.calls[0][0].data.steamAppId).toBe('367520');
    expect(entry.steam).toEqual({
      appId: '367520',
      minutes: 754,
      steamId: '76561197960287930',
      achievements: { achieved: 12, total: 63 },
    });
  });

  it('asks for 18+ titles and remembers them when NSFW is on', async () => {
    findUser.mockResolvedValue({ showNsfw: true });
    jest.mocked(loadGame).mockResolvedValue({ ...media, isAdult: true });

    await service.add(1, { type: 'game', sourceId: '1' });

    expect(loadGame).toHaveBeenCalledWith(expect.anything(), '1', true);
    expect(create.mock.calls[0][0].data.isAdult).toBe(true);
  });

  it('keeps 18+ titles out when NSFW is off', async () => {
    findUser.mockResolvedValue({ showNsfw: false });
    jest.mocked(loadGame).mockResolvedValue(media);

    await service.add(1, { type: 'game', sourceId: '1' });

    expect(loadGame).toHaveBeenCalledWith(expect.anything(), '1', false);
  });
});
