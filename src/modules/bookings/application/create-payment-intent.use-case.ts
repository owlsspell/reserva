import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { BOOKING_REPOSITORY, BookingRepository } from './booking.repository';
import { PAYMENT_PORT, PaymentPort } from '../../payments/domain/payment.port';
import {
  PAYMENT_REPOSITORY,
  PaymentRepository,
} from '../../payments/application/payment.repository';
import { CLOCK, Clock } from '../../../common/time/clock';
import { HoldExpiredError, InvalidStateTransitionError } from '../domain/booking-errors';

@Injectable()
export class CreatePaymentIntentUseCase {
  constructor(
    @Inject(BOOKING_REPOSITORY) private readonly bookingRepository: BookingRepository,
    @Inject(PAYMENT_PORT) private readonly paymentPort: PaymentPort,
    @Inject(PAYMENT_REPOSITORY) private readonly paymentRepository: PaymentRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(bookingId: string, userId: string, isAdmin: boolean) {
    const booking = await this.bookingRepository.findById(bookingId);
    if (!booking) {
      throw new NotFoundException('Booking not found');
    }

    if (!isAdmin && booking.userId !== userId) {
      throw new NotFoundException('Booking not found');
    }

    if (
      booking.status === 'expired' ||
      (booking.status === 'held' &&
        booking.holdExpiresAt &&
        booking.holdExpiresAt.getTime() <= this.clock.now().getTime())
    ) {
      throw new HoldExpiredError('Booking hold has expired');
    }

    if (booking.status !== 'held' && booking.status !== 'confirmed') {
      throw new InvalidStateTransitionError(booking.status, 'payment_intent');
    }

    const idempotencyKey = `booking:${booking.id}:pi`;
    const paymentResult = await this.paymentPort.createPaymentIntent({
      bookingId: booking.id,
      amountMinor: booking.amount.amountMinor,
      currency: booking.amount.currency,
      idempotencyKey,
    });

    await this.paymentRepository.upsertPayment({
      bookingId: booking.id,
      provider: paymentResult.provider,
      providerPaymentId: paymentResult.providerPaymentId,
      status: paymentResult.status,
      amountMinor: booking.amount.amountMinor,
      currency: booking.amount.currency,
    });

    return {
      clientSecret: paymentResult.clientSecret,
      amountMinor: booking.amount.amountMinor,
      currency: booking.amount.currency,
      status: paymentResult.status,
      providerPaymentId: paymentResult.providerPaymentId,
    };
  }
}
