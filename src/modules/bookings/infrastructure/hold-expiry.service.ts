import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Inject } from '@nestjs/common';
import { Queue, Worker, Job } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { BOOKING_REPOSITORY, BookingRepository } from '../application/booking.repository';

const SWEEP_INTERVAL_MS = 30_000;
const SWEEP_BATCH_SIZE = 500;
/** Upper bound per tick so one sweep can't monopolise the DB after a long outage. */
const SWEEP_MAX_BATCHES = 20;

@Injectable()
export class HoldExpiryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HoldExpiryService.name);
  private expiryQueue: Queue;
  private worker: Worker | null = null;
  private sweeperTimer: NodeJS.Timeout | null = null;
  private sweeping = false;

  constructor(
    @Inject(BOOKING_REPOSITORY) private readonly bookingRepository: BookingRepository,
    private readonly configService: ConfigService,
  ) {
    const redisUrl = this.configService.get<string>('REDIS_URL') ?? 'redis://localhost:6379';
    this.expiryQueue = new Queue('reserva-holds', {
      connection: { url: redisUrl },
    });
    // Without a listener an ioredis connection error is an unhandled 'error' event.
    this.expiryQueue.on('error', (err) => {
      this.logger.error(`HoldExpiry Queue error: ${err.message}`);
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

    this.worker.on('failed', (job, err) => {
      this.logger.error(
        `Expire job ${job?.id ?? '?'} failed (attempt ${job?.attemptsMade ?? '?'}): ${err.message}`,
      );
    });

    // Sweeper safety net using SKIP LOCKED
    this.sweeperTimer = setInterval(() => {
      void this.runSweeper();
    }, SWEEP_INTERVAL_MS);
    this.sweeperTimer.unref();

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
        jobId: `expire-${bookingId}`,
        attempts: 5,
        backoff: { type: 'exponential', delay: 1_000 },
        removeOnComplete: true,
        removeOnFail: { count: 1_000 },
      },
    );
  }

  async runSweeper(): Promise<number> {
    // setInterval doesn't wait for the previous tick; never run two sweeps in one process.
    if (this.sweeping) return 0;
    this.sweeping = true;

    let total = 0;
    try {
      for (let i = 0; i < SWEEP_MAX_BATCHES; i++) {
        const count = await this.bookingRepository.expireStaleHoldsBatch(SWEEP_BATCH_SIZE);
        total += count;
        if (count < SWEEP_BATCH_SIZE) break;
      }
      if (total > 0) {
        this.logger.log(`Sweeper expired ${total} stale holds via SKIP LOCKED`);
      }
      return total;
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(`Sweeper failed: ${msg}`);
      return total;
    } finally {
      this.sweeping = false;
    }
  }
}
