import { PrismaService } from '../prisma.service';
import { importGameCharts } from './game-import';
import { getGamesOrFail } from './games';
import { Chart, getChart, Media } from './library-api';

jest.mock('./games', () => ({
  ...jest.requireActual('./games'),
  getGamesOrFail: jest.fn(),
}));
jest.mock('./library-api', () => ({
  ...jest.requireActual('./library-api'),
  getChart: jest.fn(),
}));

const chart = (week: string, previousWeek: string | null) =>
  ({
    week,
    previousWeek,
    updatedAt: '2026-12-21T00:00:00.000Z',
    entries: [
      {
        rank: 1,
        media: { sourceId: '1', title: 'One', coverImage: 'library.webp' },
      },
    ],
  }) as Chart;

describe('Importing game charts', () => {
  const prisma = {
    setting: { findUnique: jest.fn(), upsert: jest.fn() },
    gameChart: { createMany: jest.fn() },
    $transaction: jest.fn(),
  };
  const run = () => importGameCharts(prisma as unknown as PrismaService);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.setting.findUnique.mockResolvedValue(null);
    jest
      .mocked(getChart)
      .mockImplementation(async (_type, week, adult) =>
        week || adult ? chart('2026-W51', null) : chart('2026-W52', '2026-W51'),
      );
    jest
      .mocked(getGamesOrFail)
      .mockResolvedValue(
        new Map([['1', { coverImage: 'igdb.jpg' } as unknown as Media]]),
      );
  });

  it('copies every week with IGDB images, sharing one run', async () => {
    await Promise.all([run(), run()]);

    expect(prisma.gameChart.createMany).toHaveBeenCalledTimes(1);
    const [{ data, skipDuplicates }] =
      prisma.gameChart.createMany.mock.calls[0];
    expect(skipDuplicates).toBe(true);
    expect(
      data.map(({ week, adult }: { week: string; adult: boolean }) => [
        week,
        adult,
      ]),
    ).toEqual([
      ['2026-W52', false],
      ['2026-W51', false],
      ['2026-W51', true],
    ]);
    expect(data[0].entries[0].media).toEqual({
      sourceId: '1',
      title: 'One',
      coverImage: 'igdb.jpg',
      bannerImage: null,
    });
  });

  it('does nothing once the charts are in', async () => {
    prisma.setting.findUnique.mockResolvedValue({ key: 'done' });
    await run();
    expect(getChart).not.toHaveBeenCalled();
  });

  it('saves nothing when a week can’t be loaded, and can try again', async () => {
    jest.mocked(getChart).mockRejectedValueOnce(new Error('Down'));
    await expect(run()).rejects.toThrow('Down');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    await run();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
