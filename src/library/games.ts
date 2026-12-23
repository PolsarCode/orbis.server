import {
  BadGatewayException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { MediaType, Prisma } from '../../prisma/generated/client';
import { DAY, HOUR } from '../common/throttle';
import { PrismaService } from '../prisma.service';
import { findIgdbGames, listIgdb, searchIgdb, seasonIgdb } from './igdb-api';
import {
  ADULT_CONTENT,
  getMedia,
  Media,
  MediaList,
  searchMedia,
  Season,
  SeasonName,
} from './library-api';

const logger = new Logger('Games');
const BATCH = 100;
const SEARCH_SIZE = 6;
const RELEASED_LIFETIME_MS = 30 * DAY;
const UNRELEASED_LIFETIME_MS = 6 * HOUR;
const LIST_LIFETIME_MS = DAY;
const SEASONS: SeasonName[] = ['winter', 'spring', 'summer', 'fall'];

export const gamesUnavailable = () =>
  new BadGatewayException('Game details are unavailable right now');

export const asJson = (value: unknown) => value as Prisma.InputJsonValue;

function lifetime(media: Media, now: number) {
  const { releaseDate, releaseDatePrecision } = media.details ?? {};
  if (typeof releaseDate !== 'string') return UNRELEASED_LIFETIME_MS;
  const settled = releaseDatePrecision === 'day' ? 0 : 365 * DAY;
  return Date.parse(releaseDate) + settled <= now
    ? RELEASED_LIFETIME_MS
    : UNRELEASED_LIFETIME_MS;
}

async function load(prisma: PrismaService, ids: string[]) {
  const now = Date.now();
  const wanted = [...new Set(ids)].filter((id) => /^[1-9]\d{0,9}$/.test(id));
  const rows = await prisma.game.findMany({ where: { id: { in: wanted } } });
  const games = new Map(
    rows.map(({ id, data }) => [id, data as unknown as Media]),
  );
  const fresh = new Set(
    rows
      .filter(
        ({ data, fetchedAt }) =>
          now - fetchedAt.getTime() < lifetime(data as unknown as Media, now),
      )
      .map(({ id }) => id),
  );
  const due = wanted.filter((id) => !fresh.has(id));
  let failed = false;

  for (let start = 0; start < due.length; start += BATCH) {
    try {
      const found = await findIgdbGames(due.slice(start, start + BATCH));
      const fetchedAt = new Date(now);
      await prisma.$transaction(
        found.map((media) => {
          const data = asJson(media);
          return prisma.game.upsert({
            where: { id: media.sourceId },
            create: { id: media.sourceId, data, fetchedAt },
            update: { data, fetchedAt },
          });
        }),
      );
      for (const media of found) games.set(media.sourceId, media);
    } catch (error) {
      failed = true;
      logger.warn(`Couldn’t load games: ${(error as Error).message}`);
      break;
    }
  }
  return { games, failed };
}

export async function getGames(prisma: PrismaService, ids: string[]) {
  return (await load(prisma, ids)).games;
}

export async function getGamesOrFail(prisma: PrismaService, ids: string[]) {
  const { games, failed } = await load(prisma, ids);
  if (failed) throw gamesUnavailable();
  return games;
}

export async function loadMedia(
  prisma: PrismaService,
  type: MediaType,
  sourceId: string,
  adult: boolean,
): Promise<Media> {
  if (type !== 'game') return getMedia(type, sourceId, adult);
  const { games, failed } = await load(prisma, [sourceId]);
  const media = games.get(sourceId);
  if (!media) {
    throw failed
      ? gamesUnavailable()
      : new NotFoundException('Title not found');
  }
  if (media.isAdult && !adult) throw new ForbiddenException(ADULT_CONTENT);
  return media;
}

export async function searchTitles(q: string, adult: boolean) {
  const [library, games] = await Promise.allSettled([
    searchMedia(q, adult),
    searchIgdb(q, SEARCH_SIZE, adult),
  ]);
  if (games.status === 'rejected') {
    logger.warn(`Game search failed: ${(games.reason as Error).message}`);
    if (library.status === 'rejected') throw library.reason;
  }
  return {
    anime: library.status === 'fulfilled' ? library.value.anime : [],
    manga: library.status === 'fulfilled' ? library.value.manga : [],
    game: games.status === 'fulfilled' ? games.value : [],
  };
}

async function savedList(
  prisma: PrismaService,
  name: string,
  adult: boolean,
  fetchItems: () => Promise<Media[]>,
) {
  const key = adult ? `${name}:adult` : name;
  const row = await prisma.gameList.findUnique({ where: { key } });
  const saved = row && {
    items: row.items as unknown as Media[],
    fetchedAt: row.fetchedAt,
  };
  if (saved && Date.now() - saved.fetchedAt.getTime() < LIST_LIFETIME_MS) {
    return saved;
  }

  let items: Media[];
  try {
    items = await fetchItems();
  } catch (error) {
    logger.warn(`Couldn’t load ${key} games: ${(error as Error).message}`);
    if (saved) return saved;
    throw gamesUnavailable();
  }
  if (items.length === 0 && saved) return saved;

  const fetchedAt = new Date(Date.now());
  const data = { items: asJson(items), fetchedAt };
  await prisma.gameList.upsert({
    where: { key },
    create: { key, ...data },
    update: data,
  });
  return { items, fetchedAt };
}

export async function getGameList(
  prisma: PrismaService,
  list: MediaList,
  adult: boolean,
) {
  return (await savedList(prisma, list, adult, () => listIgdb(list, adult)))
    .items;
}

export async function getGameSeason(
  prisma: PrismaService,
  id: string,
  adult: boolean,
): Promise<Season> {
  const [yearText, season] = id.split('-') as [string, SeasonName];
  const year = Number(yearText);
  const index = SEASONS.indexOf(season);
  const now = new Date(Date.now());
  const current = now.getUTCFullYear() * 4 + Math.floor(now.getUTCMonth() / 3);
  if (index < 0 || !(Math.abs(year * 4 + index - current) <= 1)) {
    throw new NotFoundException('Season not found');
  }

  const startsAt = new Date(Date.UTC(year, index * 3, 1));
  const endsAt = new Date(Date.UTC(year, index * 3 + 3, 1));
  const { items, fetchedAt } = await savedList(
    prisma,
    `season:${id}`,
    adult,
    () => seasonIgdb(startsAt, endsAt, adult),
  );
  return {
    type: 'GAME',
    season,
    year,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    items,
    updatedAt: fetchedAt.toISOString(),
  };
}
