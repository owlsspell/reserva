import { OpeningHoursPolicy, ScheduleRule, BlackoutRule } from './opening-hours.policy';

describe('OpeningHoursPolicy', () => {
  const timezone = 'Europe/Kyiv';

  it('should return true for an interval fully within opening hours', () => {
    const schedules: ScheduleRule[] = [
      { weekday: 1, opensAt: '09:00', closesAt: '17:00' }, // Monday
    ];
    // Monday 2026-03-30 10:00 local (Kyiv is UTC+3 after the March 29 DST switch)
    // 10:00 local time = 07:00 UTC
    const start = new Date('2026-03-30T07:00:00.000Z');
    const end = new Date('2026-03-30T08:00:00.000Z');

    const result = OpeningHoursPolicy.isWithinOpeningHours({ start, end }, timezone, schedules, []);

    expect(result).toBe(true);
  });

  it('should return false for an interval outside opening hours', () => {
    const schedules: ScheduleRule[] = [
      { weekday: 1, opensAt: '09:00', closesAt: '17:00' }, // Monday
    ];
    // Monday 08:00 local time = 05:00 UTC
    const start = new Date('2026-03-30T05:00:00.000Z');
    const end = new Date('2026-03-30T06:00:00.000Z');

    const result = OpeningHoursPolicy.isWithinOpeningHours({ start, end }, timezone, schedules, []);

    expect(result).toBe(false);
  });

  it('should handle midnight-crossing intervals', () => {
    const schedules: ScheduleRule[] = [
      { weekday: 5, opensAt: '22:00', closesAt: '02:00' }, // Friday night to Saturday morning
    ];
    // Friday 2026-04-03 23:30 local time (UTC+3 -> 20:30 UTC)
    const start = new Date('2026-04-03T20:30:00.000Z');
    const end = new Date('2026-04-03T21:30:00.000Z'); // 00:30 local Saturday

    const result = OpeningHoursPolicy.isWithinOpeningHours({ start, end }, timezone, schedules, []);

    expect(result).toBe(true);
  });

  it('should reject intervals overlapping with a blackout', () => {
    const schedules: ScheduleRule[] = [{ weekday: 1, opensAt: '09:00', closesAt: '17:00' }];
    const blackouts: BlackoutRule[] = [
      {
        startsAt: new Date('2026-03-30T07:00:00.000Z'),
        endsAt: new Date('2026-03-30T10:00:00.000Z'),
      },
    ];

    const start = new Date('2026-03-30T07:30:00.000Z');
    const end = new Date('2026-03-30T08:30:00.000Z');

    const result = OpeningHoursPolicy.isWithinOpeningHours(
      { start, end },
      timezone,
      schedules,
      blackouts,
    );

    expect(result).toBe(false);
  });

  describe('DST transition day in Europe/Kyiv (Sunday 2026-03-29)', () => {
    // At 03:00 local (01:00 UTC) clocks jump to 04:00: UTC+2 before, UTC+3 after.
    const schedules: ScheduleRule[] = [
      { weekday: 0, opensAt: '02:30', closesAt: '05:30' }, // Sunday
    ];

    it('accepts an interval after the switch (01:00Z-02:00Z = 04:00-05:00 local)', () => {
      const start = new Date('2026-03-29T01:00:00.000Z');
      const end = new Date('2026-03-29T02:00:00.000Z');

      expect(OpeningHoursPolicy.isWithinOpeningHours({ start, end }, timezone, schedules, [])).toBe(
        true,
      );
    });

    it('accepts an interval spanning the switch (00:30Z-01:30Z = 02:30-04:30 local)', () => {
      const start = new Date('2026-03-29T00:30:00.000Z');
      const end = new Date('2026-03-29T01:30:00.000Z');

      expect(OpeningHoursPolicy.isWithinOpeningHours({ start, end }, timezone, schedules, [])).toBe(
        true,
      );
    });

    it('rejects an interval before opening (00:00Z-01:00Z = 02:00-03:00 local)', () => {
      const start = new Date('2026-03-29T00:00:00.000Z');
      const end = new Date('2026-03-29T01:00:00.000Z');

      expect(OpeningHoursPolicy.isWithinOpeningHours({ start, end }, timezone, schedules, [])).toBe(
        false,
      );
    });
  });
});
