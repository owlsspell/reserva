import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { IdempotencyRepository, StoredIdempotencyRecord } from '../ports/idempotency.repository';
import { Prisma } from '@prisma/client';

@Injectable()
export class PrismaIdempotencyRepository implements IdempotencyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async tryLock(record: {
    userId: string;
    key: string;
    endpoint: string;
    requestHash: string;
    expiresAt: Date;
    lockedAt: Date;
  }): Promise<boolean> {
    try {
      await this.prisma.idempotencyKey.create({
        data: {
          userId: record.userId,
          key: record.key,
          endpoint: record.endpoint,
          requestHash: record.requestHash,
          expiresAt: record.expiresAt,
          lockedAt: record.lockedAt,
        },
      });
      return true;
    } catch (e: unknown) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        return false;
      }
      throw e;
    }
  }

  async findByKey(userId: string, key: string): Promise<StoredIdempotencyRecord | null> {
    const record = await this.prisma.idempotencyKey.findUnique({
      where: {
        userId_key: { userId, key },
      },
    });

    if (!record) return null;

    return {
      userId: record.userId,
      key: record.key,
      endpoint: record.endpoint,
      requestHash: record.requestHash,
      responseStatus: record.responseStatus,
      responseBody: record.responseBody,
      lockedAt: record.lockedAt,
      completedAt: record.completedAt,
      expiresAt: record.expiresAt,
    };
  }

  async complete(
    userId: string,
    key: string,
    responseStatus: number,
    responseBody: unknown,
  ): Promise<void> {
    await this.prisma.idempotencyKey.update({
      where: {
        userId_key: { userId, key },
      },
      data: {
        responseStatus,
        responseBody:
          responseBody === undefined ? Prisma.JsonNull : (responseBody as Prisma.InputJsonValue),
        completedAt: new Date(),
      },
    });
  }

  async takeOver(
    userId: string,
    key: string,
    requestHash: string,
    lockedAt: Date,
    expiresAt: Date,
  ): Promise<boolean> {
    const result = await this.prisma.idempotencyKey.updateMany({
      where: {
        userId,
        key,
        completedAt: null,
      },
      data: {
        requestHash,
        lockedAt,
        expiresAt,
        responseStatus: null,
        responseBody: Prisma.JsonNull,
      },
    });

    return result.count > 0;
  }
}
