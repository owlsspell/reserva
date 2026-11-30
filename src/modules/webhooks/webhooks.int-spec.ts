import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { ProcessStripeWebhookUseCase } from './application/process-stripe-webhook.use-case';
import { PrismaWebhookEventRepository } from './infrastructure/prisma-webhook-event.repository';
import { FakePaymentAdapter } from '../payments/infrastructure/fake-payment.adapter';
import { SystemClock } from '../../common/time/system-clock';
import { BadRequestException } from '@nestjs/common';

const RAW_DB_URL = process.env.DATABASE_URL_TEST;
if (!RAW_DB_URL && process.env.CI) {
  throw new Error('DATABASE_URL_TEST is required for integration tests in CI');
}
const describeDb = RAW_DB_URL ? describe : describe.skip;

function assertTestDb(raw: string): string {
  const dbName = new URL(raw).pathname.replace('/', '');
  if (!/test/i.test(dbName)) {
    throw new Error(`Refusing to run against DB "${dbName}": name must contain "test"`);
  }
  return raw;
}

describeDb('Stripe Webhooks Integration (M5.3)', () => {
  jest.setTimeout(30_000);

  let prisma: PrismaService;
  let useCase: ProcessStripeWebhookUseCase;
  let fakePaymentAdapter: FakePaymentAdapter;

  const webhookSecret = 'whsec_test_secret_123';
  const stripe = new Stripe('sk_test_mock', { apiVersion: '2026-11-18.endive' });

  const userId = randomUUID();
  const resourceId = randomUUID();

  async function createBooking(status: 'held' | 'expired' | 'confirmed'): Promise<string> {
    const id = randomUUID();
    await prisma.booking.create({
      data: {
        id,
        userId,
        resourceId,
        startsAt: new Date(Date.now() + 86400_000),
        endsAt: new Date(Date.now() + 86400_000 + 3600_000),
        status,
        holdExpiresAt: new Date(Date.now() + (status === 'held' ? 600_000 : -1000)),
        amountMinor: 500,
        currency: 'UAH',
      },
    });
    return id;
  }

  async function createPayment(
    bookingId: string,
    providerPaymentId: string,
    status: 'pending' | 'succeeded' = 'pending',
  ): Promise<void> {
    await prisma.payment.create({
      data: {
        id: randomUUID(),
        bookingId,
        provider: 'stripe',
        providerPaymentId,
        status,
        amountMinor: 500,
        currency: 'UAH',
      },
    });
  }

  function signedEvent(
    eventId: string,
    type: 'payment_intent.succeeded' | 'payment_intent.payment_failed',
    piId: string,
    bookingId: string,
  ): { payload: string; signature: string } {
    const payload = JSON.stringify({
      id: eventId,
      type,
      data: {
        object: {
          id: piId,
          object: 'payment_intent',
          amount: 500,
          currency: 'uah',
          status: type === 'payment_intent.succeeded' ? 'succeeded' : 'requires_payment_method',
          metadata: { bookingId },
        },
      },
    });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: webhookSecret });
    return { payload, signature };
  }

  beforeAll(async () => {
    const configService = new ConfigService({
      DATABASE_URL: assertTestDb(RAW_DB_URL as string),
      STRIPE_SECRET_KEY: 'sk_test_mock',
      STRIPE_WEBHOOK_SECRET: webhookSecret,
    });
    prisma = new PrismaService(configService);
    await prisma.$connect();

    fakePaymentAdapter = new FakePaymentAdapter();
    const webhookRepo = new PrismaWebhookEventRepository(prisma);
    const clock = new SystemClock();

    useCase = new ProcessStripeWebhookUseCase(
      webhookRepo,
      fakePaymentAdapter,
      clock,
      prisma,
      configService,
    );

    await prisma.user.create({
      data: {
        id: userId,
        name: 'Webhook User',
        email: `${userId}@test.com`,
        passwordHash: 'dummy',
        role: 'customer',
      },
    });
    await prisma.resource.create({
      data: {
        id: resourceId,
        name: 'WH Court',
        description: 'Test',
        type: 'court',
        capacity: 4,
        city: 'Kyiv',
        timezone: 'Europe/Kyiv',
        pricePerHour: 500,
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.booking.deleteMany({ where: { resourceId } });
    await prisma.resource.deleteMany({ where: { id: resourceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.onModuleDestroy();
  });

  beforeEach(async () => {
    await prisma.webhookEvent.deleteMany({});
    await prisma.booking.deleteMany({ where: { resourceId } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects webhook with invalid signature', async () => {
    const payload = JSON.stringify({ id: 'evt_1', type: 'payment_intent.succeeded' });
    await expect(useCase.execute(payload, 't=123,v1=bad')).rejects.toThrow(BadRequestException);
  });

  it('processes payment_intent.succeeded and confirms booking', async () => {
    const bookingId = await createBooking('held');
    const piId = 'pi_success_1';
    await createPayment(bookingId, piId);
    const refundSpy = jest.spyOn(fakePaymentAdapter, 'refundPayment');

    const { payload, signature } = signedEvent(
      'evt_s1',
      'payment_intent.succeeded',
      piId,
      bookingId,
    );
    await useCase.execute(payload, signature);

    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(booking.status).toBe('confirmed');
    const payment = await prisma.payment.findUniqueOrThrow({ where: { providerPaymentId: piId } });
    expect(payment.status).toBe('succeeded');
    expect(refundSpy).not.toHaveBeenCalled();
    const event = await prisma.webhookEvent.findFirstOrThrow({
      where: { providerEventId: 'evt_s1' },
    });
    expect(event.processedAt).not.toBeNull();
  });

  it('deduplicates webhooks and issues auto-refund once on expired booking', async () => {
    const bookingId = await createBooking('expired');
    const piId = 'pi_expired_1';
    await createPayment(bookingId, piId);
    const refundSpy = jest.spyOn(fakePaymentAdapter, 'refundPayment');

    const { payload, signature } = signedEvent(
      'evt_e1',
      'payment_intent.succeeded',
      piId,
      bookingId,
    );
    await useCase.execute(payload, signature);
    await useCase.execute(payload, signature); // duplicate delivery

    expect(await prisma.webhookEvent.count({ where: { providerEventId: 'evt_e1' } })).toBe(1);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { providerPaymentId: piId } });
    expect(payment.status).toBe('refunded');
    expect(refundSpy).toHaveBeenCalledTimes(1);
    expect(
      await prisma.outboxEvent.count({
        where: { type: 'payment.auto_refunded', aggregateId: payment.id },
      }),
    ).toBe(1);
  });

  it('re-processes an event after a failed attempt (no event loss) and keeps payment pending until refund succeeds', async () => {
    const bookingId = await createBooking('expired');
    const piId = 'pi_retry_1';
    await createPayment(bookingId, piId);
    const refundSpy = jest
      .spyOn(fakePaymentAdapter, 'refundPayment')
      .mockRejectedValueOnce(new Error('stripe down'));

    const { payload, signature } = signedEvent(
      'evt_r1',
      'payment_intent.succeeded',
      piId,
      bookingId,
    );

    // 1-ша доставка: рефанд падає -> помилка іде вгору (Stripe зробить ретрай)
    await expect(useCase.execute(payload, signature)).rejects.toThrow('stripe down');

    let payment = await prisma.payment.findUniqueOrThrow({ where: { providerPaymentId: piId } });
    expect(payment.status).toBe('pending'); // НЕ refunded, бо гроші ще не повернуто
    let event = await prisma.webhookEvent.findFirstOrThrow({
      where: { providerEventId: 'evt_r1' },
    });
    expect(event.processedAt).toBeNull();

    // 2-га доставка (ретрай): обробляється повторно й успішно
    await useCase.execute(payload, signature);

    payment = await prisma.payment.findUniqueOrThrow({ where: { providerPaymentId: piId } });
    expect(payment.status).toBe('refunded');
    event = await prisma.webhookEvent.findFirstOrThrow({ where: { providerEventId: 'evt_r1' } });
    expect(event.processedAt).not.toBeNull();
    expect(refundSpy).toHaveBeenCalledTimes(2);
  });

  it('does not refund when the booking is already confirmed by this same payment (new event id)', async () => {
    const bookingId = await createBooking('confirmed');
    const piId = 'pi_already_1';
    await createPayment(bookingId, piId, 'succeeded');
    const refundSpy = jest.spyOn(fakePaymentAdapter, 'refundPayment');

    const { payload, signature } = signedEvent(
      'evt_a1',
      'payment_intent.succeeded',
      piId,
      bookingId,
    );
    await useCase.execute(payload, signature);

    expect(refundSpy).not.toHaveBeenCalled();
    const payment = await prisma.payment.findUniqueOrThrow({ where: { providerPaymentId: piId } });
    expect(payment.status).toBe('succeeded');
  });

  it('refunds a second payment made for an already confirmed booking', async () => {
    const bookingId = await createBooking('confirmed');
    const piId = 'pi_second_1';
    await createPayment(bookingId, piId, 'pending');
    const refundSpy = jest.spyOn(fakePaymentAdapter, 'refundPayment');

    const { payload, signature } = signedEvent(
      'evt_d1',
      'payment_intent.succeeded',
      piId,
      bookingId,
    );
    await useCase.execute(payload, signature);

    expect(refundSpy).toHaveBeenCalledTimes(1);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { providerPaymentId: piId } });
    expect(payment.status).toBe('refunded');
  });

  it('marks payment as failed on payment_intent.payment_failed', async () => {
    const bookingId = await createBooking('held');
    const piId = 'pi_failed_1';
    await createPayment(bookingId, piId);

    const { payload, signature } = signedEvent(
      'evt_f1',
      'payment_intent.payment_failed',
      piId,
      bookingId,
    );
    await useCase.execute(payload, signature);

    const payment = await prisma.payment.findUniqueOrThrow({ where: { providerPaymentId: piId } });
    expect(payment.status).toBe('failed');
  });

  it('does not overwrite a succeeded payment with a late payment_failed event', async () => {
    const bookingId = await createBooking('confirmed');
    const piId = 'pi_order_1';
    await createPayment(bookingId, piId, 'succeeded');

    const { payload, signature } = signedEvent(
      'evt_f2',
      'payment_intent.payment_failed',
      piId,
      bookingId,
    );
    await useCase.execute(payload, signature);

    const payment = await prisma.payment.findUniqueOrThrow({ where: { providerPaymentId: piId } });
    expect(payment.status).toBe('succeeded');
  });
});
