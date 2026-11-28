import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../infrastructure/database/prisma.service';

@Injectable()
export class OutboxRelayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayService.name);
  private eventsQueue: Queue;
  private intervalTimer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {
    const redisUrl = this.configService.get<string>('REDIS_URL') ?? 'redis://localhost:6379';
    this.eventsQueue = new Queue('reserva-events', {
      connection: { url: redisUrl },
    });
  }

  onModuleInit(): void {
    // Start polling outbox events every 1000ms (1s)
    this.intervalTimer = setInterval(() => {
      void this.processOutbox();
    }, 1000);
    this.logger.log('OutboxRelayService initialized and polling every 1s');
  }

  async onModuleDestroy(): Promise<void> {
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
    }
    await this.eventsQueue.close();
    this.logger.log('OutboxRelayService destroyed');
  }

  async processOutbox(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      const events = await this.prisma.$queryRaw<
        {
          id: string;
          aggregate_type: string;
          aggregate_id: string;
          type: string;
          payload: unknown;
          created_at: Date;
          attempts: number;
        }[]
      >`
        SELECT id, aggregate_type, aggregate_id, type, payload, created_at, attempts
        FROM outbox_events
        WHERE published_at IS NULL
        ORDER BY created_at ASC
        LIMIT 100
        FOR UPDATE SKIP LOCKED;
      `;

      for (const event of events) {
        try {
          await this.eventsQueue.add(event.type, {
            id: event.id,
            aggregateType: event.aggregate_type,
            aggregateId: event.aggregate_id,
            type: event.type,
            payload: event.payload,
            createdAt: event.created_at,
          });
          this.logger.log(`Event added to queue: ${event.type} (ID: ${event.id})`);

          await this.prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
              publishedAt: new Date(),
              attempts: event.attempts + 1,
              lastError: null,
            },
          });
        } catch (error: unknown) {
          const errMessage = error instanceof Error ? error.message : String(error);
          this.logger.error(`Failed to publish outbox event ${event.id}: ${errMessage}`);
          await this.prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
              attempts: event.attempts + 1,
              lastError: errMessage,
            },
          });
        }
      }
    } catch (error: unknown) {
      const errMessage = error instanceof Error ? error.message : String(error);
      this.logger.error(`Error polling outbox events: ${errMessage}`);
    } finally {
      this.isProcessing = false;
    }
  }
}
