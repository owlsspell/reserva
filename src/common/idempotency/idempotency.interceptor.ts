import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Inject,
  HttpStatus,
} from '@nestjs/common';
import { Observable, from } from 'rxjs';
import { switchMap, tap, catchError } from 'rxjs/operators';
import * as crypto from 'crypto';
import { IDEMPOTENCY_REPOSITORY, IdempotencyRepository } from './ports/idempotency.repository';
import { CLOCK, Clock } from '../time/clock';
import {
  IdempotencyKeyMissingError,
  IdempotencyKeyReusedError,
  RequestInProgressError,
} from './domain/idempotency-errors';
import { UnauthenticatedError } from '../../modules/users/domain/auth-errors';

interface RequestWithUserAndIdempotency {
  headers: {
    'idempotency-key'?: string;
    'Idempotency-Key'?: string;
    [key: string]: unknown;
  };
  user?: {
    id?: string;
    userId?: string;
    sub?: string;
    [key: string]: unknown;
  };
  method: string;
  url: string;
  route?: { path?: string };
  body?: unknown;
}

interface ResponseWithHeadersAndStatus {
  statusCode?: number;
  setHeader: (name: string, value: string) => void;
  status: (code: number) => void;
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(IDEMPOTENCY_REPOSITORY)
    private readonly idempotencyRepository: IdempotencyRepository,
    @Inject(CLOCK)
    private readonly clock: Clock,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const httpContext = context.switchToHttp();
    const request = httpContext.getRequest<RequestWithUserAndIdempotency>();
    const response = httpContext.getResponse<ResponseWithHeadersAndStatus>();

    const idempotencyKeyHeader =
      request.headers['idempotency-key'] || request.headers['Idempotency-Key'];
    if (!idempotencyKeyHeader || typeof idempotencyKeyHeader !== 'string') {
      throw new IdempotencyKeyMissingError();
    }

    const userId = request.user?.id || request.user?.userId || request.user?.sub;
    if (!userId || typeof userId !== 'string') {
      throw new UnauthenticatedError('Authentication required for idempotency');
    }

    const method = request.method;
    const path = request.route?.path || request.url;
    const body = request.body || {};

    const bodyObj =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const canonicalBody = JSON.stringify(bodyObj, Object.keys(bodyObj).sort());
    const requestHash = crypto
      .createHash('sha256')
      .update(`${method}:${path}:${canonicalBody}`)
      .digest('hex');

    const now = this.clock.now();
    const expiresAt = new Date(now.getTime() + 24 * 3600 * 1000); // 24h TTL

    return from(
      this.idempotencyRepository.tryLock({
        userId,
        key: idempotencyKeyHeader,
        endpoint: path,
        requestHash,
        expiresAt,
        lockedAt: now,
      }),
    ).pipe(
      switchMap((acquired) => {
        if (acquired) {
          return this.handleNewRequest(next, response, userId, idempotencyKeyHeader);
        } else {
          return from(
            this.handleExistingKey(
              userId,
              idempotencyKeyHeader,
              requestHash,
              expiresAt,
              now,
              next,
              response,
            ),
          );
        }
      }),
    );
  }

  private handleNewRequest(
    next: CallHandler,
    response: ResponseWithHeadersAndStatus,
    userId: string,
    key: string,
  ): Observable<unknown> {
    return next.handle().pipe(
      tap((data) => {
        const status = response.statusCode || HttpStatus.OK;
        if (status < 500) {
          this.idempotencyRepository.complete(userId, key, status, data).catch(() => {
            // ignore background completion error or log
          });
        }
      }),
      catchError((err: unknown) => {
        throw err;
      }),
    );
  }

  private async handleExistingKey(
    userId: string,
    key: string,
    requestHash: string,
    expiresAt: Date,
    now: Date,
    next: CallHandler,
    response: ResponseWithHeadersAndStatus,
  ): Promise<unknown> {
    const record = await this.idempotencyRepository.findByKey(userId, key);
    if (!record) {
      const acquired = await this.idempotencyRepository.tryLock({
        userId,
        key,
        endpoint: '',
        requestHash,
        expiresAt,
        lockedAt: now,
      });
      if (acquired) {
        return this.handleNewRequest(next, response, userId, key).toPromise();
      }
      throw new RequestInProgressError();
    }

    if (record.requestHash !== requestHash) {
      throw new IdempotencyKeyReusedError();
    }

    if (record.completedAt !== null) {
      response.setHeader('Idempotent-Replay', 'true');
      response.status(record.responseStatus || HttpStatus.OK);
      return record.responseBody;
    }

    const isStale = now.getTime() - new Date(record.lockedAt).getTime() > 30000;
    if (isStale) {
      const takenOver = await this.idempotencyRepository.takeOver(
        userId,
        key,
        requestHash,
        now,
        expiresAt,
      );
      if (takenOver) {
        return this.handleNewRequest(next, response, userId, key).toPromise();
      }
    }

    throw new RequestInProgressError();
  }
}
