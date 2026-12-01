import { AvailabilityResponse } from './get-availability.use-case';

export const AVAILABILITY_CACHE = Symbol('AVAILABILITY_CACHE');

export interface AvailabilityCachePort {
  /**
   * Current cache version of the resource, or null if the cache is unavailable.
   * Must be read BEFORE reading data from the DB and passed to `set`,
   * so data computed before an invalidation can never be read after it.
   */
  getVersion(resourceId: string): Promise<string | null>;

  get(resourceId: string, version: string, queryKey: string): Promise<AvailabilityResponse | null>;

  set(
    resourceId: string,
    version: string,
    queryKey: string,
    value: AvailabilityResponse,
    ttlSeconds: number,
  ): Promise<void>;

  /** Bumps the resource version: all previously cached entries become unreachable. Throws on failure (so the caller can retry). */
  invalidateResource(resourceId: string): Promise<void>;
}
