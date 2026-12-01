import { TimeInterval } from '../../resources/domain/opening-hours.policy';
import { Injectable } from '@nestjs/common';
import { BookingRepository } from '../application/booking.repository';
import { Booking, BookingStatus } from '../domain/booking';
import { TimeRange } from '../domain/time-range';
import { Money } from '../domain/money';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { HoldLimitReachedError, SlotUnavailableError } from '../domain/booking-errors';
import {
  decodeCursor,
  processPaginatedRecords,
} from '../../../infrastructure/database/cursor-pagination.helper';
import { Prisma, Booking as PrismaBookingModel } from '@prisma/client';

/**
 * Interactive transaction limits. Prisma defaults (maxWait 2s / timeout 5s) are too tight
 * when requests queue on the per-user / per-resource advisory locks.
 */
const TX_OPTIONS = { maxWait: 5_000, timeout: 15_000 } as const;

const EXCLUSION_VIOLATION = /23P01|bookings_no_overlap/;

/** Postgres exclusion_violation (SQLSTATE 23P01) in any shape Prisma may wrap it in. */
function isExclusionViolation(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const meta = (error as { meta?: unknown }).meta;
  const haystack = error.message + (meta ? JSON.stringify(meta) : '');
  return EXCLUSION_VIOLATION.test(haystack);
}

@Injectable()
export class PrismaBookingRepository implements BookingRepository {
  constructor(private readonly prisma: PrismaService) {}

