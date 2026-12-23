import { TwitchAppToken, twitchCredentials } from '../common/twitch-app-token';
import { DAY } from '../common/throttle';
import { IgdbQueue } from './igdb-queue';
import type { Media, MediaList, SteamMatch } from './library-api';

const API_URL = 'https://api.igdb.com/v4';
export const IGDB_IMAGE_URL = 'https://images.igdb.com/igdb/image/upload';
const TIMEOUT_MS = 8_000;
const ATTEMPTS = 3;
const RETRY_MS = 1_000;
const EROTIC_THEME_ID = 42;
const STEAM_SOURCE_ID = 1;
const MAIN_GAME_TYPE = 0;
const VISITS_POPULARITY = 1;
const NEW_RELEASE_DAYS = 90;
const TOP_MIN_RATINGS = 300;
const LIST_SIZE = 20;
const SEASON_QUERY_SIZE = 50;
const DATE_PRECISIONS = [
  'day',
  'month',
  'year',
  'quarter',
  'quarter',
  'quarter',
  'quarter',
] as const;

const FIELDS = [
  'name',
  'alternative_names.name',
  'summary',
  'url',
  'cover.image_id',
  'artworks.image_id',
  'screenshots.image_id',
  'first_release_date',
  'genres.name',
  'themes.name',
  'total_rating',
  'game_status.status',
  'platforms.name',
  'involved_companies.company.name',
  'involved_companies.developer',
  'involved_companies.publisher',
  'external_games.uid',
  'external_games.external_game_source',
  'release_dates.date',
  'release_dates.date_format',
].join(',');

type IgdbImage = { image_id: string };

type IgdbGame = {
  id: number;
  name: string;
  alternative_names?: { name: string }[];
  summary?: string;
  url?: string;
  cover?: IgdbImage;
  artworks?: IgdbImage[];
  screenshots?: IgdbImage[];
  first_release_date?: number;
  genres?: { name: string }[];
  themes?: { id: number; name: string }[];
  total_rating?: number;
  game_status?: { status: string };
  platforms?: { name: string }[];
  involved_companies?: {
    company: { name: string };
    developer: boolean;
    publisher: boolean;
  }[];
  external_games?: { uid?: string; external_game_source?: number }[];
  release_dates?: { date?: number; date_format?: number }[];
};

type IgdbSteamGame = {
  uid: string;
  game?: {
    id: number;
    name: string;
    game_type?: number;
    cover?: IgdbImage;
    first_release_date?: number;
    themes?: number[];
  };
};

