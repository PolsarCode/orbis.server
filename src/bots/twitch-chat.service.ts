import { Injectable, Logger } from '@nestjs/common';
import { TwitchAppToken } from '../common/twitch-app-token';
import { helix } from './twitch-api';

export type TwitchReply = {
  broadcaster_id: string;
  sender_id: string;
  reply_parent_message_id: string;
  message: string;
};

@Injectable()
export class TwitchChatService {
  private readonly logger = new Logger(TwitchChatService.name);
  private readonly appToken = new TwitchAppToken();

  async send(reply: TwitchReply) {
    try {
      const response = await helix(
        this.appToken,
        '/chat/messages',
        'POST',
        reply,
      );
      if (!response.ok) throw new Error(`Twitch answered ${response.status}`);
    } catch (error) {
      this.logger.warn(`Twitch reply failed: ${(error as Error).message}`);
    }
  }
}
