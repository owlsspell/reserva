import {
  OpeningHoursPolicy,
  ScheduleRule,
  BlackoutRule,
  TimeInterval,
} from '../../resources/domain/opening-hours.policy';

export interface CalculateAvailabilityParams {
  from: Date;
  to: Date;
  durationMinutes: number;
  stepMinutes?: number;
  timezone: string;
  schedules: ScheduleRule[];
  blackouts: BlackoutRule[];
  existingBookings: TimeInterval[];
  /** Slots starting before this moment are not offered (usually "now"). */
  notBefore?: Date;
}

/** Thrown when the requested range is longer than allowed. Lets callers map it to a 400 without catching real bugs. */
export class AvailabilityRangeTooLargeError extends Error {
  constructor(maxDays: number) {
    super(`Availability range cannot exceed ${maxDays} days`);
    this.name = 'AvailabilityRangeTooLargeError';
  }
}

export abstract class AvailabilityPolicy {
  private static readonly MAX_RANGE_DAYS = 31;
  private static readonly DEFAULT_STEP_MINUTES = 30;

  static calculateAvailableSlots(params: CalculateAvailabilityParams): TimeInterval[] {
    const {
      from,
      to,
      durationMinutes,
      stepMinutes = this.DEFAULT_STEP_MINUTES,
      timezone,
      schedules,
      blackouts,
      existingBookings,
      notBefore,
    } = params;

    if (
      !Number.isFinite(durationMinutes) ||
      !Number.isFinite(stepMinutes) ||
      from >= to ||
      durationMinutes <= 0 ||
      stepMinutes <= 0
    ) {
      return [];
    }

    const diffDays = (to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24);
    if (diffDays > this.MAX_RANGE_DAYS) {
      throw new AvailabilityRangeTooLargeError(this.MAX_RANGE_DAYS);
    }

    const slots: TimeInterval[] = [];
    const durationMs = durationMinutes * 60 * 1000;
    const stepMs = stepMinutes * 60 * 1000;

    // Start from the later of `from` and `notBefore`, rounded UP to the step grid,
    // so slots look like 10:00, 10:30 instead of 10:07, 10:37.
    const earliest = notBefore && notBefore > from ? notBefore : from;
    let currentMs = Math.ceil(earliest.getTime() / stepMs) * stepMs;

    while (currentMs + durationMs <= to.getTime()) {
      const interval: TimeInterval = {
        start: new Date(currentMs),
        end: new Date(currentMs + durationMs),
      };

      // 1. Check if within opening hours and outside blackouts
      const isOpen = OpeningHoursPolicy.isWithinOpeningHours(
        interval,
        timezone,
        schedules,
        blackouts,
      );

      if (isOpen) {
        // 2. Check if overlaps any existing booking / held slot
        const overlapsBooking = existingBookings.some(
          (booking) => interval.start < booking.end && interval.end > booking.start,
        );

        if (!overlapsBooking) {
          slots.push(interval);
        }
      }

      currentMs += stepMs;
    }

    return slots;
  }
}
