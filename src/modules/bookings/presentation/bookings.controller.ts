import {
  Controller,
  Post,
  Get,
  Param,
  Query,
  Body,
  UseGuards,
  UseInterceptors,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiHeader } from '@nestjs/swagger';
import { Request } from 'express';
import { JwtAuthGuard } from '../../users/presentation/guards/jwt-auth.guard';
import { IdempotencyInterceptor } from '../../../common/idempotency/idempotency.interceptor';
import { CreateHoldUseCase } from '../application/create-hold.use-case';
import { GetBookingsUseCase } from '../application/get-bookings.use-case';
import { GetBookingByIdUseCase } from '../application/get-booking-by-id.use-case';
import { CancelBookingUseCase } from '../application/cancel-booking.use-case';
import { CreateBookingDto } from './dto/create-booking.dto';
import { ListBookingsQueryDto } from './dto/list-bookings.dto';
import { JwtPayload } from '../../users/presentation/guards/jwt-auth.guard';
import { Booking } from '../domain/booking';
import { CreatePaymentIntentUseCase } from '../application/create-payment-intent.use-case';

@ApiTags('bookings')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('bookings')
export class BookingsController {
  constructor(
    private readonly createHoldUseCase: CreateHoldUseCase,
    private readonly getBookingsUseCase: GetBookingsUseCase,
    private readonly getBookingByIdUseCase: GetBookingByIdUseCase,
    private readonly cancelBookingUseCase: CancelBookingUseCase,
    private readonly createPaymentIntentUseCase: CreatePaymentIntentUseCase,
  ) {}

  private mapBookingResponse(booking: Booking) {
    return {
      id: booking.id,
      resourceId: booking.resourceId,
      userId: booking.userId,
      startsAt: booking.range.start.toISOString(),
      endsAt: booking.range.end.toISOString(),
      status: booking.status,
      holdExpiresAt: booking.holdExpiresAt.toISOString(),
      amountMinor: booking.amount.amountMinor,
      currency: booking.amount.currency,
      createdAt: booking.createdAt.toISOString(),
      updatedAt: booking.updatedAt.toISOString(),
    };
  }

  @Post()
  @UseInterceptors(IdempotencyInterceptor)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a booking hold' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Unique idempotency key (UUID)',
  })
  @ApiResponse({ status: 201, description: 'Hold created successfully' })
  @ApiResponse({ status: 400, description: 'Validation failed or Idempotency-Key missing' })
  @ApiResponse({
    status: 409,
    description: 'Slot unavailable, hold limit reached, or request in progress',
  })
  @ApiResponse({ status: 422, description: 'Idempotency key reused with different payload' })
  async createHold(@Req() req: Request & { user: JwtPayload }, @Body() dto: CreateBookingDto) {
    const booking = await this.createHoldUseCase.execute({
      userId: req.user.sub,
      resourceId: dto.resourceId,
      startsAt: new Date(dto.startsAt),
      endsAt: new Date(dto.endsAt),
    });

    return this.mapBookingResponse(booking);
  }

  @Get()
  @ApiOperation({ summary: 'List own bookings with filters and cursor pagination' })
  @ApiResponse({ status: 200, description: 'List of bookings' })
  async listBookings(
    @Req() req: Request & { user: JwtPayload },
    @Query() query: ListBookingsQueryDto,
  ) {
    // Note: GET /bookings returns own bookings. Admin /admin/bookings will return all.
    const result = await this.getBookingsUseCase.execute({
      userId: req.user.sub,
      limit: query.limit,
      cursor: query.cursor,
      status: query.status,
      from: query.from,
      to: query.to,
    });

    return {
      data: result.data.map((b) => this.mapBookingResponse(b)),
      page: {
        nextCursor: result.nextCursor,
        hasMore: result.nextCursor !== null,
      },
    };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get booking details by ID' })
  @ApiResponse({ status: 200, description: 'Booking details' })
  @ApiResponse({ status: 404, description: 'Booking not found' })
  @ApiResponse({ status: 410, description: 'Booking hold expired' })
  async getBooking(@Req() req: Request & { user: JwtPayload }, @Param('id') id: string) {
    const isAdmin = req.user.role === 'admin';
    const booking = await this.getBookingByIdUseCase.execute(id, req.user.sub, isAdmin);
    return this.mapBookingResponse(booking);
  }

  @Post(':id/payment-intent')
  @UseInterceptors(IdempotencyInterceptor)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Create or fetch PaymentIntent for booking' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Unique idempotency key (UUID)',
  })
  @ApiResponse({ status: 200, description: 'Payment intent created successfully' })
  @ApiResponse({ status: 404, description: 'Booking not found' })
  @ApiResponse({ status: 410, description: 'Booking hold expired' })
  @ApiResponse({ status: 409, description: 'Invalid state transition or request in progress' })
  @ApiResponse({ status: 422, description: 'Idempotency key reused with different payload' })
  async createPaymentIntent(@Req() req: Request & { user: JwtPayload }, @Param('id') id: string) {
    const isAdmin = req.user.role === 'admin';
    return await this.createPaymentIntentUseCase.execute(id, req.user.sub, isAdmin);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel booking or release hold' })
  @ApiResponse({ status: 200, description: 'Booking cancelled successfully' })
  @ApiResponse({ status: 404, description: 'Booking not found' })
  @ApiResponse({ status: 409, description: 'Invalid state transition' })
  @ApiResponse({ status: 410, description: 'Hold expired' })
  async cancelBooking(@Req() req: Request & { user: JwtPayload }, @Param('id') id: string) {
    const isAdmin = req.user.role === 'admin';
    const booking = await this.cancelBookingUseCase.execute(id, req.user.sub, isAdmin);
    return this.mapBookingResponse(booking);
  }
}
