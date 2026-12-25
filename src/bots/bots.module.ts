import { Module } from '@nestjs/common';
import { DiscordBotController } from './discord-bot.controller';
import { TwitchBotController } from './twitch-bot.controller';
import { TwitchChatService } from './twitch-chat.service';

@Module({
  controllers: [DiscordBotController, TwitchBotController],
  providers: [TwitchChatService],
})
export class BotsModule {}
