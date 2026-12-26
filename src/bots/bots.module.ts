import { Module } from '@nestjs/common';
import { CommunityMemberGuard } from '../communities/community-member.guard';
import { PrismaService } from '../prisma.service';
import { ActivityService } from './activity.service';
import { BotController } from './bot.controller';
import { BotService } from './bot.service';
import { ChatActivityController } from './chat-activity.controller';
import { CommandListController } from './command-list.controller';
import { CommandService } from './command.service';
import { DiscordBotController } from './discord-bot.controller';
import { DiscordGatewayService } from './discord-gateway.service';
import { ExpService } from './exp.service';
import { ShoutoutService } from './shoutout.service';
import { TwitchBotController } from './twitch-bot.controller';
import { TwitchChatService } from './twitch-chat.service';

@Module({
  controllers: [
    BotController,
    ChatActivityController,
    CommandListController,
    DiscordBotController,
    TwitchBotController,
  ],
  providers: [
    ActivityService,
    BotService,
    CommandService,
    DiscordGatewayService,
    ExpService,
    ShoutoutService,
    TwitchChatService,
    CommunityMemberGuard,
    PrismaService,
  ],
  exports: [BotService],
})
export class BotsModule {}
