import { RawBodyRequest, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'crypto';
import type { Request } from 'express';
import { BotService } from './bot.service';
import { CommandService } from './command.service';
import { ExpService } from './exp.service';
import { ShoutoutService } from './shoutout.service';
import { TwitchBotController } from './twitch-bot.controller';
import { TwitchChatService } from './twitch-chat.service';

const secret = 'a-test-secret';
const id = 'message-1';

function chat(text: string, event: object = {}) {
  return {
    subscription: {
      type: 'channel.chat.message',
      condition: { broadcaster_user_id: '10', user_id: '20' },
    },
    event: {
      broadcaster_user_id: '10',
      broadcaster_user_name: 'Orbis',
      chatter_user_id: '30',
      chatter_user_login: 'milo',
      chatter_user_name: 'Milo',
      badges: [{ set_id: 'subscriber' }],
      source_broadcaster_user_id: null,
      message_id: 'abc',
      message: { text },
      ...event,
    },
  };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe('TwitchBotController', () => {
  const original = process.env.TWITCH_EVENTSUB_SECRET;
  const service = { send: jest.fn() };
  const bots = {
    removedFromTwitch: jest.fn(() => Promise.resolve()),
    commandIsOn: jest.fn(),
  };
  const exp = { count: jest.fn() };
  const shoutouts = { greet: jest.fn() };
  const commands = { run: jest.fn() };
  const controller = new TwitchBotController(
    service as unknown as TwitchChatService,
    bots as unknown as BotService,
    exp as unknown as ExpService,
    shoutouts as unknown as ShoutoutService,
    commands as unknown as CommandService,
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
    bots.commandIsOn.mockResolvedValue(true);
    commands.run.mockResolvedValue({ content: '🏓 Pong!' });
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

  it.each(['!ping', '  !PING  ', '!ping please'])(
    'answers %p',
    async (text) => {
      receive('notification', chat(text));
      await settled();

      expect(bots.commandIsOn).toHaveBeenCalledWith('twitch', '10', 'ping');
      expect(service.send).toHaveBeenCalledWith({
        broadcaster_id: '10',
        sender_id: '20',
        reply_parent_message_id: 'abc',
        message: '🏓 Pong!',
      });
      expect(commands.run).toHaveBeenCalledWith('ping', {
        platform: 'twitch',
        serverId: '10',
        accountId: '30',
      });
    },
  );

  it.each(['ping', 'say !ping', '!pingpong', '!', '🏓 Pong!'])(
    'stays quiet for %p',
    async (text) => {
      receive('notification', chat(text));
      await settled();

      expect(service.send).not.toHaveBeenCalled();
    },
  );

  it('stays quiet when the command is turned off', async () => {
    bots.commandIsOn.mockResolvedValue(false);
    receive('notification', chat('!ping'));
    await settled();

    expect(service.send).not.toHaveBeenCalled();
  });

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

  it('counts a chat message once Twitch says when it was sent', () => {
    const timestamp = new Date().toISOString();
    receive('notification', chat('hello'), { timestamp });

    expect(exp.count).toHaveBeenCalledWith('twitch', '10', {
      accountId: '30',
      name: 'Milo',
      channelId: '',
      sentAt: new Date(timestamp),
    });
  });

  it.each([
    ['commands', chat('!ping')],
    ['its own messages', chat('hello', { chatter_user_id: '20' })],
    [
      'messages shared from another channel',
      chat('hello', { source_broadcaster_user_id: '99' }),
    ],
  ])('doesn’t count %s', (_, body) => {
    receive('notification', body);
    expect(exp.count).not.toHaveBeenCalled();
  });

  it('passes chatters on for a shoutout', () => {
    receive('notification', chat('!ping'));
    expect(shoutouts.greet).toHaveBeenCalledWith({
      channelId: '10',
      channelName: 'Orbis',
      botId: '20',
      id: '30',
      login: 'milo',
      name: 'Milo',
    });
  });

  it.each([
    ['the bot', { chatter_user_id: '20' }],
    ['the streamer', { chatter_user_id: '10' }],
    ['mods', { badges: [{ set_id: 'moderator' }] }],
    ['lead mods', { badges: [{ set_id: 'lead_moderator' }] }],
    ['people in another channel', { source_broadcaster_user_id: '99' }],
  ])('doesn’t shout out %s', (_, event) => {
    receive('notification', chat('hello', event));
    expect(shoutouts.greet).not.toHaveBeenCalled();
  });

  it('disconnects the channel when Twitch stops the subscription', () => {
    receive('revocation', {
      subscription: { id: 'sub-1', status: 'authorization_revoked' },
    });
    expect(bots.removedFromTwitch).toHaveBeenCalledWith('sub-1');
  });
});
