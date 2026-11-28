import { DomainError } from '../../errors/domain.error';
import { ErrorCode } from '../../errors/error-codes.enum';

export class IdempotencyKeyMissingError extends DomainError {
  constructor(message = 'Idempotency-Key header is required') {
    super(message, ErrorCode.IDEMPOTENCY_KEY_MISSING, 400);
    Object.setPrototypeOf(this, IdempotencyKeyMissingError.prototype);
  }
}

export class IdempotencyKeyReusedError extends DomainError {
  constructor(message = 'Idempotency key reused with different request payload') {
    super(message, ErrorCode.IDEMPOTENCY_KEY_REUSED, 422);
    Object.setPrototypeOf(this, IdempotencyKeyReusedError.prototype);
  }
}

export class RequestInProgressError extends DomainError {
  constructor(message = 'A request with this idempotency key is currently in progress') {
    super(message, ErrorCode.REQUEST_IN_PROGRESS, 409);
    Object.setPrototypeOf(this, RequestInProgressError.prototype);
  }
}
