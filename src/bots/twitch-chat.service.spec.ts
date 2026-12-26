import { Logger } from '@nestjs/common';
import { TwitchChatService } from './twitch-chat.service';

const reply = {
  broadcaster_id: '10',
  sender_id: '20',
  reply_parent_message_id: 'abc',
  message: '🏓 Pong!',
};

describe('TwitchChatService', () => {
  const env = { ...process.env };
  const fetchMock = jest.spyOn(global, 'fetch');
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TWITCH_CLIENT_ID = 'client';
    process.env.TWITCH_CLIENT_SECRET = 'secret';
  });

  afterAll(() => {
    process.env = env;
    jest.restoreAllMocks();
  });

  it('sends the reply to the channel as the bot', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ access_token: 'token', expires_in: 5000 }),
      )
      .mockResolvedValueOnce(Response.json({ data: [{ is_sent: true }] }));

    await expect(new TwitchChatService().send(reply)).resolves.toBe(true);

    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('https://api.twitch.tv/helix/chat/messages');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { Authorization: 'Bearer token', 'Client-Id': 'client' },
    });
    expect(JSON.parse(init!.body as string)).toEqual(reply);
  });

  it('knows when Twitch accepts a message but doesn’t post it', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ access_token: 'token', expires_in: 5000 }),
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [{ is_sent: false, drop_reason: { message: 'Held back' } }],
        }),
      );

    await expect(new TwitchChatService().send(reply)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith('Twitch reply failed: Held back');
  });

  it('logs a failure instead of throwing', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ access_token: 'token', expires_in: 5000 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 403 }));

    await expect(new TwitchChatService().send(reply)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(
      'Twitch reply failed: Twitch answered 403',
    );
  });
});
