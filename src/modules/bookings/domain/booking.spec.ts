import { Booking } from './booking';
import { StandardPricingPolicy } from './pricing-policy';
import { Clock } from '../../../common/time/clock';
import { InvalidStateTransitionError, StartInPastError } from './booking-errors';

class FakeClock implements Clock {
  constructor(private currentTime: Date) {}
  now(): Date {
    return this.currentTime;
  }
  set(newTime: Date): void {
    this.currentTime = newTime;
  }
}

describe('Booking Aggregate', () => {
  const baseTime = new Date('2026-12-01T08:00:00Z');
  const clock = new FakeClock(baseTime);
  const pricingPolicy = new StandardPricingPolicy();

  const validHoldInput = {
    id: 'booking-1',
    resourceId: 'resource-1',
    userId: 'user-1',
    startsAt: new Date('2026-12-01T10:00:00Z'),
    endsAt: new Date('2026-12-01T12:00:00Z'), // 2 hours
    pricePerHourMinor: 1000,
    currency: 'UAH',
    holdTtlSeconds: 600,
  };

  it('should create a hold successfully when start is in the future', () => {
    const booking = Booking.createHold(validHoldInput, clock, pricingPolicy);

    expect(booking.id).toBe('booking-1');
    expect(booking.status).toBe('held');
    expect(booking.amount.amountMinor).toBe(2000);
    expect(booking.amount.currency).toBe('UAH');
    expect(booking.holdExpiresAt.toISOString()).toBe('2026-12-01T08:10:00.000Z'); // baseTime + 600s
  });

  it('should throw StartInPastError when startsAt is in the past or present', () => {
    const pastInput = {
      ...validHoldInput,
      startsAt: new Date('2026-12-01T07:59:59Z'),
    };
    expect(() => Booking.createHold(pastInput, clock, pricingPolicy)).toThrow(StartInPastError);
  });

  it('should transition from held to confirmed successfully', () => {
    const booking = Booking.createHold(validHoldInput, clock, pricingPolicy);
    expect(booking.status).toBe('held');

    booking.confirm(clock);
    expect(booking.status).toBe('confirmed');
  });

  it('should throw InvalidStateTransitionError when confirming a non-held booking', () => {
    const booking = Booking.createHold(validHoldInput, clock, pricingPolicy);
    booking.cancel(clock);
    expect(booking.status).toBe('cancelled');

    expect(() => booking.confirm(clock)).toThrow(InvalidStateTransitionError);
  });

  it('should transition from held to cancelled', () => {
    const booking = Booking.createHold(validHoldInput, clock, pricingPolicy);
    booking.cancel(clock);
    expect(booking.status).toBe('cancelled');
  });

  it('should transition from confirmed to cancelled', () => {
    const booking = Booking.createHold(validHoldInput, clock, pricingPolicy);
    booking.confirm(clock);
    booking.cancel(clock);
    expect(booking.status).toBe('cancelled');
  });

  it('should transition from held to expired', () => {
    const booking = Booking.createHold(validHoldInput, clock, pricingPolicy);
    booking.expire(clock);
    expect(booking.status).toBe('expired');
  });

  describe('hold expiry semantics', () => {
    const at = (iso: string) => new FakeClock(new Date(iso));
    // createHold at baseTime with ttl 600s => holdExpiresAt = 08:10:00.000Z
    const freshHold = () =>
      Booking.createHold(validHoldInput, at('2026-12-01T08:00:00Z'), pricingPolicy);

    it('confirm succeeds one millisecond before the deadline', () => {
      const booking = freshHold();
      booking.confirm(at('2026-12-01T08:09:59.999Z'));
      expect(booking.status).toBe('confirmed');
    });

    it('confirm is rejected exactly at the deadline (same rule as the DB: hold_expires_at <= NOW())', () => {
      const booking = freshHold();
      expect(() => booking.confirm(at('2026-12-01T08:10:00.000Z'))).toThrow(
        InvalidStateTransitionError,
      );
      expect(booking.status).toBe('held');
    });

    it('confirm is rejected after the deadline', () => {
      const booking = freshHold();
      expect(() => booking.confirm(at('2026-12-01T08:10:01Z'))).toThrow(
        InvalidStateTransitionError,
      );
    });

    it('isHoldExpired: false before, true at and after the deadline', () => {
      const booking = freshHold();
      expect(booking.isHoldExpired(at('2026-12-01T08:09:59.999Z'))).toBe(false);
      expect(booking.isHoldExpired(at('2026-12-01T08:10:00.000Z'))).toBe(true);
      expect(booking.isHoldExpired(at('2026-12-01T09:00:00Z'))).toBe(true);
    });

    it('isHoldExpired is false for non-held bookings regardless of the deadline', () => {
      const booking = freshHold();
      booking.confirm(at('2026-12-01T08:05:00Z'));
      expect(booking.isHoldExpired(at('2026-12-01T09:00:00Z'))).toBe(false);
    });

    it('withEffectiveStatus returns the same instance while the hold is active', () => {
      const booking = freshHold();
      expect(booking.withEffectiveStatus(at('2026-12-01T08:05:00Z'))).toBe(booking);
    });

    it('withEffectiveStatus returns an expired copy for a stale hold without mutating the original', () => {
      const booking = freshHold();
      const view = booking.withEffectiveStatus(at('2026-12-01T08:10:00.000Z'));

      expect(view).not.toBe(booking);
      expect(view.status).toBe('expired');
      expect(booking.status).toBe('held');

      expect(view.id).toBe(booking.id);
      expect(view.userId).toBe(booking.userId);
      expect(view.resourceId).toBe(booking.resourceId);
      expect(view.amount.amountMinor).toBe(booking.amount.amountMinor);
      expect(view.holdExpiresAt).toEqual(booking.holdExpiresAt);
      expect(view.updatedAt).toEqual(booking.updatedAt);
    });

    it('withEffectiveStatus leaves cancelled / confirmed / expired bookings alone', () => {
      const late = at('2026-12-01T09:00:00Z');

      const confirmed = freshHold();
      confirmed.confirm(at('2026-12-01T08:05:00Z'));
      expect(confirmed.withEffectiveStatus(late)).toBe(confirmed);

      const cancelled = freshHold();
      cancelled.cancel(at('2026-12-01T08:05:00Z'));
      expect(cancelled.withEffectiveStatus(late)).toBe(cancelled);

      const expired = freshHold();
      expired.expire(at('2026-12-01T08:11:00Z'));
      expect(expired.withEffectiveStatus(late)).toBe(expired);
    });
  });
});
