import { config } from '../../../config/env';
import { ApiError, ErrorCodes } from '../../../utils/api-error';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const REQUEST_TIMEOUT_MS = 10_000;

export interface TelegramApiResponse<T = unknown> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
}

export interface TelegramSendMessageResult {
  messageId: string | null;
}

/**
 * Classify a Telegram API failure so callers know whether retrying makes sense
 * and whether the recipient blocked the bot or deactivated their account.
 */
function classifyTelegramFailure(
  errorCode: number | undefined,
  description: string | undefined
): { permanent: boolean; isBlockedOrUnavailable: boolean } {
  const desc = (description ?? '').toLowerCase();

  if (errorCode === 403) {
    return { permanent: true, isBlockedOrUnavailable: true };
  }

  if (
    errorCode === 400 &&
    (desc.includes('chat not found') ||
      desc.includes('user is deactivated') ||
      desc.includes('peer_id_invalid'))
  ) {
    return { permanent: true, isBlockedOrUnavailable: true };
  }

  if (errorCode === 429 || (typeof errorCode === 'number' && errorCode >= 500)) {
    return { permanent: false, isBlockedOrUnavailable: false };
  }

  if (typeof errorCode === 'number' && errorCode >= 400) {
    return { permanent: true, isBlockedOrUnavailable: false };
  }

  return { permanent: false, isBlockedOrUnavailable: false };
}

/**
 * Thin client for the centralized Z-Salon Telegram Bot API.
 *
 * Security notes:
 * - Never includes the bot token in thrown errors or log lines.
 * - Uses Node's built-in fetch with an explicit timeout so slow Telegram
 *   responses never hang webhook or request workers.
 */
export class TelegramBotService {
  isBotApiConfigured(): boolean {
    return Boolean(config.telegram.botToken);
  }

  isDeepLinkConfigured(): boolean {
    return Boolean(config.telegram.botUsername);
  }

  getBotUsername(): string {
    const username = config.telegram.botUsername;
    if (!username) {
      throw new ApiError(
        503,
        'Telegram bot username is not configured',
        ErrorCodes.TELEGRAM_NOT_CONFIGURED
      );
    }
    return username;
  }

  private getBotToken(): string {
    const token = config.telegram.botToken;
    if (!token) {
      throw new ApiError(
        503,
        'Telegram bot token is not configured',
        ErrorCodes.TELEGRAM_NOT_CONFIGURED
      );
    }
    return token;
  }

  private async callApi<T = unknown>(
    method: string,
    payload: Record<string, unknown>
  ): Promise<TelegramApiResponse<T>> {
    const token = this.getBotToken();
    const url = `${TELEGRAM_API_BASE}/bot${token}/${method}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const data = (await response.json()) as TelegramApiResponse<T>;

      if (!response.ok || !data.ok) {
        const errorCode = data.error_code ?? response.status;
        const classification = classifyTelegramFailure(errorCode, data.description);
        throw new ApiError(
          502,
          `Telegram API ${method} failed (status ${errorCode})`,
          ErrorCodes.TELEGRAM_API_ERROR,
          {
            method,
            telegramErrorCode: errorCode,
            description: data.description,
            ...classification,
          }
        );
      }

      return data;
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }

      // Never rethrow raw fetch errors that could accidentally include the URL.
      const reason = error instanceof Error && error.name === 'AbortError'
        ? 'request timed out'
        : 'network error';
      throw new ApiError(
        502,
        `Telegram API ${method} failed (${reason})`,
        ErrorCodes.TELEGRAM_API_ERROR,
        { method, permanent: false, isBlockedOrUnavailable: false }
      );
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async sendMessage(chatId: string, text: string): Promise<TelegramSendMessageResult> {
    const response = await this.callApi<{ message_id?: number }>('sendMessage', {
      chat_id: chatId,
      text,
    });
    const messageId =
      response?.result?.message_id !== undefined
        ? String(response.result.message_id)
        : null;
    return { messageId };
  }

  /**
   * Convenience helper for registering the webhook with Telegram.
   * Requires HTTPS webhook URL and secret token.
   */
  async setWebhook(webhookUrl: string, secretToken: string): Promise<void> {
    if (!webhookUrl.startsWith('https://')) {
      throw new ApiError(
        400,
        'Telegram webhook URL must use HTTPS',
        ErrorCodes.BAD_REQUEST
      );
    }

    if (!secretToken) {
      throw new ApiError(
        400,
        'Telegram webhook secret token is required',
        ErrorCodes.BAD_REQUEST
      );
    }

    await this.callApi('setWebhook', {
      url: webhookUrl,
      secret_token: secretToken,
      allowed_updates: ['message'],
    });
  }
}

export const telegramBotService = new TelegramBotService();
