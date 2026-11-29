import { FakePaymentAdapter } from './fake-payment.adapter';

describe('FakePaymentAdapter', () => {
  let adapter: FakePaymentAdapter;

  beforeEach(() => {
    adapter = new FakePaymentAdapter();
  });

  it('should create payment intent successfully', async () => {
    const result = await adapter.createPaymentIntent({
      bookingId: 'booking-123',
      amountMinor: 1000,
      currency: 'UAH',
      idempotencyKey: 'idem-1',
    });

    expect(result.providerPaymentId).toBeDefined();
    expect(result.clientSecret).toContain('_secret_fake');
    expect(result.status).toBe('requires_payment_method');

    const stored = adapter.getPaymentIntent(result.providerPaymentId);
    expect(stored).toEqual(result);
  });

  it('should refund payment successfully', async () => {
    const result = await adapter.refundPayment({
      providerPaymentId: 'pi_fake_123',
      amountMinor: 500,
      idempotencyKey: 'idem-2',
    });

    expect(result.refundId).toBeDefined();
    expect(result.status).toBe('succeeded');
  });
});
