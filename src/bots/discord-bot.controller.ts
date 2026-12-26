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
import { requestedPage } from './command-card';
import { CommandService } from './command.service';
import { isCommand } from './commands';
import { validDiscordSignature } from './discord-signature';

const PING = 1;
const COMMAND = 2;
const BUTTON = 3;
const PONG = 1;
const MESSAGE = 4;
const UPDATE_MESSAGE = 7;
const ONLY_FOR_SENDER = 1 << 6;

@SkipThrottle()
@Controller('discord/interactions')
export class DiscordBotController {
  constructor(
    private bots: BotService,
    private commands: CommandService,
  ) {}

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
    const guildId: string | null = body.guild_id ?? null;
    if (body.type === BUTTON) {
      const page = requestedPage(body.data.custom_id);
      if (page === null) throw new BadRequestException('Unknown interaction');
      return {
        type: UPDATE_MESSAGE,
        data: await this.commands.card(guildId, page),
      };
    }
    if (body.type !== COMMAND || !isCommand(body.data.name)) {
      throw new BadRequestException('Unknown interaction');
    }
    if (
      guildId &&
      !(await this.bots.commandIsOn('discord', guildId, body.data.name))
    ) {
      return {
        type: MESSAGE,
        data: {
          content: 'This command is turned off in this server.',
          flags: ONLY_FOR_SENDER,
        },
      };
    }
    return {
      type: MESSAGE,
      data: await this.commands.run(body.data.name, {
        platform: 'discord',
        serverId: guildId,
        accountId: (body.member?.user ?? body.user).id,
      }),
    };
  }
}
