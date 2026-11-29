import {
  PaymentPort,
  CreatePaymentIntentParams,
  PaymentIntentResult,
  RefundPaymentParams,
  RefundResult,
} from '../domain/payment.port';

// Strategy: Fake payment adapter for unit and integration testing without external network calls
export class FakePaymentAdapter implements PaymentPort {
  private paymentIntents = new Map<string, PaymentIntentResult>();
  private refunds = new Map<string, RefundResult>();

  async createPaymentIntent(_params: CreatePaymentIntentParams): Promise<PaymentIntentResult> {
    const providerPaymentId = `pi_fake_${Math.random().toString(36).substring(2, 11)}`;
    const result: PaymentIntentResult = {
      providerPaymentId,
      clientSecret: `${providerPaymentId}_secret_fake`,
      status: 'requires_payment_method',
      provider: 'stripe',
    };
    this.paymentIntents.set(providerPaymentId, result);
    return result;
  }

  async refundPayment(_params: RefundPaymentParams): Promise<RefundResult> {
    const refundId = `re_fake_${Math.random().toString(36).substring(2, 11)}`;
    const result: RefundResult = {
      refundId,
      status: 'succeeded',
    };
    this.refunds.set(refundId, result);
    return result;
  }

  // Helper for tests to inspect recorded calls/state
  public getPaymentIntent(providerPaymentId: string): PaymentIntentResult | undefined {
    return this.paymentIntents.get(providerPaymentId);
  }
}
