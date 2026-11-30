import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import { ProcessStripeWebhookUseCase } from '../application/process-stripe-webhook.use-case';

@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(private readonly processStripeWebhookUseCase: ProcessStripeWebhookUseCase) {}

  @Post('stripe')
  @HttpCode(HttpStatus.OK)
  async handleStripeWebhook(
    @Headers('stripe-signature') signature: string | undefined,
    @Req() req: Request,
  ): Promise<{ received: boolean }> {
    if (!signature) {
      throw new BadRequestException('Missing stripe-signature header');
    }

    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!rawBody) {
      this.logger.error(
        'req.rawBody is missing: ensure NestFactory.create(AppModule, { rawBody: true })',
      );
      throw new InternalServerErrorException('Raw body is not available');
    }

    await this.processStripeWebhookUseCase.execute(rawBody, signature);
    return { received: true };
  }
}
