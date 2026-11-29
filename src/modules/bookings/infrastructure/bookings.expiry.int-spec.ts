import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaBookingRepository } from './prisma-booking.repository';
import { GetBookingByIdUseCase } from '../application/get-booking-by-id.use-case';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { SystemClock } from '../../../common/time/system-clock';
import { HoldExpiredError } from '../domain/booking-errors';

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

describeDb('Hold Expiry Integration (M4.3)', () => {
  jest.setTimeout(30_000);

  let prisma: PrismaService;
  let bookingRepo: PrismaBookingRepository;
  let getBookingById: GetBookingByIdUseCase;

  const resourceId = randomUUID();
  const userId = randomUUID();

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
    await prisma.booking.deleteMany({ where: { resourceId } });
    await prisma.resource.deleteMany({ where: { id: resourceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.onModuleDestroy();
  });

  beforeEach(async () => {
    await prisma.booking.deleteMany({ where: { resourceId } });
  });

  it('1. Two concurrent workers running expireStaleHoldsBatch with SKIP LOCKED process each expired hold exactly once', async () => {
    // Create 10 expired holds
    const now = new Date();
    const past = new Date(now.getTime() - 120_000);

    for (let i = 0; i < 10; i++) {
      const start = new Date(past.getTime() + i * 3600_000);
      const end = new Date(start.getTime() + 1800_000);
      await prisma.booking.create({
        data: {
          id: randomUUID(),
          userId,
          resourceId,
          startsAt: start,
          endsAt: end,
          status: 'held',
          holdExpiresAt: new Date(past.getTime() + 10_000),
          amountMinor: 500,
          currency: 'UAH',
        },
      });
    }

    // Run two workers concurrently
    const worker1Repo = new PrismaBookingRepository(prisma);
    const worker2Repo = new PrismaBookingRepository(prisma);

    const [count1, count2] = await Promise.all([
      worker1Repo.expireStaleHoldsBatch(500),
      worker2Repo.expireStaleHoldsBatch(500),
    ]);

    const totalExpired = count1 + count2;
    expect(totalExpired).toBe(10);

    // Verify all bookings are now expired and outbox events created
    const expiredCount = await prisma.booking.count({
      where: { resourceId, status: 'expired' },
    });
    expect(expiredCount).toBe(10);

    const outboxCount = await prisma.outboxEvent.count({
      where: { type: 'booking.expired' },
    });
    expect(outboxCount).toBe(10);
  });

  it('2. Lazy expiry on reads throws HoldExpiredError when hold has expired', async () => {
    const bookingId = randomUUID();
    const start = new Date(Date.now() + 86400_000);
    const end = new Date(start.getTime() + 3600_000);

    await prisma.booking.create({
      data: {
        id: bookingId,
        userId,
        resourceId,
        startsAt: start,
        endsAt: end,
        status: 'held',
        holdExpiresAt: new Date(Date.now() - 1000), // already expired
        amountMinor: 500,
        currency: 'UAH',
      },
    });

    await expect(getBookingById.execute(bookingId, userId, false)).rejects.toThrow(
      HoldExpiredError,
    );
  });
});
