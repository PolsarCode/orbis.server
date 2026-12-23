import {
  BadGatewayException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import {
  getGameList,
  getGames,
  getGameSeason,
  loadMedia,
  searchTitles,
} from './games';
import { findIgdbGames, listIgdb, searchIgdb, seasonIgdb } from './igdb-api';
import { getMedia, Media, searchMedia } from './library-api';

jest.mock('./igdb-api');
jest.mock('./library-api', () => ({
  ...jest.requireActual('./library-api'),
  getMedia: jest.fn(),
  searchMedia: jest.fn(),
}));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const find = jest.mocked(findIgdbGames);
const list = jest.mocked(listIgdb);

const game = (
  sourceId: string,
  releaseDate: string | null = '2020-01-01T00:00:00.000Z',
  extra: Partial<Media> = {},
): Media => ({
  id: `GAME_${sourceId}`,
  type: 'GAME',
  sourceId,
  title: `Game ${sourceId}`,
  coverImage: null,
  year: null,
  score: null,
  details: { releaseDate, releaseDatePrecision: releaseDate && 'day' },
  ...extra,
});

describe('Saved games', () => {
  const games = new Map<string, any>();
  const lists = new Map<string, any>();
  let now = NOW;
  const table = (rows: Map<string, any>, field: string) => ({
    findMany: jest.fn(async ({ where }) =>
      where.id.in.flatMap((id: string) => rows.get(id) ?? []),
    ),
    findUnique: jest.fn(async ({ where }) => rows.get(where[field]) ?? null),
    upsert: jest.fn(async ({ where, create, update }) =>
      rows.set(where[field], {
        ...(rows.get(where[field]) ?? create),
        ...update,
      }),
    ),
  });
  const prisma = {
    game: table(games, 'id'),
    gameList: table(lists, 'key'),
    $transaction: jest.fn((work) => Promise.all(work)),
  } as unknown as PrismaService;

  beforeEach(() => {
    jest.resetAllMocks();
    games.clear();
    lists.clear();
    now = NOW;
    Object.assign(prisma, {
      game: table(games, 'id'),
      gameList: table(lists, 'key'),
      $transaction: jest.fn((work) => Promise.all(work)),
    });
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('keeps a released game for 30 days', async () => {
    find.mockResolvedValue([game('1')]);
    await loadMedia(prisma, 'game', '1', false);
    now += 29 * DAY;
    await loadMedia(prisma, 'game', '1', false);
    expect(find).toHaveBeenCalledTimes(1);
    now += 2 * DAY;
    await loadMedia(prisma, 'game', '1', false);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it.each([null, '2027-06-01T00:00:00.000Z'])(
    'checks a game releasing on %s again after 6 hours',
    async (date) => {
      find.mockResolvedValue([game('1', date)]);
      await loadMedia(prisma, 'game', '1', false);
      now += 5 * HOUR;
      await loadMedia(prisma, 'game', '1', false);
      expect(find).toHaveBeenCalledTimes(1);
      now += 2 * HOUR;
      await loadMedia(prisma, 'game', '1', false);
      expect(find).toHaveBeenCalledTimes(2);
    },
  );

  it('uses the saved game while IGDB is down', async () => {
    find.mockResolvedValueOnce([game('1')]);
    await loadMedia(prisma, 'game', '1', false);
    now += 40 * DAY;
    find.mockRejectedValue(new Error('Down'));
    expect((await loadMedia(prisma, 'game', '1', false)).title).toBe('Game 1');
    await expect(loadMedia(prisma, 'game', '2', false)).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });

  it('reports missing games and never sends a malformed id', async () => {
    find.mockResolvedValue([]);
    await expect(
      loadMedia(prisma, 'game', '404', false),
    ).rejects.toBeInstanceOf(NotFoundException);
    find.mockClear();
    await expect(
      loadMedia(prisma, 'game', '1); fields *', false),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(find).not.toHaveBeenCalled();
  });

  it('hides 18+ games from people who don’t show NSFW', async () => {
    find.mockResolvedValue([game('1', null, { isAdult: true })]);
    await expect(loadMedia(prisma, 'game', '1', false)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect((await loadMedia(prisma, 'game', '1', true)).isAdult).toBe(true);
  });

  it('still asks the library for anime', async () => {
    jest.mocked(getMedia).mockResolvedValue(game('9'));
    await loadMedia(prisma, 'anime', '9', true);
    expect(getMedia).toHaveBeenCalledWith('anime', '9', true);
    expect(find).not.toHaveBeenCalled();
  });

  it('loads many games in batches', async () => {
    find.mockImplementation(async (ids) => ids.map((id) => game(id)));
    const ids = Array.from({ length: 150 }, (_, index) => String(index + 1));
    expect((await getGames(prisma, [...ids, '1'])).size).toBe(150);
    expect(find.mock.calls.map(([batch]) => batch.length)).toEqual([100, 50]);
  });

  it('refreshes lists daily and keeps the old one when IGDB fails or is empty', async () => {
    list.mockResolvedValueOnce([game('1')]);
    await getGameList(prisma, 'top', false);
    await getGameList(prisma, 'top', false);
    expect(list).toHaveBeenCalledTimes(1);

    now += 2 * DAY;
    list.mockRejectedValueOnce(new Error('Down')).mockResolvedValueOnce([]);
    expect(await getGameList(prisma, 'top', false)).toHaveLength(1);
    expect(await getGameList(prisma, 'top', false)).toHaveLength(1);

    list.mockRejectedValueOnce(new Error('Down'));
    await expect(getGameList(prisma, 'top', true)).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });

  it('only has the last, current and next season', async () => {
    jest.mocked(seasonIgdb).mockResolvedValue([game('1')]);
    expect(await getGameSeason(prisma, '2027-winter', false)).toMatchObject({
      season: 'winter',
      year: 2027,
      startsAt: '2027-01-01T00:00:00.000Z',
      endsAt: '2027-04-01T00:00:00.000Z',
    });
    await getGameSeason(prisma, '2026-summer', false);
    await expect(
      getGameSeason(prisma, '2027-spring', false),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('searches with whichever source still works', async () => {
    const found = { anime: [game('9')], manga: [], game: [game('8')] };
    jest.mocked(searchMedia).mockResolvedValue(found);
    jest.mocked(searchIgdb).mockResolvedValueOnce([game('1')]);
    expect(await searchTitles('x', false)).toEqual({
      ...found,
      game: [game('1')],
    });

    jest.mocked(searchIgdb).mockRejectedValueOnce(new Error('Down'));
    expect((await searchTitles('x', false)).game).toEqual([]);

    jest.mocked(searchMedia).mockRejectedValue(new Error('Down'));
    jest.mocked(searchIgdb).mockResolvedValueOnce([game('1')]);
    expect((await searchTitles('x', false)).game).toHaveLength(1);

    jest.mocked(searchIgdb).mockRejectedValueOnce(new Error('Down'));
    await expect(searchTitles('x', false)).rejects.toThrow('Down');
  });
});
