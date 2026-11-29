import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PAYMENT_PORT } from './domain/payment.port';
import { StripePaymentAdapter } from './infrastructure/stripe-payment.adapter';
import { FakePaymentAdapter } from './infrastructure/fake-payment.adapter';

@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: PAYMENT_PORT,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const isTest = configService.get<string>('NODE_ENV') === 'test';
        return isTest ? new FakePaymentAdapter() : new StripePaymentAdapter(configService);
      },
    },
    FakePaymentAdapter,
  ],
  exports: [PAYMENT_PORT, FakePaymentAdapter],
})
export class PaymentsModule {}
