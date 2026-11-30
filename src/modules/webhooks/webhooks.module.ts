import { Module } from '@nestjs/common';
import { WebhooksController } from './presentation/webhooks.controller';
import { ProcessStripeWebhookUseCase } from './application/process-stripe-webhook.use-case';
import { WEBHOOK_EVENT_REPOSITORY } from './application/webhook-event.repository';
import { PrismaWebhookEventRepository } from './infrastructure/prisma-webhook-event.repository';
import { PaymentsModule } from '../payments/payments.module';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { ConfigModule } from '../../config/config.module';
import { CLOCK } from '../../common/time/clock';
import { SystemClock } from '../../common/time/system-clock';

@Module({
  imports: [PaymentsModule, DatabaseModule, ConfigModule],
  controllers: [WebhooksController],
  providers: [
    ProcessStripeWebhookUseCase,
    {
      provide: WEBHOOK_EVENT_REPOSITORY,
      useClass: PrismaWebhookEventRepository,
    },
    {
      provide: CLOCK,
      useClass: SystemClock,
    },
  ],
})
export class WebhooksModule {}