const token = new TwitchAppToken();
const queue = new IgdbQueue();

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function query<T>(endpoint: string, body: string): Promise<T[]> {
  const credentials = twitchCredentials();
  if (!credentials) {
    throw new Error('TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET must be set');
  }

  for (let attempt = 1; ; attempt += 1) {
    const response = await queue.run(async () =>
      fetch(`${API_URL}/${endpoint}`, {
        method: 'POST',
        headers: {
          'Client-ID': credentials.clientId,
          Authorization: `Bearer ${await token.get(credentials)}`,
          Accept: 'application/json',
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    );
    if (response.ok) return (await response.json()) as T[];
    if (response.status === 401) token.clear();
    if (![401, 429].includes(response.status) || attempt === ATTEMPTS) {
      throw new Error(`IGDB ${endpoint} failed with ${response.status}`);
    }
    if (response.status === 429) await wait(RETRY_MS * attempt);
  }
}

const queryGames = (body: string) => query<IgdbGame>('games', body);

const imageUrl = (image: IgdbImage | undefined, size: string) =>
  image ? `${IGDB_IMAGE_URL}/${size}/${image.image_id}.jpg` : null;

const yearOf = (seconds: number | undefined) =>
  seconds ? new Date(seconds * 1000).getUTCFullYear() : null;

function releasePrecision(game: IgdbGame) {
  const format = game.release_dates?.find(
    ({ date }) => date === game.first_release_date,
  )?.date_format;
  return format === undefined ? null : (DATE_PRECISIONS[format] ?? null);
}

const baseFilters = (adult: boolean) => [
  `game_type = ${MAIN_GAME_TYPE}`,
  ...(adult ? [] : [`themes != (${EROTIC_THEME_ID})`]),
];

function toMedia(game: IgdbGame): Media {
  const companies = game.involved_companies ?? [];
  const steamAppId = game.external_games?.find(
    ({ uid, external_game_source }) =>
      external_game_source === STEAM_SOURCE_ID && uid,
  )?.uid;
  const released = game.first_release_date;

  return {
    id: `GAME_${game.id}`,
    type: 'GAME',
    sourceId: String(game.id),
    title: game.name,
    altTitles: (game.alternative_names ?? []).map(({ name }) => name),
    synopsis: game.summary ?? null,
    coverImage: imageUrl(game.cover, 't_cover_big'),
    bannerImage: imageUrl(
      game.artworks?.[0] ?? game.screenshots?.[0],
      't_1080p',
    ),
    year: yearOf(released),
    status: game.game_status?.status ?? null,
    genres: [...(game.genres ?? []), ...(game.themes ?? [])].map(
      ({ name }) => name,
    ),
    score:
      game.total_rating === undefined
        ? null
        : Math.round(game.total_rating) / 10,
    isAdult: (game.themes ?? []).some(({ id }) => id === EROTIC_THEME_ID),
    source: {
      provider: 'igdb',
      url: game.url ?? `https://www.igdb.com/games/${game.id}`,
    },
    details: {
      platforms: (game.platforms ?? []).map(({ name }) => name),
      developers: companies
        .filter(({ developer }) => developer)
        .map(({ company }) => company.name),
      publishers: companies
        .filter(({ publisher }) => publisher)
        .map(({ company }) => company.name),
      releaseDate: released ? new Date(released * 1000).toISOString() : null,
      releaseDatePrecision: released ? releasePrecision(game) : null,
      steamUrl: steamAppId
        ? `https://store.steampowered.com/app/${steamAppId}`
        : null,
    },
  };
}

export async function searchIgdb(q: string, limit: number, adult: boolean) {
  const escaped = q.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const filter = adult ? '' : ` where themes != (${EROTIC_THEME_ID});`;
  const games = await queryGames(
    `search "${escaped}"; fields ${FIELDS};${filter} limit ${limit};`,
  );
  return games.map(toMedia);
}

export async function findIgdbGames(ids: string[]) {
  if (ids.length === 0) return [];
  const games = await queryGames(
    `fields ${FIELDS}; where id = (${ids.join(',')}); limit ${ids.length};`,
  );
  return games.map(toMedia);
}

async function trendingGames(filters: string[]) {
  const popular = await query<{ game_id: number }>(
    'popularity_primitives',
    `fields game_id,value; where popularity_type = ${VISITS_POPULARITY}; sort value desc; limit ${LIST_SIZE * 3};`,
  );
  const ids = [...new Set(popular.map(({ game_id }) => game_id))];
  if (ids.length === 0) return [];

  const games = await queryGames(
    `fields ${FIELDS}; where id = (${ids.join(',')}) & ${filters.join(' & ')}; limit ${ids.length};`,
  );
  const byId = new Map(games.map((game) => [game.id, game]));
  return ids.flatMap((id) => byId.get(id) ?? []).slice(0, LIST_SIZE);
}

export async function listIgdb(list: MediaList, adult: boolean) {
  const filters = baseFilters(adult);
  if (list === 'trending') return (await trendingGames(filters)).map(toMedia);

  const now = Math.floor(Date.now() / 1000);
  const { where, sort } = {
    season: {
      where: [
        `first_release_date >= ${now - (NEW_RELEASE_DAYS * DAY) / 1000}`,
        `first_release_date <= ${now}`,
      ],
      sort: 'hypes desc',
    },
    top: {
      where: [`total_rating_count >= ${TOP_MIN_RATINGS}`],
      sort: 'total_rating desc',
    },
    upcoming: { where: [`first_release_date > ${now}`], sort: 'hypes desc' },
  }[list];
  const games = await queryGames(
    `fields ${FIELDS}; where ${[...where, ...filters].join(' & ')}; sort ${sort}; limit ${LIST_SIZE};`,
  );
  return games.map(toMedia);
}

export async function seasonIgdb(startsAt: Date, endsAt: Date, adult: boolean) {
  const where = [
    `first_release_date >= ${startsAt.getTime() / 1000}`,
    `first_release_date < ${endsAt.getTime() / 1000}`,
    ...baseFilters(adult),
  ];
  const games = await queryGames(
    `fields ${FIELDS}; where ${where.join(' & ')}; sort hypes desc; limit ${SEASON_QUERY_SIZE};`,
  );
  return games
    .filter((game) => {
      const precision = releasePrecision(game);
      return precision !== null && precision !== 'year';
    })
    .slice(0, LIST_SIZE)
    .map(toMedia);
}

export async function matchSteamGames(appIds: string[]) {
  const uids = appIds.filter((appId) => /^\d{1,10}$/.test(appId));
  if (uids.length === 0) return {};
  const rows = await query<IgdbSteamGame>(
    'external_games',
    `fields uid,game.name,game.game_type,game.cover.image_id,game.first_release_date,game.themes; where external_game_source = ${STEAM_SOURCE_ID} & uid = (${uids.map((uid) => `"${uid}"`).join(',')}); limit 500;`,
  );
  const matches: Record<string, SteamMatch> = {};
  const mainGames = new Set<string>();

  for (const { uid, game } of rows) {
    if (!game) continue;
    const main = game.game_type === MAIN_GAME_TYPE;
    if (matches[uid] && (mainGames.has(uid) || !main)) continue;
    matches[uid] = {
      id: `GAME_${game.id}`,
      sourceId: String(game.id),
      title: game.name,
      coverImage: imageUrl(game.cover, 't_cover_big'),
      year: yearOf(game.first_release_date),
      isAdult: (game.themes ?? []).includes(EROTIC_THEME_ID),
    };
    if (main) mainGames.add(uid);
  }
  return matches;
}
