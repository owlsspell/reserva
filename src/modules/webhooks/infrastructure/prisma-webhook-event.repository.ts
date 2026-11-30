import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  WebhookEventRepository,
  WebhookRegistration,
} from '../application/webhook-event.repository';

@Injectable()
export class PrismaWebhookEventRepository implements WebhookEventRepository {
  constructor(private readonly prisma: PrismaService) {}

  async registerEvent(params: {
    provider: string;
    providerEventId: string;
    type: string;
    payload: unknown;
  }): Promise<WebhookRegistration> {
    try {
      await this.prisma.webhookEvent.create({
        data: {
          provider: params.provider,
          providerEventId: params.providerEventId,
          type: params.type,
          payload: params.payload as Prisma.InputJsonValue,
        },
      });
      return 'new';
    } catch (error: unknown) {
      if (!this.isUniqueViolation(error)) throw error;
    }

    // Подія вже існує. Якщо вона не оброблена до кінця (попередня спроба впала),
    // Stripe-ретрай має обробити її ще раз.
    const existing = await this.prisma.webhookEvent.findUnique({
      where: {
        provider_providerEventId: {
          provider: params.provider,
          providerEventId: params.providerEventId,
        },
      },
      select: { processedAt: true },
    });
    return existing?.processedAt ? 'processed' : 'retry';
  }

  async markProcessed(provider: string, providerEventId: string, processedAt: Date): Promise<void> {
    await this.prisma.webhookEvent.update({
      where: {
        provider_providerEventId: { provider, providerEventId },
      },
      data: { processedAt },
    });
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code: string }).code === 'P2002'
    );
  }
}
