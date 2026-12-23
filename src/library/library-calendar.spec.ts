import { BadRequestException } from '@nestjs/common';
import { getGames } from './games';
import { LibraryService } from './library.service';
import { PrismaService } from '../prisma.service';
import { DiscordChannelService } from '../discord-channel/discord-channel.service';

jest.mock('./games', () => ({
  ...jest.requireActual('./games'),
  getGames: jest.fn(),
}));

function entry(id: number, sourceId: string) {
  return {
    id,
    sourceId,
    title: `Title ${sourceId}`,
    coverImage: `${sourceId}.webp`,
  };
}

function game(
  sourceId: string,
  releaseDate: string | null,
  precision: string | null,
) {
  return {
    id: `GAME_${sourceId}`,
    type: 'GAME',
    sourceId,
    title: `Title ${sourceId}`,
    coverImage: null,
    year: null,
    score: null,
    details: { releaseDate, releaseDatePrecision: precision },
  };
}

describe('Library calendar', () => {
  const prisma = {
    user: { findUnique: jest.fn() },
    libraryEntry: { findMany: jest.fn() },
  };
  let library: LibraryService;
  const games = new Map<string, unknown>();

  beforeEach(() => {
    jest.clearAllMocks();
    games.clear();
    (getGames as jest.Mock).mockResolvedValue(games);
    jest
      .spyOn(Date, 'now')
      .mockImplementation(() => Date.parse('2026-11-14T12:00:00.000Z'));
    library = new LibraryService(
      prisma as unknown as PrismaService,
      {} as DiscordChannelService,
    );
    prisma.user.findUnique.mockResolvedValue({ showNsfw: false });
    prisma.libraryEntry.findMany.mockResolvedValue([]);
  });

  afterEach(() => jest.restoreAllMocks());

  it('asks only for planned games', async () => {
    await library.calendar(4, '2026-11');
    expect(prisma.libraryEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 4,
          status: 'planned',
          isAdult: false,
        }),
      }),
    );
  });

  it('keeps only games that are not out yet', async () => {
    prisma.libraryEntry.findMany.mockResolvedValue([
      entry(1, '10'),
      entry(2, '11'),
      entry(3, '12'),
      entry(4, '13'),
      entry(5, '14'),
      entry(6, '15'),
    ]);
    games.set('10', game('10', '2026-12-04T00:00:00.000Z', 'day'));
    games.set('11', game('11', '2026-11-01T00:00:00.000Z', 'month'));
    games.set('12', game('12', '2026-11-10T00:00:00.000Z', 'day'));
    games.set('13', game('13', null, null));
    games.set('14', game('14', '2026-01-01T00:00:00.000Z', 'year'));

    const calendar = await library.calendar(4, '2026-11');

    expect(
      calendar.games.map(({ sourceId, releaseDate, precision }) => [
        sourceId,
        releaseDate,
        precision,
      ]),
    ).toEqual([
      ['10', '2026-12-04T00:00:00.000Z', 'day'],
      ['11', '2026-11-01T00:00:00.000Z', 'month'],
      ['13', null, null],
      ['14', '2026-01-01T00:00:00.000Z', 'year'],
    ]);
  });

  it('refuses a malformed month', async () => {
    await expect(library.calendar(4, 'november')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(library.calendar(4, '2026-13')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
