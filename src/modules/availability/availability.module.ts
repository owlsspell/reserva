import { Module } from '@nestjs/common';
import { ConfigModule } from '../../config/config.module';
import { ResourcesModule } from '../resources/resources.module';
import { BookingsModule } from '../bookings/bookings.module';
import { GetAvailabilityUseCase } from './application/get-availability.use-case';
import { AVAILABILITY_CACHE } from './application/availability-cache.port';
import { RedisAvailabilityCache } from './infrastructure/redis-availability.cache';
import { AvailabilityInvalidationService } from './infrastructure/availability-invalidation.service';
import { AvailabilityController } from './presentation/availability.controller';

@Module({
  imports: [ResourcesModule, BookingsModule, ConfigModule],
  controllers: [AvailabilityController],
  providers: [
    GetAvailabilityUseCase,
    {
      provide: AVAILABILITY_CACHE,
      useClass: RedisAvailabilityCache,
    },
    AvailabilityInvalidationService,
  ],
  exports: [AVAILABILITY_CACHE],
})
export class AvailabilityModule {}
