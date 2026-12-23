import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import { LibraryStatus } from '../../../prisma/generated/client';

export class UpdateLibraryEntryDto {
  @IsOptional()
  @IsIn(Object.values(LibraryStatus))
  status?: LibraryStatus;

  @IsOptional()
  @IsBoolean()
  isPublic?: boolean;
}
