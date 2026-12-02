# Reserva 🏨

> Production-grade resource booking API built with Clean Architecture, NestJS, TypeScript, PostgreSQL (GIST exclusion constraints), Redis, BullMQ, and Stripe. Designed to prevent double-booking under extreme concurrency and handle reliable asynchronous side effects.

[![CI](https://github.com/owlsspell/reserva-backend/actions/workflows/ci.yml/badge.svg)](https://github.com/owlsspell/reserva-backend/actions/workflows/ci.yml)
[![License: UNLICENSED](https://img.shields.io/badge/license-UNLICENSED-blue.svg)](LICENSE)

---

## 🚀 Why This Project?

Most booking tutorials rely on naive application-level checks which fail under concurrent requests. **Reserva** is built around correctness-first engineering principles:

1. **Database as Arbiter**: Double-booking is mathematically impossible under concurrent load, enforced by PostgreSQL `btree_gist` and GIST exclusion constraints (`EXCLUDE USING gist`).
2. **Transactional Outbox Pattern**: Zero lost events for side effects (emails, notifications, cache invalidation) by writing outbox records inside the same database transaction and relaying via `FOR UPDATE SKIP LOCKED`.
3. **Idempotency Engine**: Mutating endpoints (`POST /bookings`, payment intents) honor `Idempotency-Key` headers with SHA-256 request hashing, preventing duplicate charges and handling concurrent in-flight requests (`409 REQUEST_IN_PROGRESS`).
4. **Hold Expiry & Lazy Expiry**: Time-limited resource holds backed by BullMQ delayed jobs, a robust background sweeper (`SKIP LOCKED`), and lazy expiry checks on read (`410 HOLD_EXPIRED`).
5. **Stripe Payments & Webhook Deduplication**: Secure webhook signature verification, inbox event deduplication, and automated tiered refunds (`TieredRefundPolicy`).
6. **Availability Caching & Invalidation**: Redis-cached availability queries (10s TTL) with outbox-driven cache invalidation and HTTP `ETag` / `304 Not Modified` conditional request support.

---

## 🏛️ Architecture & Layers

Following **Clean Architecture** principles, dependencies point strictly inward (`presentation` -> `application` -> `domain`).

- **Domain layer (`domain/`)**: Pure TypeScript. Zero framework imports (no NestJS, Prisma, Stripe, or Redis). Contains entities, state machines, and business policies. Unit-tested without mocks.
- **Application layer (`application/`)**: Use cases orchestrating domain objects and persistence ports.
- **Infrastructure layer (`infrastructure/`)**: PostgreSQL (Prisma ORM), Redis, BullMQ, Stripe client. Implements ports defined in application/domain.
- **Presentation layer (`presentation/`)**: NestJS controllers, DTO validation (class-validator with whitelist/forbidNonWhitelisted), and global RFC 9457 `application/problem+json` exception filter.

---

## 🧪 Testing Suite

Reserva features a comprehensive multi-layered test suite:

| Test Type                   | Command                 | Description                                                                                        |
| --------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------- |
| **Unit Tests**              | `pnpm test`             | Pure domain logic (pricing, time ranges, state machines, policies) with zero mocks.                |
| **Integration Tests**       | `pnpm test:integration` | Testcontainers-backed DB integration tests (expiry, pagination, webhooks).                         |
| **Concurrency Stress Test** | `pnpm test:concurrency` | Simulates 50 parallel booking requests on a single slot -> exactly 1 winner, 0 5xx errors.         |

---

## 🛠️ Quick Start

### Prerequisites

- Node.js 22+, pnpm 12+, Docker & Docker Compose

### Installation & Run

1. **Clone and install dependencies**:

   ```bash
   git clone https://github.com/your-username/reserva-backend.git
   cd reserva-backend
   pnpm install
   ```

2. **Configure environment variables & start infrastructure**:

   ```bash
   cp .env.example .env
   docker compose up -d
   ```

3. **Run database migrations, seed, and start server**:

   ```bash
   pnpm prisma migrate dev
   pnpm db:seed
   pnpm start:dev        # API on http://localhost:3000/docs
   ```

4. **Start background worker**:
   ```bash
   pnpm worker
   ```

---
