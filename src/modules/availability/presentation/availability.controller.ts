import { Controller, Get, Param, Query, Req, Res, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { Request, Response } from 'express';
import * as crypto from 'crypto';
import { GetAvailabilityUseCase } from '../application/get-availability.use-case';
import { GetAvailabilityQueryDto } from './dto/get-availability-query.dto';

@ApiTags('resources')
@Controller('resources')
export class AvailabilityController {
  constructor(private readonly getAvailabilityUseCase: GetAvailabilityUseCase) {}

  @Get(':id/availability')
  @ApiOperation({ summary: 'Get available time slots for a resource' })
  @ApiResponse({ status: 200, description: 'List of available slots' })
  @ApiResponse({ status: 304, description: 'Not modified (ETag match)' })
  @ApiResponse({ status: 404, description: 'Resource not found' })
  @ApiResponse({ status: 400, description: 'Invalid query parameters or range > 31 days' })
  async getAvailability(
    @Param('id') id: string,
    @Query() query: GetAvailabilityQueryDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const result = await this.getAvailabilityUseCase.execute(id, {
      from: query.from,
      to: query.to,
      durationMinutes: query.durationMinutes,
    });

    const body = JSON.stringify(result);
    const entityTag = `"${crypto.createHash('md5').update(body).digest('hex')}"`;

    res.setHeader('ETag', entityTag);
    res.setHeader('Cache-Control', 'public, max-age=10');

    const clientETag = req.headers['if-none-match'];
    if (clientETag === entityTag) {
      res.status(HttpStatus.NOT_MODIFIED).send();
      return;
    }

    res.status(HttpStatus.OK).send(result);
  }
}
