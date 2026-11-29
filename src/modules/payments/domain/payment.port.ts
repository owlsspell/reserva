export interface CreatePaymentIntentParams {
  bookingId: string;
  amountMinor: number;
  currency: string;
  idempotencyKey: string;
}

export interface PaymentIntentResult {
  providerPaymentId: string;
  clientSecret: string;
  status: string;
  provider: string;
}

export interface RefundPaymentParams {
  providerPaymentId: string;
  amountMinor?: number;
  idempotencyKey: string;
}

export interface RefundResult {
  refundId: string;
  status: string;
}

export const PAYMENT_PORT = Symbol('PAYMENT_PORT');

export interface PaymentPort {
  createPaymentIntent(params: CreatePaymentIntentParams): Promise<PaymentIntentResult>;
  refundPayment(params: RefundPaymentParams): Promise<RefundResult>;
}
