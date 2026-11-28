export const IDEMPOTENCY_REPOSITORY = Symbol('IDEMPOTENCY_REPOSITORY');

export interface StoredIdempotencyRecord {
  userId: string;
  key: string;
  endpoint: string;
  requestHash: string;
  responseStatus: number | null;
  responseBody: unknown;
  lockedAt: Date;
  completedAt: Date | null;
  expiresAt: Date;
}

export interface IdempotencyRepository {
  tryLock(record: {
    userId: string;
    key: string;
    endpoint: string;
    requestHash: string;
    expiresAt: Date;
    lockedAt: Date;
  }): Promise<boolean>;

  findByKey(userId: string, key: string): Promise<StoredIdempotencyRecord | null>;

  complete(
    userId: string,
    key: string,
    responseStatus: number,
    responseBody: unknown,
  ): Promise<void>;

  takeOver(
    userId: string,
    key: string,
    requestHash: string,
    lockedAt: Date,
    expiresAt: Date,
  ): Promise<boolean>;
}
