import { RawBodyRequest, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'crypto';
import type { Request } from 'express';
import { TwitchBotController } from './twitch-bot.controller';
import { TwitchChatService } from './twitch-chat.service';

const secret = 'a-test-secret';
const id = 'message-1';

function chat(text: string) {
  return {
    subscription: {
      type: 'channel.chat.message',
      condition: { broadcaster_user_id: '10', user_id: '20' },
    },
    event: { broadcaster_user_id: '10', message_id: 'abc', message: { text } },
  };
}

describe('TwitchBotController', () => {
  const original = process.env.TWITCH_EVENTSUB_SECRET;
  const service = { send: jest.fn() };
  const controller = new TwitchBotController(
    service as unknown as TwitchChatService,
  );

  function receive(
    type: string,
    body: object,
    { timestamp = new Date().toISOString(), key = secret } = {},
  ) {
    const rawBody = Buffer.from(JSON.stringify(body));
    const signature = `sha256=${createHmac('sha256', key)
      .update(id + timestamp)
      .update(rawBody)
      .digest('hex')}`;
    return controller.receive(
      { body, rawBody } as RawBodyRequest<Request>,
      type,
      id,
      timestamp,
      signature,
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TWITCH_EVENTSUB_SECRET = secret;
  });

  afterAll(() => {
    if (original === undefined) delete process.env.TWITCH_EVENTSUB_SECRET;
    else process.env.TWITCH_EVENTSUB_SECRET = original;
  });

  it('answers Twitch’s own check with its challenge', () => {
    expect(
      receive('webhook_callback_verification', { challenge: 'hello' }),
    ).toBe('hello');
  });

  it.each(['!ping', '  !PING  ', '!ping please'])('answers %p', (text) => {
    receive('notification', chat(text));

    expect(service.send).toHaveBeenCalledWith({
      broadcaster_id: '10',
      sender_id: '20',
      reply_parent_message_id: 'abc',
      message: '🏓 Pong!',
    });
  });

  it.each(['ping', 'say !ping', '!pingpong', '!', '🏓 Pong!'])(
    'stays quiet for %p',
    (text) => {
      receive('notification', chat(text));

      expect(service.send).not.toHaveBeenCalled();
    },
  );

  it('refuses a wrong signature, an old message and a missing secret', () => {
    const body = chat('!ping');

    expect(() =>
      receive('notification', body, { key: 'another-secret' }),
    ).toThrow(UnauthorizedException);
    expect(() =>
      receive('notification', body, { timestamp: '2026-01-01T00:00:00Z' }),
    ).toThrow(UnauthorizedException);
    delete process.env.TWITCH_EVENTSUB_SECRET;
    expect(() => receive('notification', body)).toThrow(UnauthorizedException);
    expect(service.send).not.toHaveBeenCalled();
  });
});
