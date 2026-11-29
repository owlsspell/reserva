export interface PaymentRepository {
  upsertPayment(params: {
    bookingId: string;
    provider: string;
    providerPaymentId: string;
    status: string;
    amountMinor: number;
    currency: string;
  }): Promise<void>;
}

export const PAYMENT_REPOSITORY = Symbol('PAYMENT_REPOSITORY');
