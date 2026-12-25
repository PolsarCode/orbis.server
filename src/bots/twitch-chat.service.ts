import { Injectable, Logger } from '@nestjs/common';
import { OAUTH_TIMEOUT_MS } from '../auth/oauth/oauth-providers';
import { TwitchAppToken, twitchCredentials } from '../common/twitch-app-token';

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
      const credentials = twitchCredentials();
      if (!credentials) throw new Error('Twitch isn’t set up');

      const response = await fetch(
        'https://api.twitch.tv/helix/chat/messages',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${await this.appToken.get(credentials)}`,
            'Client-Id': credentials.clientId,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(reply),
          signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
        },
      );
      if (response.status === 401) this.appToken.clear();
      if (!response.ok) throw new Error(`Twitch answered ${response.status}`);
    } catch (error) {
      this.logger.warn(`Twitch reply failed: ${(error as Error).message}`);
    }
  }
}
