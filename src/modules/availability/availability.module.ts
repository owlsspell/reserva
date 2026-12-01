import { Module } from '@nestjs/common';
import { ResourcesModule } from '../resources/resources.module';
import { BookingsModule } from '../bookings/bookings.module';
import { GetAvailabilityUseCase } from './application/get-availability.use-case';
import { AvailabilityController } from './presentation/availability.controller';

@Module({
  imports: [ResourcesModule, BookingsModule],
  controllers: [AvailabilityController],
  providers: [GetAvailabilityUseCase],
})
export class AvailabilityModule {}
