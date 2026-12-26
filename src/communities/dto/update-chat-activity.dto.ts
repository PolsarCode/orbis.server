import { IsBoolean } from 'class-validator';

export class UpdateChatActivityDto {
  @IsBoolean()
  show: boolean;
}
