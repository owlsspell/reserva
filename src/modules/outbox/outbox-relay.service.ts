import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../infrastructure/database/prisma.service';

const POLL_INTERVAL_MS = 1_000;
const BATCH_SIZE = 100;
const MAX_ATTEMPTS = 10;

interface OutboxRow {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  type: string;
  payload: unknown;
  created_at: Date;
  attempts: number;
}

@Injectable()
export class OutboxRelayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayService.name);
  private eventsQueue: Queue;
  private intervalTimer: NodeJS.Timeout | null = null;
  private currentRun: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {
    const redisUrl = this.configService.get<string>('REDIS_URL') ?? 'redis://localhost:6379';
    this.eventsQueue = new Queue('reserva-events', {
      connection: { url: redisUrl },
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 1_000 },
        removeOnComplete: { age: 3_600 },
        removeOnFail: { count: 1_000 },
      },
    });
    this.eventsQueue.on('error', (err) => {
      this.logger.error(`Outbox Queue error: ${err.message}`);
    });
  }

  onModuleInit(): void {
    this.intervalTimer = setInterval(() => {
      void this.processOutbox();
    }, POLL_INTERVAL_MS);
    this.intervalTimer.unref();
    this.logger.log(`OutboxRelayService initialized and polling every ${POLL_INTERVAL_MS}ms`);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
    }
    if (this.currentRun) {
      await this.currentRun.catch(() => undefined);
    }
    await this.eventsQueue.close();
    this.logger.log('OutboxRelayService destroyed');
  }

  /** Never runs two polls at once in one process. */
  processOutbox(): Promise<void> {
    if (this.currentRun) return this.currentRun;
    this.currentRun = this.doProcessOutbox().finally(() => {
      this.currentRun = null;
    });
    return this.currentRun;
  }

  private async doProcessOutbox(): Promise<void> {
    try {
      // No FOR UPDATE SKIP LOCKED: outside a transaction it locks nothing.
      // Duplicate publishing (several instances / overlapping ticks) is prevented by jobId = event.id below.
      const events = await this.prisma.$queryRaw<OutboxRow[]>`
        SELECT id, aggregate_type, aggregate_id, type, payload, created_at, attempts
        FROM outbox_events
        WHERE published_at IS NULL
          AND attempts < ${MAX_ATTEMPTS}
        ORDER BY created_at ASC
        LIMIT ${BATCH_SIZE};
      `;

      const publishedIds: string[] = [];

      for (const event of events) {
        try {
          await this.eventsQueue.add(
            event.type,
            {
              id: event.id,
              aggregateType: event.aggregate_type,
              aggregateId: event.aggregate_id,
              type: event.type,
              payload: event.payload,
              createdAt: event.created_at,
            },
            { jobId: event.id }, // BullMQ ignores a second add with the same id
          );
          publishedIds.push(event.id);
          this.logger.log(`Event added to queue: ${event.type} (ID: ${event.id})`);
        } catch (error: unknown) {
          const errMessage = error instanceof Error ? error.message : String(error);
          this.logger.error(`Failed to publish outbox event ${event.id}: ${errMessage}`);
          try {
            await this.prisma.outboxEvent.update({
              where: { id: event.id },
              data: { attempts: event.attempts + 1, lastError: errMessage },
            });
          } catch (updateError: unknown) {
            const updMessage =
              updateError instanceof Error ? updateError.message : String(updateError);
            this.logger.error(`Failed to record error for outbox event ${event.id}: ${updMessage}`);
          }
        }
      }

      if (publishedIds.length > 0) {
        // If this fails, the next tick re-adds the same jobIds, which BullMQ dedupes.
        await this.prisma.outboxEvent.updateMany({
          where: { id: { in: publishedIds } },
          data: { publishedAt: new Date(), attempts: { increment: 1 }, lastError: null },
        });
      }
    } catch (error: unknown) {
      const errMessage = error instanceof Error ? error.message : String(error);
      this.logger.error(`Error polling outbox events: ${errMessage}`);
    }
  }
}
