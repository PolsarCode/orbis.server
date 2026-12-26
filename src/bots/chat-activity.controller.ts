import {
  BadRequestException,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt.guard';
import { MINUTE, RateLimit } from '../common/throttle';
import { UserId } from '../common/user-id';
import { CommunityMemberGuard } from '../communities/community-member.guard';
import { ActivityService } from './activity.service';
import { BotService, MAX_PAGE } from './bot.service';

@Controller('communities/:communityId')
@UseGuards(JwtAuthGuard, CommunityMemberGuard)
export class ChatActivityController {
  constructor(
    private readonly activity: ActivityService,
    private readonly bots: BotService,
  ) {}

  @RateLimit(60, MINUTE)
  @Get('chat-activity/:memberId')
  year(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Param('memberId', ParseIntPipe) memberId: number,
    @Query('timeZone', new DefaultValuePipe('UTC')) timeZone: string,
  ) {
    return this.activity.year(userId, communityId, memberId, timeZone);
  }

  @RateLimit(60, MINUTE)
  @Get('leaderboard')
  leaderboard(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    if (page < 1 || page > MAX_PAGE) {
      throw new BadRequestException('Invalid page');
    }
    return this.bots.leaderboard(userId, communityId, page);
  }
}
