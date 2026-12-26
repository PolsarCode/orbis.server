import { IsBoolean } from 'class-validator';

export class ToggleCommandDto {
  @IsBoolean()
  enabled: boolean;
}
