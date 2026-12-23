describe('IGDB API', () => {
  let igdb: typeof import('./igdb-api');
  let fetchMock: jest.SpyInstance;
  const environment = process.env;

  const reply = (status: number, body: unknown = []) =>
    ({
      status,
      ok: status >= 200 && status < 300,
      json: async () => body,
    }) as Response;
  const signedIn = () => reply(200, { access_token: 'app', expires_in: 5000 });
  const calls = () =>
    fetchMock.mock.calls
      .filter(([url]) => String(url).startsWith('https://api.igdb.com'))
      .map(([url, init]) => [String(url).split('/v4/')[1], init.body]);

  function answer(...replies: Response[]) {
    fetchMock.mockImplementation(async (url) =>
      String(url).includes('oauth2/token') ? signedIn() : replies.shift()!,
    );
  }

  beforeEach(async () => {
    process.env = {
      ...environment,
      TWITCH_CLIENT_ID: 'client',
      TWITCH_CLIENT_SECRET: 'secret',
    };
    fetchMock = jest.spyOn(global, 'fetch');
    jest.resetModules();
    igdb = await import('./igdb-api');
  });

  afterEach(() => {
    process.env = environment;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('turns an IGDB game into a title', async () => {
    const release = Date.UTC(2017, 1, 24) / 1000;
    answer(
      reply(200, [
        {
          id: 14593,
          name: 'Hollow Knight',
          alternative_names: [{ name: 'HK' }],
          summary: 'Bugs.',
          url: 'https://www.igdb.com/games/hollow-knight',
          cover: { image_id: 'cover' },
          screenshots: [{ image_id: 'shot' }],
          first_release_date: release,
          genres: [{ name: 'Platform' }],
          themes: [{ id: 1, name: 'Action' }],
          total_rating: 91.6,
          game_status: { status: 'Released' },
          platforms: [{ name: 'PC (Microsoft Windows)' }],
          involved_companies: [
            {
              company: { name: 'Team Cherry' },
              developer: true,
              publisher: false,
            },
          ],
          external_games: [{ uid: '367520', external_game_source: 1 }],
          release_dates: [{ date: release, date_format: 0 }],
        },
      ]),
    );

    expect(await igdb.findIgdbGames(['14593'])).toEqual([
      {
        id: 'GAME_14593',
        type: 'GAME',
        sourceId: '14593',
        title: 'Hollow Knight',
        altTitles: ['HK'],
        synopsis: 'Bugs.',
        coverImage:
          'https://images.igdb.com/igdb/image/upload/t_cover_big/cover.jpg',
        bannerImage:
          'https://images.igdb.com/igdb/image/upload/t_1080p/shot.jpg',
        year: 2017,
        status: 'Released',
        genres: ['Platform', 'Action'],
        score: 9.2,
        isAdult: false,
        source: {
          provider: 'igdb',
          url: 'https://www.igdb.com/games/hollow-knight',
        },
        details: {
          platforms: ['PC (Microsoft Windows)'],
          developers: ['Team Cherry'],
          publishers: [],
          releaseDate: '2017-02-24T00:00:00.000Z',
          releaseDatePrecision: 'day',
          steamUrl: 'https://store.steampowered.com/app/367520',
        },
      },
    ]);
  });

  it('leaves out 18+ games unless asked, and keeps quotes inside the search', async () => {
    answer(reply(200), reply(200));
    await igdb.searchIgdb('say "hi"; \\', 6, false);
    await igdb.searchIgdb('hi', 6, true);

    expect(calls()[0][1]).toContain('search "say \\"hi\\"; \\\\";');
    expect(calls()[0][1]).toContain('where themes != (42);');
    expect(calls()[1][1]).not.toContain('where');
  });

  it('keeps trending games in popularity order', async () => {
    answer(
      reply(200, [{ game_id: 2 }, { game_id: 1 }, { game_id: 2 }]),
      reply(200, [
        { id: 1, name: 'One' },
        { id: 2, name: 'Two' },
      ]),
    );
    const games = await igdb.listIgdb('trending', false);
    expect(games.map(({ title }) => title)).toEqual(['Two', 'One']);
  });

  it('leaves games with only a year out of a season', async () => {
    const date = Date.UTC(2027, 0, 1) / 1000;
    const game = (id: number, date_format: number) => ({
      id,
      name: `Game ${id}`,
      first_release_date: date,
      release_dates: [{ date, date_format }],
    });
    answer(reply(200, [game(1, 0), game(2, 2), game(3, 3), game(4, 7)]));
    const games = await igdb.seasonIgdb(
      new Date('2027-01-01'),
      new Date('2027-04-01'),
      false,
    );
    expect(games.map(({ sourceId }) => sourceId)).toEqual(['1', '3']);
  });

  it('prefers the main game when a Steam app matches several', async () => {
    answer(
      reply(200, [
        { uid: '10', game: { id: 1, name: 'Bundle', game_type: 3 } },
        { uid: '10', game: { id: 2, name: 'Game', game_type: 0 } },
        { uid: '10', game: { id: 3, name: 'Pack', game_type: 13 } },
        { uid: '11' },
      ]),
    );
    const matches = await igdb.matchSteamGames(['10', '11', 'x"']);
    expect(Object.keys(matches)).toEqual(['10']);
    expect(matches['10'].sourceId).toBe('2');
    expect(calls()[0][1]).toContain('uid = ("10","11")');
  });

  it('waits and tries again when IGDB says it is too busy', async () => {
    jest.useFakeTimers();
    answer(reply(429), reply(200, [{ id: 1, name: 'One' }]));
    const found = igdb.findIgdbGames(['1']);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(await found).toHaveLength(1);
  });

  it('asks for a new token when the old one is refused', async () => {
    answer(reply(401), reply(200, [{ id: 1, name: 'One' }]));
    expect(await igdb.findIgdbGames(['1'])).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('gives up on other errors right away', async () => {
    answer(reply(500));
    await expect(igdb.findIgdbGames(['1'])).rejects.toThrow('500');
    expect(calls()).toHaveLength(1);
  });
});