  private toDomain(record: PrismaBookingModel): Booking {
    return Booking.reconstitute({
      id: record.id,
      userId: record.userId,
      resourceId: record.resourceId,
      range: TimeRange.of(record.startsAt, record.endsAt),
      status: record.status as BookingStatus,
      amount: Money.of(record.amountMinor, record.currency),
      holdExpiresAt: record.holdExpiresAt ?? record.createdAt,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
  }

  /**
   * Single place that expires held bookings. `picked` must be a `SELECT id FROM bookings ... FOR UPDATE`
   * fragment. Status transition and outbox event are written in ONE statement, so they can never
   * diverge, and the `status = 'held'` re-check makes the transition atomic against concurrent
   * cancel/confirm.
   * NB: outbox_events.id has no DB default (uuid() is client-side in Prisma), so it is generated here.
   */
  private async expireHeld(client: Prisma.TransactionClient, picked: Prisma.Sql): Promise<number> {
    const rows = await client.$queryRaw<{ count: number }[]>`
      WITH picked AS (${picked}),
      updated AS (
        UPDATE bookings b
        SET status = 'expired', updated_at = NOW(), version = b.version + 1
        FROM picked p
        WHERE b.id = p.id AND b.status = 'held'
        RETURNING b.id, b.user_id, b.resource_id
      ),
      outbox AS (
        INSERT INTO outbox_events (id, aggregate_type, aggregate_id, type, payload)
        SELECT
          gen_random_uuid()::text,
          'booking',
          u.id,
          'booking.expired',
          jsonb_build_object(
            'bookingId', u.id,
            'userId', u.user_id,
            'resourceId', u.resource_id,
            'expiredAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          )
        FROM updated u
      )
      SELECT COUNT(*)::int AS count FROM updated
    `;
    return rows[0]?.count ?? 0;
  }

  async countActiveHolds(userId: string): Promise<number> {
    return this.prisma.booking.count({
      where: {
        userId,
        status: 'held',
        holdExpiresAt: { gt: new Date() },
      },
    });
  }

  async findById(id: string): Promise<Booking | null> {
    const record = await this.prisma.booking.findUnique({ where: { id } });
    if (!record) return null;
    return this.toDomain(record);
  }

  async findList(params: {
    userId: string;
    limit: number;
    cursor?: string;
    filters: {
      status?: BookingStatus;
      from?: Date;
      to?: Date;
    };
  }): Promise<{ data: Booking[]; nextCursor: string | null }> {
    const { userId, limit, cursor, filters } = params;
    const decodedCursor = decodeCursor(cursor);

    // Keyset pagination on (created_at DESC, id DESC): matches the
    // bookings_user_id_created_at_id_idx index and gives a real "newest first" order
    // (ids are random UUIDv4, so ordering by id alone is not chronological).
    // Legacy id-only cursors have no createdAt and are ignored (list restarts from page 1).
    const cursorAt = decodedCursor?.createdAt ? new Date(decodedCursor.createdAt) : undefined;
    const cursorFilter: Prisma.BookingWhereInput =
      decodedCursor && cursorAt && !Number.isNaN(cursorAt.getTime())
        ? {
            OR: [
              { createdAt: { lt: cursorAt } },
              { createdAt: cursorAt, id: { lt: decodedCursor.id } },
            ],
          }
        : {};

    const where: Prisma.BookingWhereInput = {
      userId,
      status: filters.status,
      startsAt: filters.from ? { gte: filters.from } : undefined,
      endsAt: filters.to ? { lte: filters.to } : undefined,
      ...cursorFilter,
    };

    const records = await this.prisma.booking.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    return processPaginatedRecords(
      records,
      limit,
      (r) => this.toDomain(r),
      (r) => ({ id: r.id, createdAt: r.createdAt.toISOString() }),
    );
  }

  async cancel(
    bookingId: string,
    userId: string,
    isAdmin: boolean,
    outboxEvent: {
      aggregateType: string;
      aggregateId: string;
      type: string;
      payload: unknown;
    },
  ): Promise<Booking | null> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();

      // Conditional update = atomic check-and-set. A concurrent expire/cancel/confirm that
      // wins the row makes this match 0 rows (READ COMMITTED re-checks the WHERE after the lock wait).
      const { count } = await tx.booking.updateMany({
        where: {
          id: bookingId,
          status: { in: ['held', 'confirmed'] },
          ...(isAdmin ? {} : { userId }),
        },
        data: {
          status: 'cancelled',
          cancelledAt: now,
          updatedAt: now,
          version: { increment: 1 },
        },
      });

      if (count === 0) {
        return null;
      }

      const updatedRecord = await tx.booking.findUniqueOrThrow({ where: { id: bookingId } });

      await tx.outboxEvent.create({
        data: {
          aggregateType: outboxEvent.aggregateType,
          aggregateId: outboxEvent.aggregateId,
          type: outboxEvent.type,
          payload: outboxEvent.payload as unknown as Prisma.InputJsonValue,
        },
      });

      return this.toDomain(updatedRecord);
    }, TX_OPTIONS);
  }

  async createHold(
    booking: Booking,
    outboxEvent: {
      aggregateType: string;
      aggregateId: string;
      type: string;
      payload: unknown;
    },
    maxActiveHolds: number,
  ): Promise<void> {
    const resourceId = booking.resourceId;
    const startsAt = booking.range.start;
    const endsAt = booking.range.end;

    try {
      await this.prisma.$transaction(async (tx) => {
        // 3a. Advisory locks (released automatically on commit/rollback).
        // ALWAYS taken in the same order (user, then resource) so they can never deadlock.
        //  - user lock: makes "count active holds + insert" atomic per user (hold limit);
        //  - resource lock: serializes attempts per resource; without it concurrent
        //    partially-overlapping INSERTs wait on each other's uncommitted rows in the
        //    exclusion constraint check and can deadlock (40P01 / P2034).
        // The exclusion constraint stays as the last line of defence.
        const userLockKey = `user:${booking.userId}`;
        const resourceLockKey = `resource:${resourceId}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userLockKey}::text, 0))`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${resourceLockKey}::text, 0))`;

        // 3a'. Authoritative hold-limit check (the use case's check is only a fast pre-check)
        const activeHolds = await tx.booking.count({
          where: {
            userId: booking.userId,
            status: 'held',
            holdExpiresAt: { gt: new Date() },
          },
        });
        if (activeHolds >= maxActiveHolds) {
          throw new HoldLimitReachedError('Maximum active holds limit reached');
        }

        // 3b. Lazy expiry: free stale holds that block this interval (and emit booking.expired for them).
        // clock_timestamp(), not NOW(): NOW() is frozen at transaction start and we may have waited on the locks.
        // Plain FOR UPDATE (no SKIP LOCKED): if a concurrent cancel/confirm holds the row, wait for its outcome.
        await this.expireHeld(
          tx,
          Prisma.sql`
            SELECT id
            FROM bookings
            WHERE resource_id = ${resourceId}
              AND status = 'held'
              AND hold_expires_at <= clock_timestamp()
              AND tstzrange(starts_at, ends_at, '[)') && tstzrange(${startsAt}::timestamptz, ${endsAt}::timestamptz, '[)')
            FOR UPDATE
          `,
        );

        // 3c. INSERT booking
        await tx.booking.create({
          data: {
            id: booking.id,
            userId: booking.userId,
            resourceId: booking.resourceId,
            startsAt: booking.range.start,
            endsAt: booking.range.end,
            status: booking.status,
            holdExpiresAt: booking.holdExpiresAt,
            amountMinor: booking.amount.amountMinor,
            currency: booking.amount.currency,
          },
        });

        // 3d. INSERT outbox event
        await tx.outboxEvent.create({
          data: {
            aggregateType: outboxEvent.aggregateType,
            aggregateId: outboxEvent.aggregateId,
            type: outboxEvent.type,
            payload: outboxEvent.payload as unknown as Prisma.InputJsonValue,
          },
        });
      }, TX_OPTIONS);
    } catch (error: unknown) {
      // Only a real exclusion violation means "slot taken". Other raw-query failures
      // (P2010 for syntax/timeouts/etc.) must surface as the bugs they are.
      if (isExclusionViolation(error)) {
        throw new SlotUnavailableError('Selected time slot is already booked or held');
      }
      throw error;
    }
  }

  async expireStaleHoldsBatch(limit = 500): Promise<number> {
    return this.expireHeld(
      this.prisma,
      Prisma.sql`
        SELECT id
        FROM bookings
        WHERE status = 'held' AND hold_expires_at <= NOW()
        ORDER BY hold_expires_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      `,
    );
  }

  async expireBooking(bookingId: string): Promise<boolean> {
    const count = await this.expireHeld(
      this.prisma,
      Prisma.sql`
        SELECT id
        FROM bookings
        WHERE id = ${bookingId} AND status = 'held' AND hold_expires_at <= NOW()
        FOR UPDATE
      `,
    );
    return count > 0;
  }

  async findActiveOrConfirmedForResource(
    resourceId: string,
    from: Date,
    to: Date,
  ): Promise<TimeInterval[]> {
    const records = await this.prisma.booking.findMany({
      where: {
        resourceId,
        startsAt: { lt: to },
        endsAt: { gt: from },
        OR: [{ status: 'confirmed' }, { status: 'held', holdExpiresAt: { gt: new Date() } }],
      },
      select: { startsAt: true, endsAt: true },
    });

    return records.map((r) => ({ start: r.startsAt, end: r.endsAt }));
  }
}
