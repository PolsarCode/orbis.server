import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Post,
  RawBodyRequest,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { BotService } from './bot.service';
import { runCommand } from './commands';
import { validDiscordSignature } from './discord-signature';

const PING = 1;
const COMMAND = 2;
const PONG = 1;
const MESSAGE = 4;
const ONLY_FOR_SENDER = 1 << 6;

@SkipThrottle()
@Controller('discord/interactions')
export class DiscordBotController {
  constructor(private bots: BotService) {}

  @Post()
  @HttpCode(200)
  async interact(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-signature-ed25519') signature = '',
    @Headers('x-signature-timestamp') timestamp = '',
  ) {
    const { rawBody, body } = request;
    if (
      !rawBody ||
      !validDiscordSignature(
        process.env.DISCORD_PUBLIC_KEY ?? '',
        signature,
        timestamp,
        rawBody,
      )
    ) {
      throw new UnauthorizedException('Invalid request signature');
    }

    if (body.type === PING) return { type: PONG };
    const content = body.type === COMMAND && runCommand(body.data.name);
    if (!content) throw new BadRequestException('Unknown interaction');
    if (
      body.guild_id &&
      !(await this.bots.commandIsOn('discord', body.guild_id, body.data.name))
    ) {
      return {
        type: MESSAGE,
        data: {
          content: 'This command is turned off in this server.',
          flags: ONLY_FOR_SENDER,
        },
      };
    }
    return { type: MESSAGE, data: { content } };
  }
}
