import { Injectable, Inject } from '@nestjs/common';
import { BOOKING_REPOSITORY, BookingRepository } from './booking.repository';
import { BookingStatus } from '../domain/booking';

export interface GetBookingsQuery {
  userId: string;
  limit?: number;
  cursor?: string;
  status?: BookingStatus;
  from?: Date;
  to?: Date;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

@Injectable()
export class GetBookingsUseCase {
  constructor(@Inject(BOOKING_REPOSITORY) private readonly bookingRepository: BookingRepository) {}

  async execute(query: GetBookingsQuery) {
    // Defence in depth: a negative `take` in Prisma reads backwards, NaN/huge values hurt the DB.
    const requested = Number.isFinite(query.limit)
      ? Math.trunc(query.limit as number)
      : DEFAULT_LIMIT;
    const limit = Math.min(Math.max(requested, 1), MAX_LIMIT);

    return this.bookingRepository.findList({
      userId: query.userId,
      limit,
      cursor: query.cursor,
      filters: {
        status: query.status,
        from: query.from,
        to: query.to,
      },
    });
  }
}
