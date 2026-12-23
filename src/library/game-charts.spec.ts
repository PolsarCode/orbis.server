import { BadGatewayException, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../prisma/generated/client';
import { PrismaService } from '../prisma.service';
import { getGameChart, isoWeek, rankGames } from './game-charts';
import { importGameCharts } from './game-import';
import { listIgdb } from './igdb-api';
import { ChartEntry, Media } from './library-api';

jest.mock('./igdb-api');
jest.mock('./game-import', () => ({ importGameCharts: jest.fn() }));

const media = (id: string) => ({ id, title: id }) as Media;
const entry = (id: string, rank: number, weeksOnChart = 1) =>
  ({ media: media(id), rank, weeksOnChart }) as ChartEntry;

describe('Weekly game charts', () => {
  type Row = {
    week: string;
    adult: boolean;
    previousWeek: string | null;
    entries: ChartEntry[];
    createdAt: Date;
  };
  let rows: Row[];
  const trending = jest.mocked(listIgdb);
  const imported = jest.mocked(importGameCharts);
  const find = (key: { week: string; adult: boolean }) =>
    rows.find((row) => row.week === key.week && row.adult === key.adult);
  const gameChart = {
    findUnique: jest.fn(async ({ where }) => find(where.week_adult) ?? null),
    findUniqueOrThrow: jest.fn(async ({ where }) => find(where.week_adult)!),
    findMany: jest.fn(async ({ where }) =>
      rows
        .filter((row) => row.adult === where.adult && row.week < where.week.lt)
        .sort((a, b) => a.week.localeCompare(b.week)),
    ),
    findFirst: jest.fn(
      async ({ where }) =>
        rows
          .filter(
            (row) => row.adult === where.adult && row.week > where.week.gt,
          )
          .sort((a, b) => a.week.localeCompare(b.week))[0] ?? null,
    ),
    create: jest.fn(async ({ data }) => {
      if (find(data))
        throw new Prisma.PrismaClientKnownRequestError('Taken', {
          code: 'P2002',
          clientVersion: 'test',
        });
      const row = { ...data, createdAt: new Date() };
      rows.push(row);
      return row;
    }),
  };
  const prisma = { gameChart } as unknown as PrismaService;
  const save = (week: string, entries: ChartEntry[], previousWeek = null) =>
    rows.push({
      week,
      adult: false,
      previousWeek,
      entries,
      createdAt: new Date(),
    });

  beforeEach(() => {
    jest.clearAllMocks();
    rows = [];
    imported.mockResolvedValue(undefined);
    trending.mockResolvedValue([media('b'), media('a'), media('c')]);
    jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse('2026-12-24T12:00:00.000Z'));
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['2026-12-28', '2026-W53'],
    ['2027-01-03', '2026-W53'],
    ['2027-01-04', '2027-W01'],
    ['2024-12-30', '2025-W01'],
  ])('puts %s in %s', (date, week) => {
    expect(isoWeek(new Date(date))).toBe(week);
  });

  it('compares each game with earlier weeks', () => {
    const ranked = rankGames(
      [media('b'), media('a'), media('d'), media('c')],
      [[entry('c', 1)], [entry('a', 1, 4), entry('b', 2, 2), entry('d', 3)]],
    );
    expect(
      ranked.map((item) => [
        item.media.id,
        item.previousRank,
        item.movement,
        item.weeksOnChart,
        item.peak,
      ]),
    ).toEqual([
      ['b', 2, 'up', 3, 1],
      ['a', 1, 'down', 5, 1],
      ['d', 3, 'same', 2, 3],
      ['c', null, 'new', 1, 1],
    ]);
  });

  it('builds this week’s chart once and links the weeks', async () => {
    save('2026-W51', [entry('a', 1)]);
    const chart = await getGameChart(prisma, undefined, false);
    await getGameChart(prisma, '2026-W52', false);

    expect(chart).toMatchObject({
      week: '2026-W52',
      previousWeek: '2026-W51',
      nextWeek: null,
      startsAt: '2026-12-21T00:00:00.000Z',
      endsAt: '2026-12-28T00:00:00.000Z',
    });
    expect(trending).toHaveBeenCalledTimes(1);
    expect((await getGameChart(prisma, '2026-W51', false)).nextWeek).toBe(
      '2026-W52',
    );
  });

  it('uses the same chart when two requests build it together', async () => {
    trending
      .mockResolvedValueOnce([media('first')])
      .mockResolvedValueOnce([media('second')]);
    const [one, two] = await Promise.all([
      getGameChart(prisma, undefined, false),
      getGameChart(prisma, undefined, false),
    ]);
    expect(rows).toHaveLength(1);
    expect(one.entries).toEqual(two.entries);
  });

  it('uses an imported chart instead of building its own', async () => {
    imported.mockImplementationOnce(async () => {
      save('2026-W52', [entry('imported', 1)]);
    });
    const chart = await getGameChart(prisma, undefined, false);
    expect(chart.entries[0].media.id).toBe('imported');
    expect(trending).not.toHaveBeenCalled();
  });

  it('saves nothing when the import or IGDB fails, or IGDB is empty', async () => {
    imported.mockRejectedValueOnce(new Error('Down'));
    trending.mockRejectedValueOnce(new Error('Down')).mockResolvedValueOnce([]);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        getGameChart(prisma, undefined, false),
      ).rejects.toBeInstanceOf(BadGatewayException);
    }
    expect(rows).toEqual([]);
  });

  it.each(['2026-W53', '2026-W40', '2026-W99', 'latest'])(
    'has no chart for %s',
    async (week) => {
      await expect(getGameChart(prisma, week, false)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(trending).not.toHaveBeenCalled();
    },
  );
});
