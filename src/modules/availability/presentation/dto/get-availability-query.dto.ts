import { IsString, IsNotEmpty, IsOptional, IsInt, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';

export class GetAvailabilityQueryDto {
  @ApiProperty({
    example: '2026-03-01T00:00:00Z',
    description: 'Start of availability query range (ISO 8601)',
  })
  @IsString()
  @IsNotEmpty()
  from!: string;

  @ApiProperty({
    example: '2026-03-08T00:00:00Z',
    description: 'End of availability query range (ISO 8601, max 31 days)',
  })
  @IsString()
  @IsNotEmpty()
  to!: string;

  @ApiPropertyOptional({ example: 60, description: 'Slot duration in minutes' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  durationMinutes?: number;
}
