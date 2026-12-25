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
import { runCommand } from './commands';
import { TwitchChatService } from './twitch-chat.service';
import { validTwitchSignature } from './twitch-signature';

@SkipThrottle()
@Controller('twitch/events')
export class TwitchBotController {
  private readonly logger = new Logger(TwitchBotController.name);

  constructor(private chat: TwitchChatService) {}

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
    }
    if (
      type === 'notification' &&
      body.subscription.type === 'channel.chat.message'
    ) {
      this.answer(body);
    }
    return '';
  }

  private answer({ subscription, event }: Request['body']) {
    const [, name] = /^!(\w+)/.exec(event.message.text.trim()) ?? [];
    const message = name && runCommand(name.toLowerCase());
    if (!message) return;

    void this.chat.send({
      broadcaster_id: event.broadcaster_user_id,
      sender_id: subscription.condition.user_id,
      reply_parent_message_id: event.message_id,
      message,
    });
  }
}
