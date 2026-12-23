import { getGames } from './games';
import { LibraryNoticesService } from './library-notices.service';
import { PrismaService } from '../prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

jest.mock('./games', () => ({
  ...jest.requireActual('./games'),
  getGames: jest.fn(),
}));

const NOW = Date.parse('2026-11-14T12:00:00.000Z');

function entry(
  id: number,
  sourceId: string,
  extra: Partial<{ createdAt: Date; userId: number }> = {},
) {
  return {
    id,
    userId: 4,
    mediaType: 'game',
    sourceId,
    title: `Title ${sourceId}`,
    coverImage: `${sourceId}.webp`,
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    ...extra,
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

describe('Catalog release notifications', () => {
  let games: ReturnType<typeof entry>[];
  let notices: { entryId: number; kind: string; key: string }[];
  let lastSeen: { entryId: number; key: string }[];
  let profiles: Map<string, unknown>;
  const notify = jest.fn();
  const prisma = {
    libraryEntry: {
      findMany: jest.fn(() => Promise.resolve(games)),
    },
    libraryNotice: {
      findMany: jest.fn(() => Promise.resolve(lastSeen)),
      upsert: jest.fn(),
      createManyAndReturn: jest.fn(({ data }) => {
        const fresh = data.filter(
          (row: { entryId: number; kind: string; key: string }) =>
            !notices.some(
              (notice) =>
                notice.entryId === row.entryId &&
                notice.kind === row.kind &&
                notice.key === row.key,
            ),
        );
        notices.push(...fresh);
        return Promise.resolve(fresh);
      }),
    },
  };
  let service: LibraryNoticesService;

  const sent = () =>
    notify.mock.calls.flatMap(([items]) =>
      items.map(({ type, message }: { type: string; message: string }) => [
        type,
        message,
      ]),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    games = [];
    notices = [];
    lastSeen = [];
    profiles = new Map();
    (getGames as jest.Mock).mockImplementation(async () => profiles);
    jest.spyOn(Date, 'now').mockImplementation(() => NOW);
    service = new LibraryNoticesService(
      prisma as unknown as PrismaService,
      { notify } as unknown as NotificationsService,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('remembers a game’s first known date without telling anyone', async () => {
    games = [entry(1, '10')];
    profiles.set('10', game('10', '2027-03-04T00:00:00.000Z', 'day'));

    await service.check();

    expect(prisma.libraryNotice.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          entryId: 1,
          kind: 'game_date',
          key: 'day:2027-03-04T00:00:00.000Z',
        },
      }),
    );
    expect(sent()).toEqual([]);
  });

  it('announces when a planned game gets an exact date', async () => {
    games = [entry(1, '10')];
    lastSeen = [{ entryId: 1, key: 'quarter:2027-01-01T00:00:00.000Z' }];
    profiles.set('10', game('10', '2027-03-04T00:00:00.000Z', 'day'));

    await service.check();

    expect(sent()).toEqual([
      ['game_date', 'Title 10 comes out on Mar 4, 2027'],
    ]);
  });

  it('tells planners when a game comes out', async () => {
    games = [
      entry(1, '10'),
      entry(2, '11', {
        createdAt: new Date('2026-11-14T08:00:00.000Z'),
      }),
    ];
    lastSeen = [
      { entryId: 1, key: 'day:2026-11-14T00:00:00.000Z' },
      { entryId: 2, key: 'day:2026-11-14T00:00:00.000Z' },
    ];
    profiles.set('10', game('10', '2026-11-14T00:00:00.000Z', 'day'));
    profiles.set('11', game('11', '2026-11-14T00:00:00.000Z', 'day'));

    await service.check();

    expect(sent()).toEqual([['game_released', 'Title 10 is out now']]);
  });

  it('skips games IGDB can’t load', async () => {
    games = [entry(1, '404')];

    await service.check();

    expect(prisma.libraryNotice.upsert).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
});
