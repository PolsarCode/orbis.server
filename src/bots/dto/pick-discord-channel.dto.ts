import { Matches } from 'class-validator';

export class PickDiscordChannelDto {
  @Matches(/^\d{1,20}$/)
  channelId: string;
}
