import {
  BadRequestException,
  RawBodyRequest,
  UnauthorizedException,
} from '@nestjs/common';
import { generateKeyPairSync, sign } from 'crypto';
import type { Request } from 'express';
import { DiscordBotController } from './discord-bot.controller';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const timestamp = '1798156800';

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
  return new DiscordBotController().interact(request, signature, timestamp);
}

describe('DiscordBotController', () => {
  const original = process.env.DISCORD_PUBLIC_KEY;

  beforeEach(() => {
    process.env.DISCORD_PUBLIC_KEY = publicKey
      .export({ format: 'der', type: 'spki' })
      .subarray(-32)
      .toString('hex');
  });

  afterAll(() => {
    if (original === undefined) delete process.env.DISCORD_PUBLIC_KEY;
    else process.env.DISCORD_PUBLIC_KEY = original;
  });

  it('answers Discord’s own check', () => {
    expect(send({ type: 1 })).toEqual({ type: 1 });
  });

  it('answers /ping with pong', () => {
    expect(send({ type: 2, data: { name: 'ping' } })).toEqual({
      type: 4,
      data: { content: '🏓 Pong!' },
    });
  });

  it('refuses unknown commands', () => {
    expect(() => send({ type: 2, data: { name: 'nope' } })).toThrow(
      BadRequestException,
    );
  });

  it('refuses a body that doesn’t match its signature', () => {
    expect(() =>
      send({ type: 1 }, { type: 2, data: { name: 'ping' } }),
    ).toThrow(UnauthorizedException);
  });

  it('refuses requests with no signature', () => {
    const request = {
      body: { type: 1 },
      rawBody: Buffer.from('{"type":1}'),
    } as RawBodyRequest<Request>;

    expect(() => new DiscordBotController().interact(request)).toThrow(
      UnauthorizedException,
    );
  });

  it('refuses everything when the public key isn’t set', () => {
    delete process.env.DISCORD_PUBLIC_KEY;

    expect(() => send({ type: 1 })).toThrow(UnauthorizedException);
  });
});
