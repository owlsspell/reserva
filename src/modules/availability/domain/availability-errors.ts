import { DomainError } from '../../../common/errors/domain.error';
import { ErrorCode } from '../../../common/errors/error-codes.enum';

export class AvailabilityRangeTooLargeError extends DomainError {
  constructor(maxDays: number) {
    super(`Availability range cannot exceed ${maxDays} days`, ErrorCode.VALIDATION_FAILED, 400);
    this.name = 'AvailabilityRangeTooLargeError';
    Object.setPrototypeOf(this, AvailabilityRangeTooLargeError.prototype);
  }
}
