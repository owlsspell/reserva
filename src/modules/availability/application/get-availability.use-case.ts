import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import {
  RESOURCE_REPOSITORY,
  ResourceRepository,
} from '../../resources/application/resource.repository';
import {
  BOOKING_REPOSITORY,
  BookingRepository,
} from '../../bookings/application/booking.repository';
import { AvailabilityPolicy } from '../domain/availability.policy';
import { AVAILABILITY_CACHE, AvailabilityCachePort } from './availability-cache.port';

export interface GetAvailabilityQuery {
  from: string;
  to: string;
  durationMinutes?: number;
}

export interface AvailabilitySlot {
  startsAt: string;
  endsAt: string;
}

export interface AvailabilityResponse {
  resourceId: string;
  timezone: string;
  durationMinutes: number;
  slots: AvailabilitySlot[];
}

const DEFAULT_DURATION_MINUTES = 60;
const MAX_DURATION_MINUTES = 24 * 60;
const CACHE_TTL_SECONDS = 10;

@Injectable()
export class GetAvailabilityUseCase {
  constructor(
    @Inject(RESOURCE_REPOSITORY) private readonly resourceRepository: ResourceRepository,
    @Inject(BOOKING_REPOSITORY) private readonly bookingRepository: BookingRepository,
    @Inject(AVAILABILITY_CACHE) private readonly availabilityCache: AvailabilityCachePort,
  ) {}

  async execute(resourceId: string, query: GetAvailabilityQuery): Promise<AvailabilityResponse> {
    const resource = await this.resourceRepository.findById(resourceId);
    if (!resource || resource.archivedAt) {
      throw new NotFoundException('Resource not found');
    }

    const props = resource.getProps();

    // Query params arrive as strings at runtime, so convert explicitly.
    // Only "not provided" falls back to the default: 0, "abc" or 1.5 are rejected, not silently replaced.
    const rawDuration: unknown = query.durationMinutes;
    const durationMinutes =
      rawDuration === undefined || rawDuration === null
        ? DEFAULT_DURATION_MINUTES
        : Number(rawDuration);

    if (
      !Number.isInteger(durationMinutes) ||
      durationMinutes <= 0 ||
      durationMinutes > MAX_DURATION_MINUTES
    ) {
      throw new BadRequestException(
        `Duration must be a whole number of minutes between 1 and ${MAX_DURATION_MINUTES}`,
      );
    }

    const from = new Date(query.from);
    const to = new Date(query.to);

    if (isNaN(from.getTime()) || isNaN(to.getTime())) {
      throw new BadRequestException('Invalid date format for "from" or "to"');
    }

    if (from >= to) {
      throw new BadRequestException('"from" must be earlier than "to"');
    }

    // Normalized key: the same instant always maps to the same key, and raw user input never reaches Redis.
    const queryKey = `${from.toISOString()}:${to.toISOString()}:${durationMinutes}`;

    // The version MUST be read before touching the DB. If an invalidation happens while we compute,
    // the result is written under the old version, which nobody reads anymore.
    const version = await this.availabilityCache.getVersion(resourceId);

    if (version !== null) {
      const cached = await this.availabilityCache.get(resourceId, version, queryKey);
      if (cached) {
        return cached;
      }
    }

    const [schedules, blackouts, existingBookings] = await Promise.all([
      this.resourceRepository.getSchedules(resourceId),
      this.resourceRepository.getBlackouts(resourceId),
      this.bookingRepository.findActiveOrConfirmedForResource(resourceId, from, to),
    ]);

    const slots = AvailabilityPolicy.calculateAvailableSlots({
      from,
      to,
      durationMinutes,
      timezone: props.timezone,
      schedules,
      blackouts,
      existingBookings,
      notBefore: new Date(), // never offer slots that already started
    });

    const result: AvailabilityResponse = {
      resourceId: props.id,
      timezone: props.timezone,
      durationMinutes,
      slots: slots.map((s) => ({
        startsAt: s.start.toISOString(),
        endsAt: s.end.toISOString(),
      })),
    };

    if (version !== null) {
      await this.availabilityCache.set(resourceId, version, queryKey, result, CACHE_TTL_SECONDS);
    }

    return result;
  }
}
