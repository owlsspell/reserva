import { AvailabilityPolicy } from './availability.policy';
import { AvailabilityRangeTooLargeError } from './availability-errors';
import {
  ScheduleRule,
  BlackoutRule,
  TimeInterval,
} from '../../resources/domain/opening-hours.policy';

describe('AvailabilityPolicy', () => {
  // 2026-03-30 is a Monday. Kyiv is UTC+3 that day (DST started on 2026-03-29),
  // so Monday 09:00-12:00 local == 06:00Z-09:00Z.
  const timezone = 'Europe/Kyiv';
  const mondaySchedule: ScheduleRule[] = [{ weekday: 1, opensAt: '09:00', closesAt: '12:00' }];
  const noBlackouts: BlackoutRule[] = [];
  const noBookings: TimeInterval[] = [];

  const at = (time: string, day = '2026-03-30') => new Date(`${day}T${time}:00.000Z`);
  const starts = (slots: TimeInterval[]) => slots.map((s) => s.start.toISOString());

  it('excludes slots overlapping a booking, but keeps ones that only touch it', () => {
    const existingBookings: TimeInterval[] = [{ start: at('07:30'), end: at('08:00') }];

    const slots = AvailabilityPolicy.calculateAvailableSlots({
      from: at('06:00'),
      to: at('08:30'),
      durationMinutes: 60,
      stepMinutes: 30,
      timezone,
      schedules: mondaySchedule,
      blackouts: noBlackouts,
      existingBookings,
    });

    // 06:30-07:30 ends exactly when the booking starts -> allowed.
    // 07:00-08:00 and 07:30-08:30 overlap the booking -> excluded.
    expect(starts(slots)).toEqual([at('06:00').toISOString(), at('06:30').toISOString()]);
  });

  it('allows a slot that ends exactly at closing time', () => {
    const slots = AvailabilityPolicy.calculateAvailableSlots({
      from: at('06:00'),
      to: at('09:00'),
      durationMinutes: 60,
      timezone,
      schedules: mondaySchedule,
      blackouts: noBlackouts,
      existingBookings: noBookings,
    });

    expect(starts(slots)).toEqual([
      at('06:00').toISOString(),
      at('06:30').toISOString(),
      at('07:00').toISOString(),
      at('07:30').toISOString(),
      at('08:00').toISOString(),
    ]);
  });

  it('returns nothing on a day without a schedule', () => {
    const slots = AvailabilityPolicy.calculateAvailableSlots({
      from: at('06:00', '2026-03-31'), // Tuesday
      to: at('09:00', '2026-03-31'),
      durationMinutes: 60,
      timezone,
      schedules: mondaySchedule,
      blackouts: noBlackouts,
      existingBookings: noBookings,
    });

    expect(slots).toEqual([]);
  });

  it('does not offer slots before notBefore and rounds up to the step grid', () => {
    const slots = AvailabilityPolicy.calculateAvailableSlots({
      from: at('06:00'),
      to: at('08:30'),
      durationMinutes: 60,
      timezone,
      schedules: mondaySchedule,
      blackouts: noBlackouts,
      existingBookings: noBookings,
      notBefore: at('06:40'),
    });

    expect(starts(slots)).toEqual([at('07:00').toISOString(), at('07:30').toISOString()]);
  });

  it('aligns slot starts to the step grid when "from" is not aligned', () => {
    const slots = AvailabilityPolicy.calculateAvailableSlots({
      from: at('06:10'),
      to: at('08:30'),
      durationMinutes: 60,
      timezone,
      schedules: mondaySchedule,
      blackouts: noBlackouts,
      existingBookings: noBookings,
    });

    expect(starts(slots)).toEqual([
      at('06:30').toISOString(),
      at('07:00').toISOString(),
      at('07:30').toISOString(),
    ]);
  });

  it('throws AvailabilityRangeTooLargeError when the range exceeds 31 days', () => {
    expect(() =>
      AvailabilityPolicy.calculateAvailableSlots({
        from: new Date('2026-03-01T00:00:00.000Z'),
        to: new Date('2026-04-15T00:00:00.000Z'),
        durationMinutes: 60,
        timezone,
        schedules: mondaySchedule,
        blackouts: noBlackouts,
        existingBookings: noBookings,
      }),
    ).toThrow(AvailabilityRangeTooLargeError);
  });

  it.each([0, -30, NaN])('returns no slots for invalid duration %p', (durationMinutes) => {
    const slots = AvailabilityPolicy.calculateAvailableSlots({
      from: at('06:00'),
      to: at('09:00'),
      durationMinutes,
      timezone,
      schedules: mondaySchedule,
      blackouts: noBlackouts,
      existingBookings: noBookings,
    });

    expect(slots).toEqual([]);
  });
});
