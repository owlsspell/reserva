import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { ResourcesModule } from '../resources/resources.module';
import { UsersModule } from '../users/users.module';
import { PaymentsModule } from '../payments/payments.module';
import { ConfigModule } from '../../config/config.module';
import { BOOKING_REPOSITORY } from './application/booking.repository';
import { PrismaBookingRepository } from './infrastructure/prisma-booking.repository';
import { CreateHoldUseCase } from './application/create-hold.use-case';
import { GetBookingsUseCase } from './application/get-bookings.use-case';
import { GetBookingByIdUseCase } from './application/get-booking-by-id.use-case';
import { CancelBookingUseCase } from './application/cancel-booking.use-case';
import { CreatePaymentIntentUseCase } from './application/create-payment-intent.use-case';
import { HoldExpiryService } from './infrastructure/hold-expiry.service';
import { BookingsController } from './presentation/bookings.controller';
import { CLOCK } from '../../common/time/clock';
import { SystemClock } from '../../common/time/system-clock';
import { IdempotencyModule } from '../../common/idempotency/idempotency.module';

@Module({
  imports: [
    DatabaseModule,
    ResourcesModule,
    UsersModule,
    PaymentsModule,
    IdempotencyModule,
    ConfigModule,
  ],
  controllers: [BookingsController],
  providers: [
    {
      provide: BOOKING_REPOSITORY,
      useClass: PrismaBookingRepository,
    },
    CreateHoldUseCase,
    GetBookingsUseCase,
    GetBookingByIdUseCase,
    CancelBookingUseCase,
    CreatePaymentIntentUseCase,
    HoldExpiryService,
    {
      provide: CLOCK,
      useClass: SystemClock,
    },
  ],
  exports: [
    BOOKING_REPOSITORY,
    CreateHoldUseCase,
    GetBookingsUseCase,
    GetBookingByIdUseCase,
    CancelBookingUseCase,
    CreatePaymentIntentUseCase,
    HoldExpiryService,
  ],
})
export class BookingsModule {}
