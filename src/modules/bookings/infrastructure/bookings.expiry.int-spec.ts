import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaBookingRepository } from './prisma-booking.repository';
import { GetBookingByIdUseCase } from '../application/get-booking-by-id.use-case';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { SystemClock } from '../../../common/time/system-clock';
import { HoldLimitReachedError, SlotUnavailableError } from '../domain/booking-errors';
import { Booking } from '../domain/booking';
import { TimeRange } from '../domain/time-range';
import { Money } from '../domain/money';

const RAW_DB_URL = process.env.DATABASE_URL_TEST;

if (!RAW_DB_URL && process.env.CI) {
  throw new Error('DATABASE_URL_TEST is required for integration tests in CI');
}

const describeDb = RAW_DB_URL ? describe : describe.skip;

function assertTestDb(raw: string): string {
  const dbName = new URL(raw).pathname.replace('/', '');
  if (!/test/i.test(dbName)) {
    throw new Error(`Refusing to run against DB "${dbName}": name must contain "test"`);
  }
  return raw;
}

const HOUR = 3600_000;

describeDb('Hold Expiry Integration (M4.3)', () => {
  jest.setTimeout(30_000);

  let prisma: PrismaService;
  let bookingRepo: PrismaBookingRepository;
  let getBookingById: GetBookingByIdUseCase;

  const resourceId = randomUUID();
  const userId = randomUUID();

  /** Removes this suite's bookings AND the outbox events written for them. */
  async function cleanup(): Promise<void> {
    const ids = (
      await prisma.booking.findMany({ where: { resourceId }, select: { id: true } })
    ).map((b) => b.id);
    if (ids.length > 0) {
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: ids } } });
    }
    await prisma.booking.deleteMany({ where: { resourceId } });
  }

  /** Inserts a booking directly (bypasses createHold, so it may be already-expired etc.). */
  async function insertBooking(opts: {
    start: Date;
    status?: string;
    holdExpiresAt?: Date | null;
    id?: string;
  }): Promise<string> {
    const id = opts.id ?? randomUUID();
    await prisma.booking.create({
      data: {
        id,
        userId,
        resourceId,
        startsAt: opts.start,
        endsAt: new Date(opts.start.getTime() + HOUR),
        status: opts.status ?? 'held',
        holdExpiresAt:
          opts.holdExpiresAt === undefined ? new Date(Date.now() + 600_000) : opts.holdExpiresAt,
        amountMinor: 500,
        currency: 'UAH',
      },
    });
    return id;
  }

  /** Domain object for repo.createHold(). */
  function makeHold(start: Date, id: string = randomUUID()): Booking {
    const now = new Date();
    return Booking.reconstitute({
      id,
      userId,
      resourceId,
      range: TimeRange.of(start, new Date(start.getTime() + HOUR)),
      status: 'held',
      amount: Money.of(500, 'UAH'),
      holdExpiresAt: new Date(now.getTime() + 600_000),
      createdAt: now,
      updatedAt: now,
    });
  }

  function holdEvent(b: Booking) {
    return {
      aggregateType: 'booking',
      aggregateId: b.id,
      type: 'booking.held',
      payload: { bookingId: b.id },
    };
  }

  const tomorrow = () => new Date(Date.now() + 24 * HOUR);

  beforeAll(async () => {
    const configService = new ConfigService({
      DATABASE_URL: assertTestDb(RAW_DB_URL as string),
    });
    prisma = new PrismaService(configService);
    await prisma.$connect();

    bookingRepo = new PrismaBookingRepository(prisma);
    getBookingById = new GetBookingByIdUseCase(bookingRepo, new SystemClock());

    await prisma.user.create({
      data: {
        id: userId,
        name: 'Expiry Test User',
        email: `${userId}@reserva.test`,
        passwordHash: 'dummy',
        role: 'customer',
      },
    });

    await prisma.resource.create({
      data: {
        id: resourceId,
        name: 'Expiry Court',
        description: 'Test Expiry Court',
        type: 'court',
        capacity: 4,
        city: 'Kyiv',
        timezone: 'Europe/Kyiv',
        pricePerHour: 500,
        schedules: {
          create: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
            weekday,
            opensAt: '00:00',
            closesAt: '23:59',
          })),
        },
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await cleanup();
    await prisma.resource.deleteMany({ where: { id: resourceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.onModuleDestroy();
  });

  beforeEach(async () => {
    await cleanup();
  });

  it('1. Two concurrent workers running expireStaleHoldsBatch with SKIP LOCKED process each expired hold exactly once', async () => {
    const past = new Date(Date.now() - 120_000);
    const ids: string[] = [];

    for (let i = 0; i < 10; i++) {
      ids.push(
        await insertBooking({
          start: new Date(past.getTime() + i * HOUR),
          holdExpiresAt: new Date(past.getTime() + 10_000),
        }),
      );
    }

    // Small batch + drain loop so both workers really interleave on the same rows
    // (with limit=500 one worker would simply take all 10).
    const drain = async (repo: PrismaBookingRepository): Promise<number> => {
      let total = 0;
      for (;;) {
        const n = await repo.expireStaleHoldsBatch(3);
        if (n === 0) return total;
        total += n;
      }
    };

    const [count1, count2] = await Promise.all([
      drain(new PrismaBookingRepository(prisma)),
      drain(new PrismaBookingRepository(prisma)),
    ]);

    // expireStaleHoldsBatch is global, so leftovers from other suites may add to the total.
    expect(count1 + count2).toBeGreaterThanOrEqual(10);

    // Assert on OUR rows only.
    const expiredCount = await prisma.booking.count({
      where: { id: { in: ids }, status: 'expired' },
    });
    expect(expiredCount).toBe(10);

    const events = await prisma.outboxEvent.groupBy({
      by: ['aggregateId'],
      where: { aggregateId: { in: ids }, type: 'booking.expired' },
      _count: { _all: true },
    });
    expect(events).toHaveLength(10);
    for (const e of events) {
      expect(e._count._all).toBe(1); // exactly once per booking
    }
  });

  it('2. Reading an expired-but-unswept hold returns it as "expired" and does not mutate the DB', async () => {
    const bookingId = await insertBooking({
      start: tomorrow(),
      holdExpiresAt: new Date(Date.now() - 1000), // already expired, sweeper has not run
    });

    const result = await getBookingById.execute(bookingId, userId, false);
    expect(result.id).toBe(bookingId);
    expect(result.status).toBe('expired');

    // Reads are side-effect free: still 'held' in the DB, no outbox event emitted.
    const row = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(row.status).toBe('held');
    expect(await prisma.outboxEvent.count({ where: { aggregateId: bookingId } })).toBe(0);
  });

  it('3. createHold lazily expires a stale overlapping hold, frees the slot and emits booking.expired', async () => {
    const start = tomorrow();
    const staleId = await insertBooking({ start, holdExpiresAt: new Date(Date.now() - 1000) });

    const fresh = makeHold(start);
    await bookingRepo.createHold(fresh, holdEvent(fresh), 10);

    const stale = await prisma.booking.findUniqueOrThrow({ where: { id: staleId } });
    expect(stale.status).toBe('expired');

    const created = await prisma.booking.findUniqueOrThrow({ where: { id: fresh.id } });
    expect(created.status).toBe('held');

    const expiredEvents = await prisma.outboxEvent.count({
      where: { aggregateId: staleId, type: 'booking.expired' },
    });
    expect(expiredEvents).toBe(1);
  });

  it('4. createHold rejects an overlap with a still-active hold (SlotUnavailableError)', async () => {
    const start = tomorrow();
    await insertBooking({ start }); // active hold

    const second = makeHold(new Date(start.getTime() + HOUR / 2)); // partial overlap
    await expect(bookingRepo.createHold(second, holdEvent(second), 10)).rejects.toThrow(
      SlotUnavailableError,
    );
    expect(await prisma.booking.count({ where: { id: second.id } })).toBe(0);
  });

  it('5. expireBooking expires only due holds, exactly once, and never touches other statuses', async () => {
    const past = new Date(Date.now() - 1000);
    const dueId = await insertBooking({ start: tomorrow(), holdExpiresAt: past });
    const notDueId = await insertBooking({ start: new Date(tomorrow().getTime() + 2 * HOUR) });
    const cancelledId = await insertBooking({
      start: new Date(tomorrow().getTime() + 4 * HOUR),
      status: 'cancelled',
      holdExpiresAt: past,
    });
    const confirmedId = await insertBooking({
      start: new Date(tomorrow().getTime() + 6 * HOUR),
      status: 'confirmed',
      holdExpiresAt: null,
    });

    expect(await bookingRepo.expireBooking(dueId)).toBe(true);
    expect(await bookingRepo.expireBooking(dueId)).toBe(false); // idempotent
    expect(await bookingRepo.expireBooking(notDueId)).toBe(false);
    expect(await bookingRepo.expireBooking(cancelledId)).toBe(false);
    expect(await bookingRepo.expireBooking(confirmedId)).toBe(false);

    const statuses = Object.fromEntries(
      (
        await prisma.booking.findMany({
          where: { id: { in: [dueId, notDueId, cancelledId, confirmedId] } },
          select: { id: true, status: true },
        })
      ).map((b) => [b.id, b.status]),
    );
    expect(statuses).toEqual({
      [dueId]: 'expired',
      [notDueId]: 'held',
      [cancelledId]: 'cancelled',
      [confirmedId]: 'confirmed',
    });

    const events = await prisma.outboxEvent.count({
      where: {
        aggregateId: { in: [dueId, notDueId, cancelledId, confirmedId] },
        type: 'booking.expired',
      },
    });
    expect(events).toBe(1);
  });

  it('6. concurrent createHold by one user never exceeds the hold limit', async () => {
    const base = tomorrow();
    const holds = Array.from({ length: 5 }, (_, i) =>
      makeHold(new Date(base.getTime() + i * 2 * HOUR)),
    );

    const results = await Promise.allSettled(
      holds.map((h) => bookingRepo.createHold(h, holdEvent(h), 2)),
    );

    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(rejected).toHaveLength(3);
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(HoldLimitReachedError);
    }
    expect(await bookingRepo.countActiveHolds(userId)).toBe(2);
  });

  it('7. concurrent createHold for the same slot: exactly one wins, the rest get SlotUnavailableError', async () => {
    const start = tomorrow();
    const holds = Array.from({ length: 5 }, () => makeHold(start));

    const results = await Promise.allSettled(
      holds.map((h) => bookingRepo.createHold(h, holdEvent(h), 100)),
    );

    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(SlotUnavailableError);
    }
    expect(await prisma.booking.count({ where: { resourceId, status: 'held' } })).toBe(1);
  });

  it('8. cancel is conditional: cancels a held booking once, sets cancelled_at, then returns null', async () => {
    const id = await insertBooking({ start: tomorrow() });
    const event = {
      aggregateType: 'booking',
      aggregateId: id,
      type: 'booking.cancelled',
      payload: { id },
    };

    const first = await bookingRepo.cancel(id, userId, false, event);
    expect(first).not.toBeNull();

    const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('cancelled');
    expect(row.cancelledAt).not.toBeNull();
    expect(row.version).toBe(2);

    expect(await bookingRepo.cancel(id, userId, false, event)).toBeNull();
    expect(
      await prisma.outboxEvent.count({ where: { aggregateId: id, type: 'booking.cancelled' } }),
    ).toBe(1);

    // a cancelled booking must not be re-expired
    expect(await bookingRepo.expireBooking(id)).toBe(false);
  });
});
