import { subscribeToTwitchChat, unsubscribeFromTwitchChat } from './twitch-api';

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

  it('accepts a subscription that is already gone', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(unsubscribeFromTwitchChat('sub')).resolves.toBeUndefined();
  });
});
