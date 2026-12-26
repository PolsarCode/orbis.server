import {
  subscribeToTwitchChat,
  twitchBotModerates,
  twitchIsLive,
  twitchUserType,
  unsubscribeFromTwitchChat,
} from './twitch-api';

describe('Listening to Twitch chat', () => {
  const env = { ...process.env };
  const fetchMock = jest.spyOn(global, 'fetch');
  const requests: string[] = [];
  let existing: object[] = [];

  beforeEach(() => {
    jest.clearAllMocks();
    requests.length = 0;
    existing = [];
    Object.assign(process.env, {
      TWITCH_CLIENT_ID: 'client',
      TWITCH_CLIENT_SECRET: 'secret',
      TWITCH_BOT_USER_ID: '20',
      TWITCH_EVENTSUB_SECRET: 'eventsub-secret',
      SERVER_URL: 'https://api.orbis.test',
    });
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return Response.json({ access_token: 'token', expires_in: 5000 });
      }
      requests.push(`${init?.method} ${new URL(url).search}`);
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      return Response.json({
        data: init?.method === 'POST' ? [{ id: 'new' }] : existing,
      });
    });
  });

  afterAll(() => {
    process.env = env;
    jest.restoreAllMocks();
  });

  it('subscribes the bot to the channel', async () => {
    await expect(subscribeToTwitchChat('10')).resolves.toBe('new');
    const body = JSON.parse(fetchMock.mock.lastCall![1]!.body as string);
    expect(body).toMatchObject({
      type: 'channel.chat.message',
      condition: { broadcaster_user_id: '10', user_id: '20' },
      transport: {
        method: 'webhook',
        callback: 'https://api.orbis.test/twitch/events',
      },
    });
  });

  it('replaces an old subscription for the same chat', async () => {
    existing = [
      {
        id: 'old',
        type: 'channel.chat.message',
        condition: { broadcaster_user_id: '10', user_id: '20' },
      },
      {
        id: 'other',
        type: 'channel.chat.message',
        condition: { broadcaster_user_id: '10', user_id: '99' },
      },
    ];
    await subscribeToTwitchChat('10');
    expect(requests).toEqual(['GET ?user_id=10', 'DELETE ?id=old', 'POST ']);
  });

  describe('with a canned answer', () => {
    const answer = (...bodies: object[]) =>
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/oauth2/token')) {
          return Response.json({ access_token: 'token', expires_in: 5000 });
        }
        requests.push(url.split('/helix')[1]);
        return Response.json(bodies.shift());
      });

    it('looks through every channel the bot moderates', async () => {
      answer(
        { data: [{ broadcaster_id: '8' }], pagination: { cursor: 'next' } },
        { data: [{ broadcaster_id: '10' }], pagination: {} },
        { data: [], pagination: {} },
      );
      await expect(twitchBotModerates('10')).resolves.toBe(true);
      expect(requests).toEqual([
        '/moderation/channels?user_id=20&first=100',
        '/moderation/channels?user_id=20&first=100&after=next',
      ]);
      await expect(twitchBotModerates('10')).resolves.toBe(false);
    });

    it('reads who is live and what kind of account someone has', async () => {
      answer(
        { data: [{ type: 'live' }] },
        { data: [] },
        { data: [{ broadcaster_type: 'partner' }] },
        { data: [] },
      );
      await expect(twitchIsLive('10')).resolves.toBe(true);
      await expect(twitchIsLive('10')).resolves.toBe(false);
      await expect(twitchUserType('30')).resolves.toBe('partner');
      await expect(twitchUserType('30')).resolves.toBe('');
    });
  });

  it('accepts a subscription that is already gone', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(unsubscribeFromTwitchChat('sub')).resolves.toBeUndefined();
  });
});
