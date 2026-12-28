import { prisma } from '../../../libs/prisma';
import { ApiError } from '../../../utils/api-error';
import { telegramBotService } from './telegram-bot.service';

export type DeliverySkipReason =
  | 'NOT_CONFIGURED'
  | 'NO_TELEGRAM_CONNECTION'
  | 'TELEGRAM_DISCONNECTED'
  | 'USER_INACTIVE'
  | 'BOT_BLOCKED_OR_UNAVAILABLE';

export interface TelegramDeliveryResult {
  userId: string;
  delivered: boolean;
  skipped: boolean;
  permanent: boolean;
  messageId: string | null;
  reason?: DeliverySkipReason | 'TELEGRAM_API_ERROR';
  errorMessage?: string;
}

/**
 * Low-level Telegram notification delivery service.
 *
 * Responsibilities:
 * - Look up a Z-Salon user's active TelegramConnection in PostgreSQL.
 * - Skip gracefully if not connected, disconnected, inactive, or unconfigured.
 * - Send via the centralized Telegram Bot API (`telegramBotService.sendMessage`).
 * - Mark a connection DISCONNECTED when Telegram reports the bot was blocked
 *   or the user account was deactivated (403 / chat unavailable).
 * - Never fall back to SMS.
 * - Never log bot tokens, raw chat IDs, phone numbers, or message bodies.
 */
export class TelegramDeliveryService {
  private logDelivery(
    level: 'info' | 'warn' | 'error',
    event: string,
    meta: Record<string, unknown>
  ): void {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      service: 'telegram-delivery',
      event,
      ...meta,
    });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  }

  async sendToUser(userId: string, text: string): Promise<TelegramDeliveryResult> {
    if (!telegramBotService.isBotApiConfigured()) {
      this.logDelivery('warn', 'delivery_skipped', {
        userId,
        reason: 'NOT_CONFIGURED',
      });
      return {
        userId,
        delivered: false,
        skipped: true,
        permanent: false,
        messageId: null,
        reason: 'NOT_CONFIGURED',
      };
    }

    const connection = await prisma.telegramConnection.findUnique({
      where: { userId },
      select: {
        id: true,
        status: true,
        telegramChatId: true,
        user: { select: { status: true } },
      },
    });

    if (!connection) {
      return {
        userId,
        delivered: false,
        skipped: true,
        permanent: true,
        messageId: null,
        reason: 'NO_TELEGRAM_CONNECTION',
      };
    }

    if (connection.user?.status !== 'ACTIVE') {
      return {
        userId,
        delivered: false,
        skipped: true,
        permanent: true,
        messageId: null,
        reason: 'USER_INACTIVE',
      };
    }

    if (connection.status !== 'CONNECTED' || !connection.telegramChatId) {
      return {
        userId,
        delivered: false,
        skipped: true,
        permanent: true,
        messageId: null,
        reason: 'TELEGRAM_DISCONNECTED',
      };
    }

    try {
      const result = await telegramBotService.sendMessage(connection.telegramChatId, text);
      this.logDelivery('info', 'delivery_sent', {
        userId,
        messageId: result?.messageId ?? null,
      });
      return {
        userId,
        delivered: true,
        skipped: false,
        permanent: false,
        messageId: result?.messageId ?? null,
      };
    } catch (error) {
      const apiErr = error instanceof ApiError ? error : null;
      const details = (apiErr?.details ?? {}) as {
        telegramErrorCode?: number;
        permanent?: boolean;
        isBlockedOrUnavailable?: boolean;
      };
      const errorMessage = error instanceof Error ? error.message : 'Telegram delivery failed';
      const isBlocked = Boolean(details.isBlockedOrUnavailable);
      const permanent = Boolean(details.permanent);

      if (isBlocked) {
        await prisma.telegramConnection
          .updateMany({
            where: { id: connection.id, status: 'CONNECTED' },
            data: { status: 'DISCONNECTED', disconnectedAt: new Date() },
          })
          .catch(() => undefined);

        this.logDelivery('warn', 'delivery_blocked_disconnected', {
          userId,
          telegramErrorCode: details.telegramErrorCode,
        });

        return {
          userId,
          delivered: false,
          skipped: false,
          permanent: true,
          messageId: null,
          reason: 'BOT_BLOCKED_OR_UNAVAILABLE',
          errorMessage,
        };
      }

      this.logDelivery('error', 'delivery_failed', {
        userId,
        permanent,
        telegramErrorCode: details.telegramErrorCode,
        error: errorMessage,
      });

      return {
        userId,
        delivered: false,
        skipped: false,
        permanent,
        messageId: null,
        reason: 'TELEGRAM_API_ERROR',
        errorMessage,
      };
    }
  }

  /**
   * Deliver the same message to multiple users, strictly deduplicated by userId.
   * Failures for one recipient never abort delivery to other recipients.
   */
  async sendToUsers(userIds: string[], text: string): Promise<TelegramDeliveryResult[]> {
    const uniqueUserIds = [...new Set(userIds.filter(Boolean))];
    if (uniqueUserIds.length === 0) {
      return [];
    }

    const settled = await Promise.allSettled(
      uniqueUserIds.map((userId) => this.sendToUser(userId, text))
    );

    return settled.map((entry, index) => {
      if (entry.status === 'fulfilled') {
        return entry.value;
      }
      const userId = uniqueUserIds[index];
      const errorMessage =
        entry.reason instanceof Error ? entry.reason.message : 'Unexpected delivery error';
      this.logDelivery('error', 'delivery_unexpected_error', { userId, error: errorMessage });
      return {
        userId,
        delivered: false,
        skipped: false,
        permanent: false,
        messageId: null,
        reason: 'TELEGRAM_API_ERROR',
        errorMessage,
      };
    });
  }
}

export const telegramDeliveryService = new TelegramDeliveryService();
