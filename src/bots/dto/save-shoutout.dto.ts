import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ShoutoutAudience } from '../../../prisma/generated/client';

export const MAX_COOLDOWN_HOURS = 168;

export class SaveShoutoutDto {
  @MaxLength(400)
  @Matches(/\S/, { message: 'Write a message first' })
  message: string;

  @IsEnum(ShoutoutAudience)
  audience: ShoutoutAudience;

  @IsInt()
  @Min(1)
  @Max(MAX_COOLDOWN_HOURS)
  cooldownHours: number;

  @IsArray()
  @ArrayMaxSize(100)
  @Matches(/^[a-z0-9_]{1,25}$/, {
    each: true,
    message: 'People to skip must be Twitch usernames',
  })
  skip: string[];
}
