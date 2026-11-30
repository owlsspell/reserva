import { Injectable, Inject, BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { WEBHOOK_EVENT_REPOSITORY, WebhookEventRepository } from './webhook-event.repository';
import { PAYMENT_PORT, PaymentPort } from '../../payments/domain/payment.port';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { CLOCK, Clock } from '../../../common/time/clock';

type SucceededOutcome =
  | { kind: 'noop' }
  | { kind: 'confirmed' }
  | {
      kind: 'refund';
      bookingId: string;
      userId: string;
      paymentId: string | null;
      amountMinor: number;
    };

@Injectable()
export class ProcessStripeWebhookUseCase {
  private readonly logger = new Logger(ProcessStripeWebhookUseCase.name);
  private readonly stripe: Stripe;
  private readonly webhookSecret: string;

  constructor(
    @Inject(WEBHOOK_EVENT_REPOSITORY)
    private readonly webhookEventRepository: WebhookEventRepository,
    @Inject(PAYMENT_PORT) private readonly paymentPort: PaymentPort,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {
    const secretKey = this.configService.getOrThrow<string>('STRIPE_SECRET_KEY');
    this.webhookSecret = this.configService.getOrThrow<string>('STRIPE_WEBHOOK_SECRET');
    this.stripe = new Stripe(secretKey, { apiVersion: '2026-11-18.endive' });
  }

  async execute(rawBody: Buffer | string, signature: string): Promise<void> {
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown signature error';
      throw new BadRequestException(`Webhook signature verification failed: ${message}`);
    }

    const provider = 'stripe';
    const providerEventId = event.id;

    const registration = await this.webhookEventRepository.registerEvent({
      provider,
      providerEventId,
      type: event.type,
      payload: event as unknown as Record<string, unknown>,
    });

    if (registration === 'processed') return;

    if (event.type === 'payment_intent.succeeded') {
      await this.handlePaymentIntentSucceeded(event.data.object as Stripe.PaymentIntent);
    } else if (event.type === 'payment_intent.payment_failed') {
      await this.handlePaymentIntentFailed(event.data.object as Stripe.PaymentIntent);
    } else if (event.type === 'charge.refunded') {
      await this.handleChargeRefunded(event.data.object as Stripe.Charge);
    }

    await this.webhookEventRepository.markProcessed(provider, providerEventId, this.clock.now());
  }

  /**
   * All steps are idempotent, so it is safe to rerun after failure:
   *  1) transaction: held -> confirmed (or refund decision);
   *  2) Stripe refund call (with idempotencyKey);
   *  3) transaction: payment -> refunded + outbox.
   * The payment in DB becomes `refunded` ONLY AFTER successful refund in Stripe.
   */
  private async handlePaymentIntentSucceeded(paymentIntent: Stripe.PaymentIntent): Promise<void> {
    const providerPaymentId = paymentIntent.id;
    const bookingId = paymentIntent.metadata?.bookingId;

    if (!bookingId) {
      this.logger.warn(
        `payment_intent.succeeded ${providerPaymentId} has no bookingId in metadata: manual review needed`,
      );
      return;
    }

    const outcome = await this.decideAndConfirm(paymentIntent, bookingId);

    if (outcome.kind !== 'refund') return;

    await this.paymentPort.refundPayment({
      providerPaymentId,
      amountMinor: outcome.amountMinor,
      // Key is per payment intent: one booking can have several payments that need a refund.
      idempotencyKey: `payment:${providerPaymentId}:auto_refund`,
    });

    await this.recordAutoRefund(providerPaymentId, outcome);
  }

  private async decideAndConfirm(
    paymentIntent: Stripe.PaymentIntent,
    bookingId: string,
  ): Promise<SucceededOutcome> {
    const providerPaymentId = paymentIntent.id;
    const now = this.clock.now();

    return this.prisma.$transaction(async (tx): Promise<SucceededOutcome> => {
      const booking = await tx.booking.findUnique({ where: { id: bookingId } });
      if (!booking) {
        this.logger.error(
          `Booking ${bookingId} not found for paid ${providerPaymentId}: manual review needed`,
        );
        return { kind: 'noop' };
      }

      const payment = await tx.payment.findUnique({ where: { providerPaymentId } });

      // This payment was already processed earlier (retry): do nothing.
      if (
        payment &&
        (payment.status === 'succeeded' ||
          payment.status === 'refunded' ||
          payment.status === 'partially_refunded')
      ) {
        return { kind: 'noop' };
      }

      // No payment row and the booking is already confirmed: most likely this same event
      // was confirmed on a previous attempt. Auto-refunding here could return money for a
      // valid booking, so leave it for manual review instead.
      if (!payment && booking.status === 'confirmed') {
        this.logger.error(
          `Paid ${providerPaymentId} has no payment row and booking ${bookingId} is already confirmed: manual review needed`,
        );
        return { kind: 'noop' };
      }

      const { count } = await tx.booking.updateMany({
        where: { id: bookingId, status: 'held' },
        data: { status: 'confirmed', updatedAt: now, version: { increment: 1 } },
      });

      if (count === 1) {
        if (payment) {
          await tx.payment.update({
            where: { providerPaymentId },
            data: { status: 'succeeded', updatedAt: now },
          });
        }
        await tx.outboxEvent.create({
          data: {
            aggregateType: 'booking',
            aggregateId: booking.id,
            type: 'booking.confirmed',
            payload: { bookingId: booking.id, userId: booking.userId, confirmedAt: now },
          },
        });
        return { kind: 'confirmed' };
      }

      // Booking is not in `held` (expired / cancelled / confirmed by another payment),
      // and this payment is not yet processed: money must be refunded.
      const amountMinor =
        paymentIntent.amount_received || payment?.amountMinor || booking.amountMinor;

      return {
        kind: 'refund',
        bookingId: booking.id,
        userId: booking.userId,
        paymentId: payment?.id ?? null,
        amountMinor,
      };
    });
  }

  private async recordAutoRefund(
    providerPaymentId: string,
    outcome: Extract<SucceededOutcome, { kind: 'refund' }>,
  ): Promise<void> {
    const now = this.clock.now();

    await this.prisma.$transaction(async (tx) => {
      if (outcome.paymentId) {
        const { count } = await tx.payment.updateMany({
          where: { providerPaymentId, status: { not: 'refunded' } },
          data: { status: 'refunded', refundedMinor: outcome.amountMinor, updatedAt: now },
        });
        if (count === 0) return;
      }

      await tx.outboxEvent.create({
        data: {
          aggregateType: 'payment',
          aggregateId: outcome.paymentId ?? outcome.bookingId,
          type: 'payment.auto_refunded',
          payload: {
            bookingId: outcome.bookingId,
            userId: outcome.userId,
            providerPaymentId,
            amountMinor: outcome.amountMinor,
            refundedAt: now,
          },
        },
      });
    });
  }

  private async handlePaymentIntentFailed(paymentIntent: Stripe.PaymentIntent): Promise<void> {
    // Only pending -> failed: delayed/reordered event must not overwrite succeeded/refunded.
    await this.prisma.payment.updateMany({
      where: { providerPaymentId: paymentIntent.id, status: 'pending' },
      data: { status: 'failed', updatedAt: this.clock.now() },
    });
  }

  private async handleChargeRefunded(charge: Stripe.Charge): Promise<void> {
    const paymentIntentId =
      typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;

    if (!paymentIntentId) {
      this.logger.warn(`charge.refunded ${charge.id} has no payment_intent: manual review needed`);
      return;
    }

    const amountRefunded = charge.amount_refunded;
    const now = this.clock.now();

    await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({
        where: { providerPaymentId: paymentIntentId },
      });

      if (!payment) {
        this.logger.warn(
          `Payment not found for refunded charge ${charge.id} (PI: ${paymentIntentId})`,
        );
        return;
      }

      if (payment.status === 'refunded') {
        return;
      }

      // Events can arrive out of order: an older event with a smaller refunded amount
      // must not overwrite a newer, larger one.
      if (amountRefunded < payment.refundedMinor) {
        this.logger.warn(
          `Stale charge.refunded ${charge.id}: ${amountRefunded} < ${payment.refundedMinor}, ignored`,
        );
        return;
      }

      const newStatus = amountRefunded >= payment.amountMinor ? 'refunded' : 'partially_refunded';

      await tx.payment.update({
        where: { providerPaymentId: paymentIntentId },
        data: {
          status: newStatus,
          refundedMinor: amountRefunded,
          updatedAt: now,
        },
      });

      await tx.outboxEvent.create({
        data: {
          aggregateType: 'payment',
          aggregateId: payment.id,
          type: 'payment.refunded',
          payload: {
            paymentId: payment.id,
            bookingId: payment.bookingId,
            providerPaymentId: paymentIntentId,
            amountRefunded,
            refundedAt: now,
          },
        },
      });
    });
  }
}
