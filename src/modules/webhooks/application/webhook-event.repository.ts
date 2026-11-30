export type WebhookRegistration =
  /** Подія бачена вперше: потрібно обробити. */
  | 'new'
  /** Подія вже була збережена, але обробка не завершилась (попередня спроба впала): потрібно обробити ще раз. */
  | 'retry'
  /** Подія вже повністю оброблена: пропускаємо. */
  | 'processed';

export interface WebhookEventRepository {
  registerEvent(params: {
    provider: string;
    providerEventId: string;
    type: string;
    payload: unknown;
  }): Promise<WebhookRegistration>;
  markProcessed(provider: string, providerEventId: string, processedAt: Date): Promise<void>;
}

export const WEBHOOK_EVENT_REPOSITORY = Symbol('WEBHOOK_EVENT_REPOSITORY');
