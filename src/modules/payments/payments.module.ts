import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { PAYMENT_PORT } from './domain/payment.port';
import { PAYMENT_REPOSITORY } from './application/payment.repository';
import { StripePaymentAdapter } from './infrastructure/stripe-payment.adapter';
import { FakePaymentAdapter } from './infrastructure/fake-payment.adapter';
import { PrismaPaymentRepository } from './infrastructure/prisma-payment.repository';

@Module({
  imports: [ConfigModule, DatabaseModule],
  providers: [
    {
      provide: PAYMENT_PORT,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const isTest = configService.get<string>('NODE_ENV') === 'test';
        return isTest ? new FakePaymentAdapter() : new StripePaymentAdapter(configService);
      },
    },
    {
      provide: PAYMENT_REPOSITORY,
      useClass: PrismaPaymentRepository,
    },
    FakePaymentAdapter,
  ],
  exports: [PAYMENT_PORT, PAYMENT_REPOSITORY, FakePaymentAdapter],
})
export class PaymentsModule {}
