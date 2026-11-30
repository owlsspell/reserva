import { Injectable, Inject, Logger, NotFoundException } from '@nestjs/common';
import { BOOKING_REPOSITORY, BookingRepository } from './booking.repository';
import { PAYMENT_PORT, PaymentPort } from '../../payments/domain/payment.port';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { Booking } from '../domain/booking';
import { RefundPolicy, TieredRefundPolicy } from '../domain/refund-policy';
import { CLOCK, Clock } from '../../../common/time/clock';
import { HoldExpiredError, InvalidStateTransitionError } from '../domain/booking-errors';

@Injectable()
export class CancelBookingUseCase {
  private readonly logger = new Logger(CancelBookingUseCase.name);
  private readonly refundPolicy: RefundPolicy = new TieredRefundPolicy();

  constructor(
    @Inject(BOOKING_REPOSITORY) private readonly bookingRepository: BookingRepository,
    @Inject(PAYMENT_PORT) private readonly paymentPort: PaymentPort,
    private readonly prisma: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(bookingId: string, userId: string, isAdmin: boolean): Promise<Booking> {
    const now = this.clock.now();

    const existing = await this.bookingRepository.findById(bookingId);
    if (!existing) {
      throw new NotFoundException('Booking not found');
    }

    if (!isAdmin && existing.userId !== userId) {
      throw new NotFoundException('Booking not found');
    }

    if (existing.status === 'expired' || existing.status === 'cancelled') {
      throw new InvalidStateTransitionError(existing.status, 'cancelled');
    }

    if (existing.status === 'held' && existing.holdExpiresAt.getTime() <= now.getTime()) {
      throw new HoldExpiredError('Booking hold has expired');
    }

    if (existing.status === 'confirmed') {
      await this.refundIfNeeded(existing, now, isAdmin);
    }

    const outboxEvent = {
      aggregateType: 'booking',
      aggregateId: existing.id,
      type: 'booking.cancelled',
      payload: {
        bookingId: existing.id,
        userId: existing.userId,
        resourceId: existing.resourceId,
        cancelledAt: now,
      },
    };

    const cancelledBooking = await this.bookingRepository.cancel(
      bookingId,
      userId,
      isAdmin,
      outboxEvent,
    );

    if (!cancelledBooking) {
      throw new NotFoundException('Booking not found or cannot be cancelled');
    }

    return cancelledBooking;
  }

  private async refundIfNeeded(booking: Booking, now: Date, isAdmin: boolean): Promise<void> {
    const refund = this.refundPolicy.refundableAmount(booking, now, isAdmin);
    if (refund.amountMinor <= 0) return;

    const payment = await this.prisma.payment.findFirst({
      where: { bookingId: booking.id, status: 'succeeded' },
    });

    if (!payment) {
      // Either already refunded earlier (retry) or data problem: do not fail the cancellation.
      this.logger.warn(
        `Confirmed booking ${booking.id} has no succeeded payment, refund of ${refund.amountMinor} skipped: check manually if needed`,
      );
      return;
    }

    // Never refund more than what is still left on the payment.
    const alreadyRefunded = payment.refundedMinor;
    const amountMinor = Math.min(refund.amountMinor, payment.amountMinor - alreadyRefunded);
    if (amountMinor <= 0) return;

    await this.paymentPort.refundPayment({
      providerPaymentId: payment.providerPaymentId,
      amountMinor,
      idempotencyKey: `booking:${booking.id}:refund`,
    });

    const totalRefunded = alreadyRefunded + amountMinor;

    // Money is already returned in Stripe at this point. If our DB update fails,
    // do not block the cancellation: the `charge.refunded` webhook will fix the status.
    try {
      await this.prisma.payment.updateMany({
        where: { id: payment.id, status: 'succeeded' },
        data: {
          status: totalRefunded >= payment.amountMinor ? 'refunded' : 'partially_refunded',
          refundedMinor: totalRefunded,
          updatedAt: now,
        },
      });
    } catch (err: unknown) {
      this.logger.error(
        `Refund for payment ${payment.id} succeeded in Stripe but DB update failed; webhook should reconcile`,
        err instanceof Error ? err.stack : undefined,
      );
    }
  }
}
