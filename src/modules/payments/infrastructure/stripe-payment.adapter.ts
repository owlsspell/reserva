import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import {
  PaymentPort,
  CreatePaymentIntentParams,
  PaymentIntentResult,
  RefundPaymentParams,
  RefundResult,
} from '../domain/payment.port';

// Strategy: Stripe adapter mapping Stripe SDK calls to our PaymentPort
@Injectable()
export class StripePaymentAdapter implements PaymentPort {
  private readonly stripe: Stripe;

  constructor(private readonly configService: ConfigService) {
    const secretKey = this.configService.get<string>('STRIPE_SECRET_KEY') ?? 'sk_test_mock';
    this.stripe = new Stripe(secretKey, {
      apiVersion: '2026-11-18.endive',
    });
  }

  async createPaymentIntent(params: CreatePaymentIntentParams): Promise<PaymentIntentResult> {
    const paymentIntent = await this.stripe.paymentIntents.create(
      {
        amount: params.amountMinor,
        currency: params.currency.toLowerCase(),
        metadata: {
          bookingId: params.bookingId,
        },
        automatic_payment_methods: {
          enabled: true,
        },
      },
      {
        idempotencyKey: params.idempotencyKey,
      },
    );

    return {
      providerPaymentId: paymentIntent.id,
      clientSecret: paymentIntent.client_secret ?? '',
      status: paymentIntent.status,
      provider: 'stripe',
    };
  }

  async refundPayment(params: RefundPaymentParams): Promise<RefundResult> {
    const refundParams: Stripe.RefundCreateParams = {
      payment_intent: params.providerPaymentId,
    };
    if (params.amountMinor !== undefined) {
      refundParams.amount = params.amountMinor;
    }

    const refund = await this.stripe.refunds.create(refundParams, {
      idempotencyKey: params.idempotencyKey,
    });

    return {
      refundId: refund.id,
      status: refund.status ?? 'succeeded',
    };
  }
}
