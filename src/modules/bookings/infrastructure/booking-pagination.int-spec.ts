import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaBookingRepository } from './prisma-booking.repository';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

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

describeDb('Booking list keyset pagination', () => {
  jest.setTimeout(30_000);

  let prisma: PrismaService;
  let repo: PrismaBookingRepository;

  const userId = randomUUID();
  const otherUserId = randomUUID();
  const resourceId = randomUUID();

  const base = Date.UTC(2026, 0, 1, 12, 0, 0);
  // 7 rows; indexes 2,3,4 share the SAME created_at to exercise the id tie-breaker.
  const createdAtOffsets = [0, 1000, 2000, 2000, 2000, 3000, 4000];

  const insert = (owner: string, createdAt: Date, status = 'cancelled') =>
    prisma.booking.create({
      data: {
        id: randomUUID(),
        userId: owner,
        resourceId,
        // cancelled rows are outside the exclusion constraint, so ranges may repeat
        startsAt: new Date(base + 86_400_000),
        endsAt: new Date(base + 86_400_000 + 3_600_000),
        status,
        holdExpiresAt: null,
        amountMinor: 500,
        currency: 'UAH',
        createdAt,
      },
    });

  async function pageThrough(limit: number, filters: { status?: 'cancelled' | 'confirmed' } = {}) {
    const pages: { id: string; createdAt: Date }[][] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 20; guard++) {
      const { data, nextCursor } = await repo.findList({ userId, limit, cursor, filters });
      pages.push(
        await prisma.booking
          .findMany({
            where: { id: { in: data.map((d) => d.id) } },
            select: { id: true, createdAt: true },
          })
          .then((rows) =>
            data.map((d) => rows.find((r) => r.id === d.id) as { id: string; createdAt: Date }),
          ),
      );
      if (!nextCursor) return pages;
      cursor = nextCursor;
    }
    throw new Error('pagination did not terminate');
  }

  beforeAll(async () => {
    prisma = new PrismaService(
      new ConfigService({ DATABASE_URL: assertTestDb(RAW_DB_URL as string) }),
    );
    await prisma.$connect();
    repo = new PrismaBookingRepository(prisma);

    for (const id of [userId, otherUserId]) {
      await prisma.user.create({
        data: {
          id,
          name: 'Pagination User',
          email: `${id}@reserva.test`,
          passwordHash: 'dummy',
          role: 'customer',
        },
      });
    }
    await prisma.resource.create({
      data: {
        id: resourceId,
        name: 'Pagination Court',
        description: 'Test',
        type: 'court',
        capacity: 4,
        city: 'Kyiv',
        timezone: 'Europe/Kyiv',
        pricePerHour: 500,
      },
    });

    for (const off of createdAtOffsets) await insert(userId, new Date(base + off));
    await insert(userId, new Date(base + 5000), 'confirmed');
    await insert(otherUserId, new Date(base + 6000)); // must never leak into userId's list
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.booking.deleteMany({ where: { resourceId } });
    await prisma.resource.deleteMany({ where: { id: resourceId } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
    await prisma.onModuleDestroy();
  });

  it('returns every row exactly once, newest first, across pages (including created_at ties)', async () => {
    const pages = await pageThrough(3);
    const flat = pages.flat();

    expect(flat).toHaveLength(createdAtOffsets.length + 1); // + the confirmed one
    expect(new Set(flat.map((r) => r.id)).size).toBe(flat.length); // no duplicates
    for (let i = 1; i < flat.length; i++) {
      const prev = flat[i - 1];
      const curr = flat[i];
      if (prev && curr) {
        expect(prev.createdAt.getTime()).toBeGreaterThanOrEqual(curr.createdAt.getTime());
      }
    }
    expect(pages.map((p) => p.length)).toEqual([3, 3, 2]);
  });

  it('works with limit=1 (every page boundary lands on or next to a tie)', async () => {
    const flat = (await pageThrough(1)).flat();
    expect(flat).toHaveLength(createdAtOffsets.length + 1);
    expect(new Set(flat.map((r) => r.id)).size).toBe(flat.length);
  });

  it("applies filters together with the cursor and never returns another user's rows", async () => {
    const flat = (await pageThrough(2, { status: 'cancelled' })).flat();
    expect(flat).toHaveLength(createdAtOffsets.length);

    const owners = await prisma.booking.findMany({
      where: { id: { in: flat.map((r) => r.id) } },
      select: { userId: true, status: true },
    });
    expect(owners.every((o) => o.userId === userId && o.status === 'cancelled')).toBe(true);
  });
});
