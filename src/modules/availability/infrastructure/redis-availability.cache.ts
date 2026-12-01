import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { AvailabilityCachePort } from '../application/availability-cache.port';
import { AvailabilityResponse } from '../application/get-availability.use-case';

/** Version counters live longer than any cached entry (TTL is seconds), so a reset can't resurrect old data. */
const VERSION_TTL_SECONDS = 24 * 60 * 60;

const errMsg = (error: unknown): string => (error instanceof Error ? error.message : String(error));

@Injectable()
export class RedisAvailabilityCache
  implements AvailabilityCachePort, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(RedisAvailabilityCache.name);
  private readonly client: Redis;

  constructor(private readonly configService: ConfigService) {
    const redisUrl = this.configService.get<string>('REDIS_URL') ?? 'redis://localhost:6379';
    this.client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.client.on('error', (err) => {
      this.logger.error(`Redis availability cache error: ${err.message}`);
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.client.connect();
    } catch (error) {
      this.logger.error(`Initial Redis connect failed: ${errMsg(error)}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }

  private versionKey(resourceId: string): string {
    return `avail:ver:${resourceId}`;
  }

  private dataKey(resourceId: string, version: string, queryKey: string): string {
    return `avail:${resourceId}:v${version}:${queryKey}`;
  }

  async getVersion(resourceId: string): Promise<string | null> {
    try {
      return (await this.client.get(this.versionKey(resourceId))) ?? '0';
    } catch (error) {
      this.logger.error(`Failed to get version for resource ${resourceId}: ${errMsg(error)}`);
      return null;
    }
  }

  async get(
    resourceId: string,
    version: string,
    queryKey: string,
  ): Promise<AvailabilityResponse | null> {
    try {
      const data = await this.client.get(this.dataKey(resourceId, version, queryKey));
      if (!data) return null;
      return JSON.parse(data) as AvailabilityResponse;
    } catch (error) {
      this.logger.error(`Failed to read availability cache: ${errMsg(error)}`);
      return null;
    }
  }

  async set(
    resourceId: string,
    version: string,
    queryKey: string,
    value: AvailabilityResponse,
    ttlSeconds: number,
  ): Promise<void> {
    try {
      await this.client.set(
        this.dataKey(resourceId, version, queryKey),
        JSON.stringify(value),
        'EX',
        ttlSeconds,
      );
    } catch (error) {
      this.logger.error(`Failed to write availability cache: ${errMsg(error)}`);
    }
  }

  async invalidateResource(resourceId: string): Promise<void> {
    // O(1): old entries are never read again and simply expire by their own TTL.
    // Errors are NOT swallowed here: the queue worker should retry a lost invalidation.
    const key = this.versionKey(resourceId);
    await this.client.multi().incr(key).expire(key, VERSION_TTL_SECONDS).exec();
    this.logger.debug(`Invalidated availability cache for resource ${resourceId}`);
  }
}
