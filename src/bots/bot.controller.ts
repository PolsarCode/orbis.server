import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthProvider } from '../../prisma/generated/client';
import { JwtAuthGuard } from '../auth/jwt.guard';
import { MINUTE, RateLimit } from '../common/throttle';
import { UserId } from '../common/user-id';
import { CommunityMemberGuard } from '../communities/community-member.guard';
import { ACTIVITY_RANGES, ActivityService } from './activity.service';
import { BotService, MAX_PAGE } from './bot.service';
import { PickDiscordChannelDto } from './dto/pick-discord-channel.dto';
import { SaveExpDto } from './dto/save-exp.dto';
import { SaveShoutoutDto } from './dto/save-shoutout.dto';
import { ToggleCommandDto } from './dto/toggle-command.dto';

@Controller('communities/:communityId/bot')
@UseGuards(JwtAuthGuard, CommunityMemberGuard)
export class BotController {
  constructor(
    private readonly bots: BotService,
    private readonly activity: ActivityService,
  ) {}

  @Get()
  find(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
  ) {
    return this.bots.find(userId, communityId);
  }

  @RateLimit(30, MINUTE)
  @Get('channels')
  channels(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
  ) {
    return this.bots.channels(userId, communityId);
  }

  @RateLimit(60, MINUTE)
  @Get('discord')
  discord(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
  ) {
    return this.bots.discord(userId, communityId);
  }

  @RateLimit(10, MINUTE)
  @Put('discord/invite')
  setInvite(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Body() { channelId }: PickDiscordChannelDto,
  ) {
    return this.bots.setInvite(userId, communityId, channelId);
  }

  @RateLimit(10, MINUTE)
  @Delete('discord/invite')
  @HttpCode(204)
  removeInvite(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
  ): Promise<void> {
    return this.bots.removeInvite(userId, communityId);
  }

  @RateLimit(30, MINUTE)
  @Put('exp')
  saveExp(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Body() settings: SaveExpDto,
  ) {
    return this.bots.saveExp(userId, communityId, settings);
  }

  @RateLimit(30, MINUTE)
  @Get('twitch/moderator')
  twitchModerator(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
  ) {
    return this.bots.twitchModerator(userId, communityId);
  }

  @RateLimit(30, MINUTE)
  @Put('shoutout')
  saveShoutout(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Body() settings: SaveShoutoutDto,
  ) {
    return this.bots.saveShoutout(userId, communityId, settings);
  }

  @RateLimit(60, MINUTE)
  @Put('commands/:name/:platform')
  @HttpCode(204)
  toggleCommand(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Param('name') name: string,
    @Param('platform', new ParseEnumPipe(AuthProvider)) platform: AuthProvider,
    @Body() { enabled }: ToggleCommandDto,
  ): Promise<void> {
    return this.bots.toggleCommand(
      userId,
      communityId,
      name,
      platform,
      enabled,
    );
  }

  @Get('members')
  members(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    if (page < 1 || page > MAX_PAGE) {
      throw new BadRequestException('Invalid page');
    }
    return this.bots.members(userId, communityId, page);
  }

  @RateLimit(60, MINUTE)
  @Get('activity')
  chatActivity(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Query('days', new DefaultValuePipe(30), ParseIntPipe) days: number,
    @Query('timeZone', new DefaultValuePipe('UTC')) timeZone: string,
  ) {
    if (!ACTIVITY_RANGES.includes(days)) {
      throw new BadRequestException('Invalid range');
    }
    return this.activity.find(userId, communityId, days, timeZone);
  }

  @Get('access')
  accessList(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
  ) {
    return this.bots.accessList(userId, communityId);
  }

  @RateLimit(60, MINUTE)
  @Put('access/:adminId')
  @HttpCode(204)
  allow(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Param('adminId', ParseIntPipe) adminId: number,
  ): Promise<void> {
    return this.bots.allow(userId, communityId, adminId);
  }

  @RateLimit(60, MINUTE)
  @Delete('access/:adminId')
  @HttpCode(204)
  disallow(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Param('adminId', ParseIntPipe) adminId: number,
  ): Promise<void> {
    return this.bots.disallow(userId, communityId, adminId);
  }

  @RateLimit(10, MINUTE)
  @Delete('connections/:platform')
  @HttpCode(204)
  disconnect(
    @UserId() userId: number,
    @Param('communityId', ParseIntPipe) communityId: number,
    @Param('platform', new ParseEnumPipe(AuthProvider)) platform: AuthProvider,
  ): Promise<void> {
    return this.bots.disconnect(userId, communityId, platform);
  }
}
