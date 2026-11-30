import { Booking } from './booking';
import { Money } from './money';

// Strategy: refund rules are swappable policies
export interface RefundPolicy {
  refundableAmount(booking: Booking, now: Date, isAdmin?: boolean): Money;
}

export interface RefundTier {
  /** Minimum number of hours before booking start for this tier to apply (inclusive). */
  minHoursBeforeStart: number;
  /** Refund percentage, 0..100. */
  percent: number;
}

const HOUR_MS = 60 * 60 * 1000;

export const DEFAULT_REFUND_TIERS: readonly RefundTier[] = [
  { minHoursBeforeStart: 24, percent: 100 },
  { minHoursBeforeStart: 2, percent: 50 },
];

export class TieredRefundPolicy implements RefundPolicy {
  private readonly tiers: readonly RefundTier[];

  constructor(tiers: readonly RefundTier[] = DEFAULT_REFUND_TIERS) {
    for (const tier of tiers) {
      if (tier.percent < 0 || tier.percent > 100) {
        throw new RangeError(`Refund percent must be between 0 and 100, got ${tier.percent}`);
      }
      if (tier.minHoursBeforeStart < 0) {
        throw new RangeError(`minHoursBeforeStart must be >= 0, got ${tier.minHoursBeforeStart}`);
      }
    }
    // Strictest (largest) threshold first, so the first match wins.
    this.tiers = [...tiers].sort((a, b) => b.minHoursBeforeStart - a.minHoursBeforeStart);
  }

  refundableAmount(booking: Booking, now: Date, isAdmin = false): Money {
    if (isAdmin) {
      return booking.amount;
    }

    // Compare in milliseconds: no floating-point errors on the boundaries.
    const msLeft = booking.range.start.getTime() - now.getTime();

    for (const tier of this.tiers) {
      if (msLeft >= tier.minHoursBeforeStart * HOUR_MS) {
        return tier.percent === 100 ? booking.amount : booking.amount.percent(tier.percent);
      }
    }

    // Too late (or booking already started): nothing to refund.
    return Money.zero(booking.amount.currency);
  }
}
