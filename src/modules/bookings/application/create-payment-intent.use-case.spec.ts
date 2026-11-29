import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { CreatePaymentIntentUseCase } from './create-payment-intent.use-case';
import { BOOKING_REPOSITORY, BookingRepository } from './booking.repository';
import { PAYMENT_PORT, PaymentPort } from '../../payments/domain/payment.port';
import {
  PAYMENT_REPOSITORY,
  PaymentRepository,
} from '../../payments/application/payment.repository';
import { CLOCK } from '../../../common/time/clock';
import { Booking } from '../domain/booking';
import { TimeRange } from '../domain/time-range';
import { Money } from '../domain/money';
import { HoldExpiredError } from '../domain/booking-errors';

describe('CreatePaymentIntentUseCase', () => {
  let useCase: CreatePaymentIntentUseCase;
  let bookingRepository: jest.Mocked<BookingRepository>;
  let paymentPort: jest.Mocked<PaymentPort>;
  let paymentRepository: jest.Mocked<PaymentRepository>;

  const fixedNow = new Date('2026-03-01T10:00:00Z');

  beforeEach(async () => {
    const mockBookingRepository = {
      findById: jest.fn(),
    };

    const mockPaymentPort = {
      createPaymentIntent: jest.fn(),
      refundPayment: jest.fn(),
    };

    const mockPaymentRepository = {
      upsertPayment: jest.fn().mockResolvedValue(undefined),
    };

    const mockClock = {
      now: jest.fn().mockReturnValue(fixedNow),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CreatePaymentIntentUseCase,
        { provide: BOOKING_REPOSITORY, useValue: mockBookingRepository },
        { provide: PAYMENT_PORT, useValue: mockPaymentPort },
        { provide: PAYMENT_REPOSITORY, useValue: mockPaymentRepository },
        { provide: CLOCK, useValue: mockClock },
      ],
    }).compile();

    useCase = module.get<CreatePaymentIntentUseCase>(CreatePaymentIntentUseCase);
    bookingRepository = module.get(BOOKING_REPOSITORY);
    paymentPort = module.get(PAYMENT_PORT);
    paymentRepository = module.get(PAYMENT_REPOSITORY);
  });

  it('should successfully create a payment intent for a valid held booking', async () => {
    const booking = Booking.reconstitute({
      id: 'booking-1',
      userId: 'user-1',
      resourceId: 'resource-1',
      range: TimeRange.of(new Date('2026-03-01T12:00:00Z'), new Date('2026-03-01T13:00:00Z')),
      status: 'held',
      holdExpiresAt: new Date('2026-03-01T10:10:00Z'),
      amount: Money.of(1000, 'UAH'),
      createdAt: fixedNow,
      updatedAt: fixedNow,
    });

    bookingRepository.findById.mockResolvedValue(booking);
    paymentPort.createPaymentIntent.mockResolvedValue({
      providerPaymentId: 'pi_test_123',
      clientSecret: 'pi_test_123_secret',
      status: 'requires_payment_method',
      provider: 'stripe',
    });

    const result = await useCase.execute('booking-1', 'user-1', false);

    expect(result).toEqual({
      clientSecret: 'pi_test_123_secret',
      amountMinor: 1000,
      currency: 'UAH',
      status: 'requires_payment_method',
      providerPaymentId: 'pi_test_123',
    });

    expect(paymentPort.createPaymentIntent).toHaveBeenCalledWith({
      bookingId: 'booking-1',
      amountMinor: 1000,
      currency: 'UAH',
      idempotencyKey: 'booking:booking-1:pi',
    });

    expect(paymentRepository.upsertPayment).toHaveBeenCalled();
  });

  it('should throw HoldExpiredError if hold has expired (past holdExpiresAt)', async () => {
    const booking = Booking.reconstitute({
      id: 'booking-1',
      userId: 'user-1',
      resourceId: 'resource-1',
      range: TimeRange.of(new Date('2026-03-01T12:00:00Z'), new Date('2026-03-01T13:00:00Z')),
      status: 'held',
      holdExpiresAt: new Date('2026-03-01T09:59:59Z'), // expired
      amount: Money.of(1000, 'UAH'),
      createdAt: fixedNow,
      updatedAt: fixedNow,
    });

    bookingRepository.findById.mockResolvedValue(booking);

    await expect(useCase.execute('booking-1', 'user-1', false)).rejects.toThrow(HoldExpiredError);
  });

  it('should throw NotFoundException if booking does not exist or user is unauthorized', async () => {
    bookingRepository.findById.mockResolvedValue(null);

    await expect(useCase.execute('booking-1', 'user-1', false)).rejects.toThrow(NotFoundException);
  });

  it('should throw NotFoundException if user does not own booking and is not admin', async () => {
    const booking = Booking.reconstitute({
      id: 'booking-1',
      userId: 'other-user',
      resourceId: 'resource-1',
      range: TimeRange.of(new Date('2026-03-01T12:00:00Z'), new Date('2026-03-01T13:00:00Z')),
      status: 'held',
      holdExpiresAt: new Date('2026-03-01T10:10:00Z'),
      amount: Money.of(1000, 'UAH'),
      createdAt: fixedNow,
      updatedAt: fixedNow,
    });

    bookingRepository.findById.mockResolvedValue(booking);

    await expect(useCase.execute('booking-1', 'user-1', false)).rejects.toThrow(NotFoundException);
  });
});
