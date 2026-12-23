import { Logger, NotFoundException } from '@nestjs/common';
import { GameChart } from '../../prisma/generated/client';
import { isUniqueViolation } from '../common/prisma-errors';
import { DAY } from '../common/throttle';
import { PrismaService } from '../prisma.service';
import { importGameCharts } from './game-import';
import { asJson, gamesUnavailable } from './games';
import { listIgdb } from './igdb-api';
import { Chart, ChartEntry, Media } from './library-api';

const logger = new Logger('GameCharts');
const WEEK = 7 * DAY;

function mondayOf(date: Date) {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() - ((date.getUTCDay() + 6) % 7),
    ),
  );
}

export function isoWeek(date: Date) {
  const thursday = new Date(mondayOf(date).getTime() + 3 * DAY);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / WEEK);
  return `${year}-W${String(week + 1).padStart(2, '0')}`;
}

function weekStart(id: string) {
  const match = /^(\d{4})-W(\d{2})$/.exec(id);
  if (!match) return null;
  const first = mondayOf(new Date(Date.UTC(Number(match[1]), 0, 4)));
  const start = new Date(first.getTime() + (Number(match[2]) - 1) * WEEK);
  return isoWeek(start) === id ? start : null;
}

const entriesOf = (chart: GameChart) =>
  chart.entries as unknown as ChartEntry[];

export function rankGames(items: Media[], earlier: ChartEntry[][]) {
  const previous = new Map(
    earlier.at(-1)?.map((entry) => [entry.media.id, entry]),
  );
  const peaks = new Map<string, number>();
  for (const { media, rank } of earlier.flat()) {
    peaks.set(media.id, Math.min(rank, peaks.get(media.id) ?? rank));
  }

  return items.map((media, index): ChartEntry => {
    const rank = index + 1;
    const last = previous.get(media.id);
    return {
      rank,
      previousRank: last?.rank ?? null,
      movement: !last
        ? 'new'
        : rank === last.rank
          ? 'same'
          : rank < last.rank
            ? 'up'
            : 'down',
      weeksOnChart: (last?.weeksOnChart ?? 0) + 1,
      peak: Math.min(rank, peaks.get(media.id) ?? rank),
      media,
    };
  });
}

async function buildChart(prisma: PrismaService, week: string, adult: boolean) {
  const key = { week_adult: { week, adult } };
  let items: Media[];
  try {
    await importGameCharts(prisma);
    const imported = await prisma.gameChart.findUnique({ where: key });
    if (imported) return imported;
    items = await listIgdb('trending', adult);
  } catch (error) {
    logger.warn(`Couldn’t build ${week}: ${(error as Error).message}`);
    throw gamesUnavailable();
  }
  if (items.length === 0) throw gamesUnavailable();

  const earlier = await prisma.gameChart.findMany({
    where: { adult, week: { lt: week } },
    orderBy: { week: 'asc' },
  });
  try {
    return await prisma.gameChart.create({
      data: {
        week,
        adult,
        previousWeek: earlier.at(-1)?.week ?? null,
        entries: asJson(rankGames(items, earlier.map(entriesOf))),
      },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return prisma.gameChart.findUniqueOrThrow({ where: key });
  }
}

export async function getGameChart(
  prisma: PrismaService,
  requested: string | undefined,
  adult: boolean,
): Promise<Chart> {
  const current = isoWeek(new Date(Date.now()));
  const week = requested || current;
  const startsAt = weekStart(week);
  if (!startsAt || week > current) {
    throw new NotFoundException('Chart not found');
  }

  const saved = await prisma.gameChart.findUnique({
    where: { week_adult: { week, adult } },
  });
  if (!saved && week !== current) {
    throw new NotFoundException('Chart not found');
  }
  const chart = saved ?? (await buildChart(prisma, week, adult));
  const next = await prisma.gameChart.findFirst({
    where: { adult, week: { gt: week } },
    orderBy: { week: 'asc' },
    select: { week: true },
  });

  return {
    type: 'GAME',
    week,
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + WEEK).toISOString(),
    previousWeek: chart.previousWeek,
    nextWeek: next?.week ?? null,
    entries: entriesOf(chart),
    updatedAt: chart.createdAt.toISOString(),
  };
}
