import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { AllowGuest } from '../auth/allow-guest';
import { JwtAuthGuard } from '../auth/jwt.guard';
import { MINUTE, RateLimit } from '../common/throttle';
import { CommunityViewerGuard } from '../communities/community-viewer.guard';
import { CommandService } from './command.service';

@Controller('communities/:communityId/commands')
@UseGuards(JwtAuthGuard, CommunityViewerGuard)
export class CommandListController {
  constructor(private readonly commands: CommandService) {}

  @RateLimit(60, MINUTE)
  @Get()
  @AllowGuest()
  list(@Param('communityId', ParseIntPipe) communityId: number) {
    return this.commands.list(communityId);
  }
}
