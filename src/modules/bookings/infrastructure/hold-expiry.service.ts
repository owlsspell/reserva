import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Inject } from '@nestjs/common';
import { Queue, Worker, Job } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { BOOKING_REPOSITORY, BookingRepository } from '../application/booking.repository';

@Injectable()
export class HoldExpiryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HoldExpiryService.name);
  private expiryQueue: Queue;
  private worker: Worker | null = null;
  private sweeperTimer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(BOOKING_REPOSITORY) private readonly bookingRepository: BookingRepository,
    private readonly configService: ConfigService,
  ) {
    const redisUrl = this.configService.get<string>('REDIS_URL') ?? 'redis://localhost:6379';
    this.expiryQueue = new Queue('reserva-holds', {
      connection: { url: redisUrl },
    });
  }

  onModuleInit(): void {
    const redisUrl = this.configService.get<string>('REDIS_URL') ?? 'redis://localhost:6379';

    // Start Worker for 'booking.expire' delayed jobs
    this.worker = new Worker(
      'reserva-holds',
      async (job: Job<{ bookingId: string }>) => {
        if (job.name === 'booking.expire') {
          const { bookingId } = job.data;
          const expired = await this.bookingRepository.expireBooking(bookingId);
          if (expired) {
            this.logger.log(`Hold expired via delayed job: ${bookingId}`);
          }
        }
      },
      { connection: { url: redisUrl } },
    );

    this.worker.on('error', (err) => {
      this.logger.error(`HoldExpiry Worker error: ${err.message}`);
    });

    // Start Sweeper safety net every 30s using SKIP LOCKED
    this.sweeperTimer = setInterval(() => {
      void this.runSweeper();
    }, 30_000);

    this.logger.log('HoldExpiryService initialized (worker & 30s sweeper active)');
  }

  async onModuleDestroy(): Promise<void> {
    if (this.sweeperTimer) {
      clearInterval(this.sweeperTimer);
    }
    if (this.worker) {
      await this.worker.close();
    }
    await this.expiryQueue.close();
    this.logger.log('HoldExpiryService destroyed');
  }

  async scheduleExpiry(bookingId: string, holdExpiresAt: Date): Promise<void> {
    const delay = Math.max(0, holdExpiresAt.getTime() - Date.now());
    await this.expiryQueue.add(
      'booking.expire',
      { bookingId },
      {
        delay,
        jobId: `expire:${bookingId}`,
        removeOnComplete: true,
        removeOnFail: false,
      },
    );
  }

  async runSweeper(): Promise<number> {
    try {
      const count = await this.bookingRepository.expireStaleHoldsBatch(500);
      if (count > 0) {
        this.logger.log(`Sweeper expired ${count} stale holds via SKIP LOCKED`);
      }
      return count;
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(`Sweeper failed: ${msg}`);
      return 0;
    }
  }
}
