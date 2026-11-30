import { TieredRefundPolicy } from './refund-policy';
import { Booking } from './booking';
import { TimeRange } from './time-range';
import { Money } from './money';

describe('TieredRefundPolicy', () => {
  const policy = new TieredRefundPolicy();

  const HOUR_MS = 60 * 60 * 1000;
  const start = new Date('2026-12-01T12:00:00Z');
  const end = new Date('2026-12-01T13:00:00Z');
  const range = TimeRange.of(start, end);
  const amount = Money.of(1000, 'UAH');

  const booking = Booking.reconstitute({
    id: 'booking_1',
    resourceId: 'res_1',
    userId: 'user_1',
    range,
    status: 'confirmed',
    amount,
    holdExpiresAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  /** "now" that is `hours` before booking start (can be fractional or negative). */
  const hoursBeforeStart = (hours: number, extraMs = 0): Date =>
    new Date(start.getTime() - hours * HOUR_MS + extraMs);

  describe('regular user', () => {
    it('should return 100% refund when cancelled >= 24h before start', () => {
      // 25 hours before start
      const now = new Date('2026-11-30T11:00:00Z');
      const refund = policy.refundableAmount(booking, now);
      expect(refund.amountMinor).toBe(1000);
    });

    it('should return 50% refund when cancelled between 2h and 24h before start', () => {
      // 5 hours before start
      const now = new Date('2026-12-01T07:00:00Z');
      const refund = policy.refundableAmount(booking, now);
      expect(refund.amountMinor).toBe(500);
    });

    it('should return 0% refund when cancelled < 2h before start', () => {
      // 1 hour before start
      const now = new Date('2026-12-01T11:00:00Z');
      const refund = policy.refundableAmount(booking, now);
      expect(refund.amountMinor).toBe(0);
    });
  });

  describe('tier boundaries', () => {
    it('gives 100% at exactly 24h before start', () => {
      expect(policy.refundableAmount(booking, hoursBeforeStart(24)).amountMinor).toBe(1000);
    });

    it('gives 50% 1ms after the 24h boundary', () => {
      expect(policy.refundableAmount(booking, hoursBeforeStart(24, 1)).amountMinor).toBe(500);
    });

    it('gives 50% at exactly 2h before start', () => {
      expect(policy.refundableAmount(booking, hoursBeforeStart(2)).amountMinor).toBe(500);
    });

    it('gives 0% 1ms after the 2h boundary', () => {
      expect(policy.refundableAmount(booking, hoursBeforeStart(2, 1)).amountMinor).toBe(0);
    });
  });

  describe('after the booking has started', () => {
    it('gives 0% to a regular user and keeps the currency', () => {
      const refund = policy.refundableAmount(booking, hoursBeforeStart(-1));
      expect(refund.amountMinor).toBe(0);
      expect(refund.currency).toBe('UAH');
    });

    it('still gives 100% to an admin', () => {
      const refund = policy.refundableAmount(booking, hoursBeforeStart(-1), true);
      expect(refund.amountMinor).toBe(1000);
    });
  });

  describe('admin', () => {
    it('should always return 100% refund for admin cancellation', () => {
      // 30 minutes before start
      const now = new Date('2026-12-01T11:30:00Z');
      const refund = policy.refundableAmount(booking, now, true);
      expect(refund.amountMinor).toBe(1000);
    });
  });

  describe('custom tiers', () => {
    it('applies custom tiers regardless of the order they are passed in', () => {
      const custom = new TieredRefundPolicy([
        { minHoursBeforeStart: 1, percent: 25 },
        { minHoursBeforeStart: 48, percent: 100 },
      ]);

      expect(custom.refundableAmount(booking, hoursBeforeStart(50)).amountMinor).toBe(1000);
      expect(custom.refundableAmount(booking, hoursBeforeStart(10)).amountMinor).toBe(250);
      expect(custom.refundableAmount(booking, hoursBeforeStart(0.5)).amountMinor).toBe(0);
    });

    it('rejects invalid percent', () => {
      expect(() => new TieredRefundPolicy([{ minHoursBeforeStart: 1, percent: 150 }])).toThrow(
        RangeError,
      );
      expect(() => new TieredRefundPolicy([{ minHoursBeforeStart: 1, percent: -1 }])).toThrow(
        RangeError,
      );
    });

    it('rejects negative threshold', () => {
      expect(() => new TieredRefundPolicy([{ minHoursBeforeStart: -1, percent: 50 }])).toThrow(
        RangeError,
      );
    });
  });
});
