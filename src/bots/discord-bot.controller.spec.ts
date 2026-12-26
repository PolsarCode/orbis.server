import {
  BadRequestException,
  RawBodyRequest,
  UnauthorizedException,
} from '@nestjs/common';
import { generateKeyPairSync, sign } from 'crypto';
import type { Request } from 'express';
import { BotService } from './bot.service';
import { DiscordBotController } from './discord-bot.controller';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const timestamp = '1798156800';
const bots = { commandIsOn: jest.fn() };
const controller = new DiscordBotController(bots as unknown as BotService);

function send(body: object, sentBody = body) {
  const signature = sign(
    null,
    Buffer.from(timestamp + JSON.stringify(body)),
    privateKey,
  ).toString('hex');
  const request = {
    body: sentBody,
    rawBody: Buffer.from(JSON.stringify(sentBody)),
  } as RawBodyRequest<Request>;
  return controller.interact(request, signature, timestamp);
}

describe('DiscordBotController', () => {
  const original = process.env.DISCORD_PUBLIC_KEY;

  beforeEach(() => {
    jest.clearAllMocks();
    bots.commandIsOn.mockResolvedValue(true);
    process.env.DISCORD_PUBLIC_KEY = publicKey
      .export({ format: 'der', type: 'spki' })
      .subarray(-32)
      .toString('hex');
  });

  afterAll(() => {
    if (original === undefined) delete process.env.DISCORD_PUBLIC_KEY;
    else process.env.DISCORD_PUBLIC_KEY = original;
  });

  it('answers Discord’s own check', async () => {
    await expect(send({ type: 1 })).resolves.toEqual({ type: 1 });
  });

  it.each([{}, { guild_id: '9' }])(
    'answers /ping with pong for %p',
    async (from) => {
      await expect(
        send({ type: 2, data: { name: 'ping' }, ...from }),
      ).resolves.toEqual({ type: 4, data: { content: '🏓 Pong!' } });
    },
  );

  it('tells only the sender when the command is turned off', async () => {
    bots.commandIsOn.mockResolvedValue(false);

    await expect(
      send({ type: 2, data: { name: 'ping' }, guild_id: '9' }),
    ).resolves.toEqual({
      type: 4,
      data: {
        content: 'This command is turned off in this server.',
        flags: 64,
      },
    });
    expect(bots.commandIsOn).toHaveBeenCalledWith('discord', '9', 'ping');
  });

  it('refuses unknown commands', async () => {
    await expect(send({ type: 2, data: { name: 'nope' } })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('refuses a body that doesn’t match its signature', async () => {
    await expect(
      send({ type: 1 }, { type: 2, data: { name: 'ping' } }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('refuses requests with no signature', async () => {
    const request = {
      body: { type: 1 },
      rawBody: Buffer.from('{"type":1}'),
    } as RawBodyRequest<Request>;

    await expect(controller.interact(request)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('refuses everything when the public key isn’t set', async () => {
    delete process.env.DISCORD_PUBLIC_KEY;

    await expect(send({ type: 1 })).rejects.toThrow(UnauthorizedException);
  });
});
