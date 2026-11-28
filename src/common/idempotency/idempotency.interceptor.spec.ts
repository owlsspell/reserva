import { Test, TestingModule } from '@nestjs/testing';
import { ExecutionContext, CallHandler, HttpStatus } from '@nestjs/common';
import { of, Observable } from 'rxjs';
import * as crypto from 'crypto';
import { IdempotencyInterceptor } from './idempotency.interceptor';
import { IDEMPOTENCY_REPOSITORY, IdempotencyRepository } from './ports/idempotency.repository';
import { CLOCK, Clock } from '../time/clock';
import { IdempotencyKeyMissingError, IdempotencyKeyReusedError } from './domain/idempotency-errors';

describe('IdempotencyInterceptor', () => {
  let interceptor: IdempotencyInterceptor;
  let idempotencyRepository: jest.Mocked<IdempotencyRepository>;

  const now = new Date('2026-11-27T10:00:00Z');

  beforeEach(async () => {
    const mockRepo: Partial<IdempotencyRepository> = {
      tryLock: jest.fn(),
      findByKey: jest.fn(),
      complete: jest.fn(),
      takeOver: jest.fn(),
    };

    const mockClock: Partial<Clock> = {
      now: jest.fn().mockReturnValue(now),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IdempotencyInterceptor,
        {
          provide: IDEMPOTENCY_REPOSITORY,
          useValue: mockRepo,
        },
        {
          provide: CLOCK,
          useValue: mockClock,
        },
      ],
    }).compile();

    interceptor = module.get<IdempotencyInterceptor>(IdempotencyInterceptor);
    idempotencyRepository = module.get(IDEMPOTENCY_REPOSITORY);
  });

  const createMockContext = (
    headers: Record<string, string>,
    user: Record<string, string>,
    body: Record<string, unknown> = {},
  ) => {
    const request = {
      method: 'POST',
      url: '/bookings',
      route: { path: '/bookings' },
      headers,
      user,
      body,
    };
    const response = {
      statusCode: HttpStatus.CREATED,
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
    };
    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ExecutionContext;
    return { context, response };
  };

  const createMockCallHandler = (resultData: unknown = { id: 'booking-1' }) => {
    return {
      handle: jest.fn().mockReturnValue(of(resultData)),
    } as unknown as CallHandler;
  };

  it('should throw IdempotencyKeyMissingError if header is missing', () => {
    const { context } = createMockContext({}, { sub: 'user-1' });
    const callHandler = createMockCallHandler();

    expect(() => interceptor.intercept(context, callHandler)).toThrow(IdempotencyKeyMissingError);
  });

  it('should proceed and complete when tryLock succeeds', async () => {
    idempotencyRepository.tryLock.mockResolvedValueOnce(true);
    idempotencyRepository.complete.mockResolvedValueOnce(undefined);

    const { context } = createMockContext(
      { 'idempotency-key': 'key-uuid-1' },
      { sub: 'user-1' },
      { resourceId: 'res-1' },
    );
    const callHandler = createMockCallHandler({ id: 'booking-1' });

    const result = await firstValueFromObservable(interceptor.intercept(context, callHandler));

    expect(result).toEqual({ id: 'booking-1' });
    expect(idempotencyRepository.tryLock).toHaveBeenCalled();
    expect(idempotencyRepository.complete).toHaveBeenCalledWith(
      'user-1',
      'key-uuid-1',
      HttpStatus.CREATED,
      { id: 'booking-1' },
    );
  });

  it('should replay stored response when key exists and is completed with same hash', async () => {
    idempotencyRepository.tryLock.mockResolvedValueOnce(false);
    idempotencyRepository.findByKey.mockResolvedValueOnce({
      userId: 'user-1',
      key: 'key-uuid-1',
      endpoint: '/bookings',
      requestHash: generateHash('POST', '/bookings', { resourceId: 'res-1' }),
      responseStatus: HttpStatus.CREATED,
      responseBody: { id: 'booking-1' },
      lockedAt: now,
      completedAt: now,
      expiresAt: new Date(now.getTime() + 86400000),
    });

    const { context, response } = createMockContext(
      { 'idempotency-key': 'key-uuid-1' },
      { sub: 'user-1' },
      { resourceId: 'res-1' },
    );
    const callHandler = createMockCallHandler();

    const result = await firstValueFromObservable(interceptor.intercept(context, callHandler));

    expect(result).toEqual({ id: 'booking-1' });
    expect(response.setHeader).toHaveBeenCalledWith('Idempotent-Replay', 'true');
    expect(response.status).toHaveBeenCalledWith(HttpStatus.CREATED);
    expect(callHandler.handle).not.toHaveBeenCalled();
  });

  it('should throw IdempotencyKeyReusedError when request hash differs', async () => {
    idempotencyRepository.tryLock.mockResolvedValueOnce(false);
    idempotencyRepository.findByKey.mockResolvedValueOnce({
      userId: 'user-1',
      key: 'key-uuid-1',
      endpoint: '/bookings',
      requestHash: 'different-hash',
      responseStatus: HttpStatus.CREATED,
      responseBody: { id: 'booking-1' },
      lockedAt: now,
      completedAt: now,
      expiresAt: new Date(now.getTime() + 86400000),
    });

    const { context } = createMockContext(
      { 'idempotency-key': 'key-uuid-1' },
      { sub: 'user-1' },
      { resourceId: 'res-1' },
    );
    const callHandler = createMockCallHandler();

    await expect(
      firstValueFromObservable(interceptor.intercept(context, callHandler)),
    ).rejects.toThrow(IdempotencyKeyReusedError);
  });

  it('should take over stale lock (>30s) and proceed when takeOver succeeds', async () => {
    idempotencyRepository.tryLock.mockResolvedValueOnce(false);
    const staleTime = new Date(now.getTime() - 35000); // 35s ago
    idempotencyRepository.findByKey.mockResolvedValueOnce({
      userId: 'user-1',
      key: 'key-uuid-1',
      endpoint: '/bookings',
      requestHash: generateHash('POST', '/bookings', { resourceId: 'res-1' }),
      responseStatus: null,
      responseBody: null,
      lockedAt: staleTime,
      completedAt: null,
      expiresAt: new Date(now.getTime() + 86400000),
    });
    idempotencyRepository.takeOver.mockResolvedValueOnce(true);
    idempotencyRepository.complete.mockResolvedValueOnce(undefined);

    const { context } = createMockContext(
      { 'idempotency-key': 'key-uuid-1' },
      { sub: 'user-1' },
      { resourceId: 'res-1' },
    );
    const callHandler = createMockCallHandler({ id: 'booking-1' });

    const result = await firstValueFromObservable(interceptor.intercept(context, callHandler));

    expect(result).toEqual({ id: 'booking-1' });
    expect(idempotencyRepository.takeOver).toHaveBeenCalled();
    expect(idempotencyRepository.complete).toHaveBeenCalled();
  });
});

function firstValueFromObservable<T>(obs: Observable<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    obs.subscribe({
      next: (val: T) => resolve(val),
      error: (err: unknown) => reject(err),
    });
  });
}

function generateHash(method: string, path: string, body: Record<string, unknown>): string {
  const canonicalBody = JSON.stringify(body, Object.keys(body).sort());
  return crypto.createHash('sha256').update(`${method}:${path}:${canonicalBody}`).digest('hex');
}
