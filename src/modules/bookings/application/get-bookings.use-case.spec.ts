import { NotFoundException } from '@nestjs/common';
import { GetBookingByIdUseCase } from './get-booking-by-id.use-case';
import { BookingRepository } from './booking.repository';
import { Clock } from '../../../common/time/clock';
import { Booking, BookingStatus } from '../domain/booking';
import { TimeRange } from '../domain/time-range';
import { Money } from '../domain/money';

describe('GetBookingByIdUseCase', () => {
  const NOW = new Date('2026-06-01T12:00:00.000Z');
  const clock = { now: () => NOW } as unknown as Clock;

  const OWNER = 'user-owner';

  function makeBooking(status: string, holdExpiresAt: Date): Booking {
    const start = new Date(NOW.getTime() + 86_400_000);
    return Booking.reconstitute({
      id: 'booking-1',
      userId: OWNER,
      resourceId: 'resource-1',
      range: TimeRange.of(start, new Date(start.getTime() + 3_600_000)),
      status: status as BookingStatus,
      amount: Money.of(500, 'UAH'),
      holdExpiresAt,
      createdAt: NOW,
      updatedAt: NOW,
    });
  }

  function useCaseWith(booking: Booking | null) {
    const repo = { findById: jest.fn().mockResolvedValue(booking) } as unknown as BookingRepository;
    return new GetBookingByIdUseCase(repo, clock);
  }

  it('throws NotFound when the booking does not exist', async () => {
    await expect(useCaseWith(null).execute('x', OWNER, false)).rejects.toThrow(NotFoundException);
  });

  it("throws NotFound (not Forbidden) for another user's booking, but lets an admin read it", async () => {
    const booking = makeBooking('confirmed', new Date(NOW.getTime() + 60_000));
    await expect(useCaseWith(booking).execute('booking-1', 'someone-else', false)).rejects.toThrow(
      NotFoundException,
    );
    await expect(useCaseWith(booking).execute('booking-1', 'someone-else', true)).resolves.toBe(
      booking,
    );
  });

  it('returns an active hold unchanged', async () => {
    const booking = makeBooking('held', new Date(NOW.getTime() + 60_000));
    const result = await useCaseWith(booking).execute('booking-1', OWNER, false);
    expect(result).toBe(booking);
    expect(result.status).toBe('held');
  });

  it('returns a stale hold as "expired" instead of throwing', async () => {
    const booking = makeBooking('held', new Date(NOW.getTime() - 1000));
    const result = await useCaseWith(booking).execute('booking-1', OWNER, false);
    expect(result.status).toBe('expired');
    expect(result.id).toBe(booking.id);
    expect(booking.status).toBe('held'); // the loaded object is not mutated
  });

  it('treats holdExpiresAt === now as expired (same <= rule as the DB)', async () => {
    const booking = makeBooking('held', new Date(NOW.getTime()));
    const result = await useCaseWith(booking).execute('booking-1', OWNER, false);
    expect(result.status).toBe('expired');
  });

  it.each(['confirmed', 'cancelled', 'expired'])(
    'does not touch a %s booking even if its stored hold deadline is in the past',
    async (status) => {
      const booking = makeBooking(status, new Date(NOW.getTime() - 60_000));
      const result = await useCaseWith(booking).execute('booking-1', OWNER, false);
      expect(result).toBe(booking);
      expect(result.status).toBe(status);
    },
  );
});
