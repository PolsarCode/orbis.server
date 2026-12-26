import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { AuthProvider } from '../../../prisma/generated/client';

export class ExpRuleDto {
  @IsEnum(AuthProvider)
  platform: AuthProvider;

  @Matches(/^\d{0,20}$/)
  channelId: string;

  @IsInt()
  @Min(1)
  @Max(1000)
  amount: number;

  @IsIn([1, 5, 10, 30, 60])
  waitMinutes: number;

  @IsBoolean()
  enabled: boolean;
}

export class SaveExpDto {
  @IsBoolean()
  enabled: boolean;

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ExpRuleDto)
  rules: ExpRuleDto[];
}
