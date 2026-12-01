import { Injectable, Inject, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Worker, Job } from 'bullmq';
import { AVAILABILITY_CACHE, AvailabilityCachePort } from '../application/availability-cache.port';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

interface OutboxEventJob {
  aggregateType: string;
  aggregateId: string;
  type: string;
  payload: Record<string, unknown> | null;
}

@Injectable()
export class AvailabilityInvalidationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AvailabilityInvalidationService.name);
  private worker: Worker | null = null;

  constructor(
    @Inject(AVAILABILITY_CACHE) private readonly availabilityCache: AvailabilityCachePort,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    const redisUrl = this.configService.get<string>('REDIS_URL') ?? 'redis://localhost:6379';

    this.worker = new Worker(
      'reserva-events',
      async (job: Job<OutboxEventJob>) => {
        const { type, aggregateType, aggregateId, payload } = job.data;
        if (!type.startsWith('booking.') && !type.startsWith('payment.')) return;

        let resourceId = typeof payload?.resourceId === 'string' ? payload.resourceId : null;

        if (!resourceId) {
          const bookingId =
            (payload?.bookingId as string) ?? (aggregateType === 'booking' ? aggregateId : null);
          if (bookingId) {
            const booking = await this.prisma.booking.findUnique({
              where: { id: bookingId },
              select: { resourceId: true },
            });
            if (booking) {
              resourceId = booking.resourceId;
            }
          }
        }

        if (typeof resourceId !== 'string' || resourceId.length === 0) {
          this.logger.warn(
            `Event ${type} (job ${job.id}) could not resolve resourceId, cache not invalidated`,
          );
          return;
        }

        await this.availabilityCache.invalidateResource(resourceId);
      },
      { connection: { url: redisUrl } },
    );

    this.worker.on('error', (err) => {
      this.logger.error(`AvailabilityInvalidation Worker error: ${err.message}`);
    });

    this.worker.on('failed', (job, err) => {
      this.logger.error(
        `Invalidation job ${job?.id ?? '?'} failed (attempt ${job?.attemptsMade ?? '?'}): ${err.message}`,
      );
    });

    this.logger.log('AvailabilityInvalidationService worker listening to reserva-events queue');
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
    }
    this.logger.log('AvailabilityInvalidationService destroyed');
  }
}
