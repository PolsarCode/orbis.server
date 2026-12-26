import {
  Controller,
  Header,
  Headers,
  HttpCode,
  Logger,
  Post,
  RawBodyRequest,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { BotService } from './bot.service';
import { runCommand } from './commands';
import { ExpService } from './exp.service';
import { TwitchChatService } from './twitch-chat.service';
import { validTwitchSignature } from './twitch-signature';

@SkipThrottle()
@Controller('twitch/events')
export class TwitchBotController {
  private readonly logger = new Logger(TwitchBotController.name);

  constructor(
    private chat: TwitchChatService,
    private bots: BotService,
    private exp: ExpService,
  ) {}

  @Post()
  @HttpCode(200)
  @Header('Content-Type', 'text/plain')
  receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('twitch-eventsub-message-type') type = '',
    @Headers('twitch-eventsub-message-id') id = '',
    @Headers('twitch-eventsub-message-timestamp') timestamp = '',
    @Headers('twitch-eventsub-message-signature') signature = '',
  ): string {
    const { rawBody, body } = request;
    if (
      !rawBody ||
      !validTwitchSignature(
        process.env.TWITCH_EVENTSUB_SECRET ?? '',
        signature,
        id,
        timestamp,
        rawBody,
      )
    ) {
      throw new UnauthorizedException('Invalid request signature');
    }

    if (type === 'webhook_callback_verification') return body.challenge;
    if (type === 'revocation') {
      this.logger.warn(
        `Twitch stopped sending chat: ${body.subscription.status}`,
      );
      void this.bots
        .removedFromTwitch(body.subscription.id)
        .catch((error: Error) => this.logger.warn(error.message));
    }
    if (
      type === 'notification' &&
      body.subscription.type === 'channel.chat.message'
    ) {
      void this.answer(body).catch((error: Error) =>
        this.logger.warn(`Couldn’t answer a command: ${error.message}`),
      );
      this.count(body, new Date(timestamp));
    }
    return '';
  }

  private count({ subscription, event }: Request['body'], sentAt: Date) {
    const channelId = event.broadcaster_user_id;
    const sharedFrom = event.source_broadcaster_user_id;
    if (
      event.chatter_user_id === subscription.condition.user_id ||
      (sharedFrom && sharedFrom !== channelId) ||
      event.message.text.trim().startsWith('!')
    ) {
      return;
    }
    void this.exp.count('twitch', channelId, {
      accountId: event.chatter_user_id,
      name: event.chatter_user_name,
      channelId: '',
      sentAt,
    });
  }

  private async answer({ subscription, event }: Request['body']) {
    const name = /^!(\w+)/.exec(event.message.text.trim())?.[1].toLowerCase();
    const message = name && runCommand(name);
    if (!message) return;
    const channelId = event.broadcaster_user_id;
    if (!(await this.bots.commandIsOn('twitch', channelId, name))) return;

    await this.chat.send({
      broadcaster_id: channelId,
      sender_id: subscription.condition.user_id,
      reply_parent_message_id: event.message_id,
      message,
    });
  }
}
