import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { GetAvailabilityUseCase } from '../application/get-availability.use-case';
import { GetAvailabilityQueryDto } from './dto/get-availability-query.dto';

@ApiTags('resources')
@Controller('resources')
export class AvailabilityController {
  constructor(private readonly getAvailabilityUseCase: GetAvailabilityUseCase) {}

  @Get(':id/availability')
  @ApiOperation({ summary: 'Get available time slots for a resource' })
  @ApiResponse({ status: 200, description: 'List of available slots' })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  @ApiResponse({ status: 400, description: 'Invalid query parameters or range > 31 days' })
  async getAvailability(@Param('id') id: string, @Query() query: GetAvailabilityQueryDto) {
    return this.getAvailabilityUseCase.execute(id, {
      from: query.from,
      to: query.to,
      durationMinutes: query.durationMinutes,
    });
  }
}
