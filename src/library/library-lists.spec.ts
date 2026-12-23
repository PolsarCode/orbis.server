import { BadGatewayException, NotFoundException } from '@nestjs/common';
import { getGameList, loadGame } from './games';
import { LibraryService } from './library.service';
import { PrismaService } from '../prisma.service';
import { DiscordChannelService } from '../discord-channel/discord-channel.service';
import { MediaType } from '../../prisma/generated/client';

jest.mock('./games', () => ({
  getGameList: jest.fn(),
  loadGame: jest.fn(),
}));
const fetchList = getGameList as jest.Mock;
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 31, 12);

function media(sourceId: string) {
  return {
    id: `GAME_${sourceId}`,
    type: 'GAME',
    sourceId,
    title: `Title ${sourceId}`,
    synopsis: sourceId === '1' ? 'A short summary.' : undefined,
    coverImage: `${sourceId}.webp`,
    bannerImage: null,
    year: 2026,
    score: 8.5,
    status: 'RELEASING',
    genres: ['Action'],
    details: { platforms: ['PC'] },
  };
}

describe('Media lists', () => {
  const prisma = {
    user: { findUnique: jest.fn() },
    libraryEntry: { findMany: jest.fn() },
  };
  let library: LibraryService;
  let now = NOW;

  beforeEach(() => {
    jest.clearAllMocks();
    now = NOW;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    library = new LibraryService(
      prisma as unknown as PrismaService,
      {} as DiscordChannelService,
    );
    prisma.user.findUnique.mockResolvedValue({ showNsfw: false });
    prisma.libraryEntry.findMany.mockResolvedValue([]);
    fetchList.mockResolvedValue([media('1'), media('2')]);
  });

  afterEach(() => jest.restoreAllMocks());

  it('keeps each list for an hour before loading it again', async () => {
    await library.mediaList(5, MediaType.game, 'trending');
    now += HOUR / 2;
    await library.mediaList(5, MediaType.game, 'trending');
    expect(fetchList).toHaveBeenCalledTimes(1);

    await library.mediaList(5, MediaType.game, 'top');
    expect(fetchList).toHaveBeenCalledTimes(2);

    now += HOUR;
    await library.mediaList(5, MediaType.game, 'trending');
    expect(fetchList).toHaveBeenCalledTimes(3);
  });

  it('asks for 18+ titles only for people who show NSFW', async () => {
    await library.mediaList(5, MediaType.game, 'top');
    expect(fetchList).toHaveBeenLastCalledWith(prisma, 'top', false);

    prisma.user.findUnique.mockResolvedValue({ showNsfw: true });
    await library.mediaList(6, MediaType.game, 'top');
    expect(fetchList).toHaveBeenLastCalledWith(prisma, 'top', true);
    expect(fetchList).toHaveBeenCalledTimes(2);
  });

  it('marks titles already in the viewer’s library, and skips the lookup for guests', async () => {
    prisma.libraryEntry.findMany.mockResolvedValue([
      { id: 9, mediaId: 'GAME_2', status: 'current', isPublic: false },
    ]);

    const items = await library.mediaList(5, MediaType.game, 'season');

    expect(
      items.map(({ sourceId, inLibrary }) => [sourceId, inLibrary]),
    ).toEqual([
      ['1', false],
      ['2', true],
    ]);
    expect(items[0].entry).toBeNull();
    expect(items[1].entry).toEqual({
      id: 9,
      status: 'current',
      isPublic: false,
    });
    expect(items[0]).toMatchObject({
      type: 'game',
      synopsis: 'A short summary.',
      genres: ['Action'],
      releaseStatus: 'RELEASING',
      details: { platforms: ['PC'] },
    });
    expect(items[1].synopsis).toBeNull();

    prisma.libraryEntry.findMany.mockClear();
    await library.mediaList(0, MediaType.game, 'season');
    expect(prisma.libraryEntry.findMany).not.toHaveBeenCalled();
  });

  it('keeps showing the last copy while IGDB is down', async () => {
    await library.mediaList(5, MediaType.game, 'upcoming');
    now += 2 * HOUR;
    fetchList.mockRejectedValue(new BadGatewayException());

    const items = await library.mediaList(5, MediaType.game, 'upcoming');
    expect(items).toHaveLength(2);

    await expect(
      library.mediaList(5, MediaType.game, 'season'),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('refuses unknown lists', async () => {
    await expect(
      library.mediaList(5, MediaType.game, 'popular'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(fetchList).not.toHaveBeenCalled();
  });
});

describe('Title page', () => {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ showNsfw: false }) },
    libraryEntry: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const library = new LibraryService(
    prisma as unknown as PrismaService,
    {} as DiscordChannelService,
  );

  it('leaves people blocked either way out of who else has the title', async () => {
    (loadGame as jest.Mock).mockResolvedValue(media('1'));

    await library.media(5, MediaType.game, '1');

    expect(prisma.libraryEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          mediaId: 'GAME_1',
          user: expect.objectContaining({
            blocksMade: { none: { blockedId: 5 } },
            blocksReceived: { none: { blockerId: 5 } },
          }),
        }),
      }),
    );
  });
});
