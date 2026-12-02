import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import { AppModule } from './app.module';
import { ProblemDetailsFilter } from './common/errors/problem-details.filter';

jest.mock('@nestjs/swagger', () => ({
  ApiTags: () => () => undefined,
  ApiOperation: () => () => undefined,
  ApiResponse: () => () => undefined,
  ApiBearerAuth: () => () => undefined,
  ApiProperty: () => () => undefined,
  ApiPropertyOptional: () => () => undefined,
  ApiHeader: () => () => undefined,
  DocumentBuilder: jest.fn().mockImplementation(() => ({
    setTitle: jest.fn().mockReturnThis(),
    setDescription: jest.fn().mockReturnThis(),
    setVersion: jest.fn().mockReturnThis(),
    addBearerAuth: jest.fn().mockReturnThis(),
    build: jest.fn().mockReturnValue({}),
  })),
  SwaggerModule: {
    createDocument: jest.fn().mockReturnValue({}),
    setup: jest.fn(),
  },
}));

describe('CORS Configuration (E2E/Integration)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useLogger(false);

    const configService = app.get(ConfigService);
    const corsOrigins = configService.get<string>(
      'CORS_ORIGINS',
      'http://localhost:5173,http://localhost:4200',
    );
    const originsSet = new Set(
      corsOrigins
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    );
    originsSet.add('http://localhost:5173');
    originsSet.add('http://localhost:4200');
    const origins = Array.from(originsSet);

    app.enableCors({
      origin: origins,
      methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Request-Id'],
      exposedHeaders: ['Idempotent-Replay', 'X-Request-Id'],
      credentials: true,
    });

    app.useGlobalFilters(new ProblemDetailsFilter());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('should allow requests from http://localhost:4200 with correct headers', async () => {
    const response = await request(app.getHttpServer())
      .get('/')
      .set('Origin', 'http://localhost:4200')
      .set('Access-Control-Request-Method', 'GET');

    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:4200');
    expect(response.headers['access-control-allow-credentials']).toBe('true');
  });

  it('should allow requests from http://localhost:5173 with correct headers', async () => {
    const response = await request(app.getHttpServer())
      .get('/')
      .set('Origin', 'http://localhost:5173');

    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });

  it('should handle preflight OPTIONS requests with requested headers', async () => {
    const response = await request(app.getHttpServer())
      .options('/')
      .set('Origin', 'http://localhost:4200')
      .set('Access-Control-Request-Method', 'POST')
      .set(
        'Access-Control-Request-Headers',
        'Authorization, Content-Type, Idempotency-Key, X-Request-Id',
      );

    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:4200');
    expect(response.headers['access-control-allow-methods']).toContain('POST');
    expect(response.headers['access-control-allow-headers']).toContain('Authorization');
    expect(response.headers['access-control-allow-headers']).toContain('Idempotency-Key');
    expect(response.headers['access-control-allow-headers']).toContain('X-Request-Id');
  });

  it('should expose Idempotent-Replay and X-Request-Id in exposedHeaders', async () => {
    const response = await request(app.getHttpServer())
      .get('/')
      .set('Origin', 'http://localhost:4200');

    const exposeHeaders = response.headers['access-control-expose-headers'];
    expect(exposeHeaders).toBeDefined();
    expect(typeof exposeHeaders).toBe('string');
    const exposeHeadersStr = exposeHeaders as string;
    expect(exposeHeadersStr.toLowerCase()).toContain('idempotent-replay');
    expect(exposeHeadersStr.toLowerCase()).toContain('x-request-id');
  });

  it('should reject requests from unauthorized origins', async () => {
    const response = await request(app.getHttpServer())
      .get('/')
      .set('Origin', 'http://malicious-origin.com');

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});
