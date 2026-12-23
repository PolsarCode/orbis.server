import { Prisma } from '../../prisma/generated/client';
import { PrismaService } from '../prisma.service';
import { asJson, getGamesOrFail } from './games';
import { IGDB_IMAGE_URL } from './igdb-api';
import { Chart, getChart } from './library-api';

const CHARTS_IMPORTED = 'igdb-charts-imported';
const IGDB_IMAGES = `${IGDB_IMAGE_URL}/%`;
const NOTICE_LINK = '/library/game/';

let importing: Promise<void> | null = null;

async function savedCharts(adult: boolean) {
  const charts: Chart[] = [];
  let week: string | undefined;
  do {
    const chart = await getChart('game', week, adult);
    charts.push(chart);
    week = chart.previousWeek ?? undefined;
  } while (week);
  return charts.map((chart) => ({ adult, chart }));
}

async function copyCharts(prisma: PrismaService) {
  const done = await prisma.setting.findUnique({
    where: { key: CHARTS_IMPORTED },
  });
  if (done) return;

  const charts = (
    await Promise.all([savedCharts(false), savedCharts(true)])
  ).flat();
  const games = await getGamesOrFail(
    prisma,
    charts.flatMap(({ chart }) =>
      chart.entries.map(({ media }) => media.sourceId),
    ),
  );

  await prisma.$transaction([
    prisma.gameChart.createMany({
      data: charts.map(({ adult, chart }) => ({
        week: chart.week,
        adult,
        previousWeek: chart.previousWeek,
        entries: asJson(
          chart.entries.map((entry) => {
            const game = games.get(entry.media.sourceId);
            return {
              ...entry,
              media: {
                ...entry.media,
                coverImage: game?.coverImage ?? null,
                bannerImage: game?.bannerImage ?? null,
              },
            };
          }),
        ),
        createdAt: new Date(chart.updatedAt),
      })),
      skipDuplicates: true,
    }),
    prisma.setting.upsert({
      where: { key: CHARTS_IMPORTED },
      create: { key: CHARTS_IMPORTED, value: 'true' },
      update: {},
    }),
  ]);
}

export function importGameCharts(prisma: PrismaService) {
  importing ??= copyCharts(prisma).finally(() => {
    importing = null;
  });
  return importing;
}

export async function replaceGameImages(prisma: PrismaService) {
  const rows = await prisma.$queryRaw<{ sourceId: string }[]>`
    SELECT "sourceId" FROM "LibraryEntry"
    WHERE "mediaType" = 'game' AND "coverImage" NOT LIKE ${IGDB_IMAGES}
    UNION
    SELECT substr("link", ${NOTICE_LINK.length + 1}::int) FROM "Notification"
    WHERE "type" IN ('game_released', 'game_date')
      AND "imageUrl" NOT LIKE ${IGDB_IMAGES}
      AND "link" LIKE ${`${NOTICE_LINK}%`}`;
  if (rows.length === 0) return 0;

  const ids = rows.map(({ sourceId }) => sourceId);
  const games = await getGamesOrFail(prisma, ids);
  const covers = Prisma.join(
    ids.map(
      (id) =>
        Prisma.sql`(${id}::text, ${games.get(id)?.coverImage ?? null}::text)`,
    ),
  );
  await prisma.$transaction([
    prisma.$executeRaw`
      UPDATE "LibraryEntry" AS entry SET "coverImage" = game.cover
      FROM (VALUES ${covers}) AS game(id, cover)
      WHERE entry."mediaType" = 'game' AND entry."sourceId" = game.id
        AND entry."coverImage" NOT LIKE ${IGDB_IMAGES}`,
    prisma.$executeRaw`
      UPDATE "Notification" AS notice SET "imageUrl" = game.cover
      FROM (VALUES ${covers}) AS game(id, cover)
      WHERE notice."type" IN ('game_released', 'game_date')
        AND notice."link" = ${NOTICE_LINK} || game.id
        AND notice."imageUrl" NOT LIKE ${IGDB_IMAGES}`,
  ]);
  return ids.length;
}
