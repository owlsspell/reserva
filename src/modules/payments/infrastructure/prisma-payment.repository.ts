import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { PaymentRepository } from '../application/payment.repository';

@Injectable()
export class PrismaPaymentRepository implements PaymentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async upsertPayment(params: {
    bookingId: string;
    provider: string;
    providerPaymentId: string;
    status: string;
    amountMinor: number;
    currency: string;
  }): Promise<void> {
    await this.prisma.payment.upsert({
      where: { providerPaymentId: params.providerPaymentId },
      update: {
        status: params.status,
        amountMinor: params.amountMinor,
        currency: params.currency,
      },
      create: {
        bookingId: params.bookingId,
        provider: params.provider,
        providerPaymentId: params.providerPaymentId,
        status: params.status,
        amountMinor: params.amountMinor,
        currency: params.currency,
      },
    });
  }
}
