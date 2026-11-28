import { Module } from '@nestjs/common';
import { IDEMPOTENCY_REPOSITORY } from './ports/idempotency.repository';
import { PrismaIdempotencyRepository } from './infrastructure/prisma-idempotency.repository';
import { IdempotencyInterceptor } from './idempotency.interceptor';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { CLOCK } from '../time/clock';
import { SystemClock } from '../time/system-clock';

@Module({
  imports: [DatabaseModule],
  providers: [
    {
      provide: IDEMPOTENCY_REPOSITORY,
      useClass: PrismaIdempotencyRepository,
    },
    {
      provide: CLOCK,
      useClass: SystemClock,
    },
    IdempotencyInterceptor,
  ],
  exports: [IDEMPOTENCY_REPOSITORY, IdempotencyInterceptor, CLOCK],
})
export class IdempotencyModule {}
