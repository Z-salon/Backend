import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../libs/prisma';
import { config } from '../../../config/env';
import { ApiError, ErrorCodes } from '../../../utils/api-error';
import { telegramBotService } from './telegram-bot.service';
import type {
  TelegramConnectResult,
  TelegramStatusResult,
  TelegramUpdate,
  WebhookHandleResult,
} from '../telegram.types';

const TOKEN_BYTES = 32; // 43 base64url chars (within Telegram's 64-char start payload limit)
const TOKEN_FORMAT_RE = /^[A-Za-z0-9_-]{16,64}$/;

export const TELEGRAM_MESSAGES = {
  CONNECTED:
    'Your Telegram account has been successfully connected to Z-Salon. You can now receive notifications through Telegram.',
  ALREADY_CONNECTED_SAME:
    'Your Telegram account is already connected to this Z-Salon account.',
  MISSING_TOKEN:
    'To connect your Telegram account, please open Z-Salon and click "Connect Telegram" to generate a connection link.',
  INVALID_TOKEN:
    'This connection link is invalid. Please return to Z-Salon and request a new link.',
  EXPIRED_TOKEN:
    'This connection link has expired. Connection links are valid for 10 minutes. Please generate a new link in Z-Salon.',
  TOKEN_ALREADY_USED:
    'This connection link has already been used. If you need to reconnect, please generate a new link in Z-Salon.',
  TOKEN_REVOKED:
    'This connection link is no longer valid. Please generate a new link in Z-Salon.',
  USER_INACTIVE:
    'This Z-Salon account is not active and cannot be connected to Telegram.',
  USER_ALREADY_CONNECTED_DIFFERENT:
    'Your Z-Salon account is already connected to a different Telegram account. Please disconnect it in Z-Salon before linking a new one.',
  TELEGRAM_ALREADY_LINKED_TO_OTHER:
    'This Telegram account is already connected to another Z-Salon account. Please disconnect it there first.',
  PRIVATE_CHAT_ONLY:
    'Please connect your Z-Salon account in a direct private chat with this bot.',
} as const;

export function hashTelegramToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function extractStartToken(text?: string): string | null | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  // Match "/start", "/start@BotName", "/start TOKEN", or "/start@BotName TOKEN"
  const match = /^\/start(?:@[A-Za-z0-9_]+)?(?:\s+(.*))?$/.exec(trimmed);
  if (!match) return undefined;
  const payload = match[1]?.trim();
  return payload ? payload : null;
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

/**
 * Centralized service managing Telegram account linking, status, disconnection,
 * and webhook update handling for all Z-Salon users (owners, staff, customers).
 *
 * Security invariants:
 * - Raw connection tokens are returned once in the deep link and never stored or logged.
 * - Only SHA-256 token hashes are persisted.
 * - Z-Salon identity is derived solely from the authenticated user who created the token;
 *   never from Telegram usernames, IDs, or client-supplied roles.
 * - Telegram numeric user ID (`from.id`) is the sole external identity.
 * - Active Telegram ID uniqueness is enforced both inside transactions and by a
 *   PostgreSQL partial unique index (`WHERE status = 'CONNECTED'`).
 */
export class TelegramConnectionService {
  /**
   * Constant-time verification of Telegram's `x-telegram-bot-api-secret-token` header.
   * Rejects when the webhook secret is not configured or the header is missing.
   */
  verifyWebhookSecret(headerValue: string | undefined): boolean {
    const expected = config.telegram.webhookSecret;
    if (!expected || !headerValue) {
      return false;
    }

    const expectedDigest = crypto.createHash('sha256').update(expected).digest();
    const providedDigest = crypto.createHash('sha256').update(headerValue).digest();
    return crypto.timingSafeEqual(expectedDigest, providedDigest);
  }

  buildDeepLink(rawToken: string): string {
    const botUsername = telegramBotService.getBotUsername();
    return `https://t.me/${botUsername}?start=${rawToken}`;
  }

  async createConnectionLink(userId: string): Promise<TelegramConnectResult> {
    // Ensure bot username is configured before issuing a token.
    const botUsername = telegramBotService.getBotUsername();

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, status: true },
    });

    if (!user) {
      throw new ApiError(401, 'User not found', ErrorCodes.USER_NOT_FOUND);
    }

    if (user.status !== 'ACTIVE') {
      throw new ApiError(403, 'User account is not active', ErrorCodes.USER_SUSPENDED);
    }

    const existingConnection = await prisma.telegramConnection.findUnique({
      where: { userId },
      select: { status: true },
    });

    if (existingConnection?.status === 'CONNECTED') {
      throw new ApiError(
        409,
        'Your account is already connected to Telegram. Disconnect first to link a different account.',
        ErrorCodes.TELEGRAM_ALREADY_LINKED
      );
    }

    const now = new Date();
    const windowStart = new Date(
      now.getTime() - config.telegram.connectRateLimitWindowMinutes * 60 * 1000
    );

    const rawToken = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
    const tokenHash = hashTelegramToken(rawToken);
    const expiresAt = new Date(
      now.getTime() + config.telegram.tokenExpiresInMinutes * 60 * 1000
    );

    await prisma.$transaction(async (tx) => {
      // PostgreSQL-backed rate limiting (safe even when Redis is disabled).
      const recentCount = await tx.telegramConnectionToken.count({
        where: {
          userId,
          createdAt: { gte: windowStart },
        },
      });

      if (recentCount >= config.telegram.connectRateLimitMax) {
        throw new ApiError(
          429,
          'Too many Telegram connection attempts. Please wait a few minutes and try again.',
          ErrorCodes.TELEGRAM_RATE_LIMITED
        );
      }

      // Invalidate any previously issued unused tokens for this user.
      await tx.telegramConnectionToken.updateMany({
        where: {
          userId,
          usedAt: null,
          revokedAt: null,
        },
        data: { revokedAt: now },
      });

      await tx.telegramConnectionToken.create({
        data: {
          userId,
          tokenHash,
          expiresAt,
        },
      });
    });

    return {
      telegramUrl: `https://t.me/${botUsername}?start=${rawToken}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async getConnectionStatus(userId: string): Promise<TelegramStatusResult> {
    const connection = await prisma.telegramConnection.findUnique({
      where: { userId },
      select: {
        status: true,
        connectedAt: true,
        disconnectedAt: true,
      },
    });

    if (!connection) {
      return {
        connected: false,
        telegramConnectedAt: null,
        telegramDisconnectedAt: null,
      };
    }

    if (connection.status === 'CONNECTED') {
      return {
        connected: true,
        telegramConnectedAt: connection.connectedAt.toISOString(),
        telegramDisconnectedAt: null,
      };
    }

    return {
      connected: false,
      telegramConnectedAt: null,
      telegramDisconnectedAt: connection.disconnectedAt
        ? connection.disconnectedAt.toISOString()
        : null,
    };
  }

  async disconnect(userId: string): Promise<TelegramStatusResult> {
    const now = new Date();

    const result = await prisma.$transaction(async (tx) => {
      // Always revoke any outstanding connection tokens for this user.
      await tx.telegramConnectionToken.updateMany({
        where: {
          userId,
          usedAt: null,
          revokedAt: null,
        },
        data: { revokedAt: now },
      });

      const existing = await tx.telegramConnection.findUnique({
        where: { userId },
        select: { id: true, status: true, disconnectedAt: true },
      });

      if (!existing) {
        return { disconnectedAt: null as Date | null };
      }

      if (existing.status === 'DISCONNECTED') {
        return { disconnectedAt: existing.disconnectedAt };
      }

      const updated = await tx.telegramConnection.update({
        where: { id: existing.id },
        data: {
          status: 'DISCONNECTED',
          disconnectedAt: now,
        },
        select: { disconnectedAt: true },
      });

      return { disconnectedAt: updated.disconnectedAt };
    });

    return {
      connected: false,
      telegramConnectedAt: null,
      telegramDisconnectedAt: result.disconnectedAt
        ? result.disconnectedAt.toISOString()
        : null,
    };
  }

  /**
   * Process an authenticated Telegram webhook update.
   *
   * Returns a structured outcome so callers/tests can inspect the exact decision
   * path without leaking raw tokens or sensitive IDs in HTTP responses or logs.
   */
  async handleWebhookUpdate(update: TelegramUpdate): Promise<WebhookHandleResult> {
    const message = update.message;
    if (!message || !message.text) {
      return { handled: false, outcome: 'IGNORED' };
    }

    // Ignore messages from bots.
    if (!message.from || message.from.is_bot) {
      return { handled: false, outcome: 'IGNORED' };
    }

    const startPayload = extractStartToken(message.text);
    if (startPayload === undefined) {
      return { handled: false, outcome: 'IGNORED' };
    }

    const telegramUserId = String(message.from.id);
    const telegramChatId = String(message.chat.id);

    // Only allow linking from private 1:1 chats so group members cannot see or hijack tokens.
    if (message.chat.type !== 'private') {
      await this.trySendMessage(telegramChatId, TELEGRAM_MESSAGES.PRIVATE_CHAT_ONLY);
      return { handled: true, outcome: 'IGNORED' };
    }

    if (startPayload === null) {
      await this.trySendMessage(telegramChatId, TELEGRAM_MESSAGES.MISSING_TOKEN);
      return { handled: true, outcome: 'MISSING_TOKEN' };
    }

    if (!TOKEN_FORMAT_RE.test(startPayload)) {
      await this.trySendMessage(telegramChatId, TELEGRAM_MESSAGES.INVALID_TOKEN);
      return { handled: true, outcome: 'INVALID_TOKEN' };
    }

    const tokenHash = hashTelegramToken(startPayload);
    const now = new Date();

    let outcome: WebhookHandleResult['outcome'];

    try {
      outcome = await prisma.$transaction(async (tx) => {
        const tokenRecord = await tx.telegramConnectionToken.findUnique({
          where: { tokenHash },
          select: {
            id: true,
            userId: true,
            expiresAt: true,
            usedAt: true,
            revokedAt: true,
            user: {
              select: {
                id: true,
                status: true,
              },
            },
          },
        });

        if (!tokenRecord) {
          return 'INVALID_TOKEN';
        }

        if (tokenRecord.usedAt) {
          return 'TOKEN_ALREADY_USED';
        }

        if (tokenRecord.revokedAt) {
          return 'TOKEN_REVOKED';
        }

        if (tokenRecord.expiresAt.getTime() <= now.getTime()) {
          return 'EXPIRED_TOKEN';
        }

        // Atomically claim the token so concurrent deliveries cannot both succeed.
        const claimed = await tx.telegramConnectionToken.updateMany({
          where: {
            id: tokenRecord.id,
            usedAt: null,
            revokedAt: null,
            expiresAt: { gt: now },
          },
          data: { usedAt: now },
        });

        if (claimed.count !== 1) {
          return 'TOKEN_ALREADY_USED';
        }

        // Ensure the associated Z-Salon account still exists and is active.
        if (!tokenRecord.user || tokenRecord.user.status !== 'ACTIVE') {
          return 'USER_INACTIVE';
        }

        // Check whether this Telegram numeric ID is actively linked to another user.
        const activeLinkForTelegram = await tx.telegramConnection.findFirst({
          where: {
            telegramUserId,
            status: 'CONNECTED',
          },
          select: {
            id: true,
            userId: true,
          },
        });

        if (activeLinkForTelegram && activeLinkForTelegram.userId !== tokenRecord.userId) {
          return 'TELEGRAM_ALREADY_LINKED_TO_ANOTHER_USER';
        }

        // Check existing connection record for this Z-Salon user.
        const existingForUser = await tx.telegramConnection.findUnique({
          where: { userId: tokenRecord.userId },
          select: {
            id: true,
            telegramUserId: true,
            telegramChatId: true,
            status: true,
          },
        });

        if (existingForUser && existingForUser.status === 'CONNECTED') {
          if (existingForUser.telegramUserId === telegramUserId) {
            if (existingForUser.telegramChatId !== telegramChatId) {
              await tx.telegramConnection.update({
                where: { id: existingForUser.id },
                data: { telegramChatId },
              });
            }
            return 'ALREADY_CONNECTED_SAME_ACCOUNT';
          }

          // Prevent silent account takeover / connection replacement.
          return 'USER_ALREADY_CONNECTED_DIFFERENT_ACCOUNT';
        }

        if (existingForUser) {
          // User previously disconnected — reactivate their connection record.
          await tx.telegramConnection.update({
            where: { id: existingForUser.id },
            data: {
              telegramUserId,
              telegramChatId,
              status: 'CONNECTED',
              connectedAt: now,
              disconnectedAt: null,
            },
          });
        } else {
          await tx.telegramConnection.create({
            data: {
              userId: tokenRecord.userId,
              telegramUserId,
              telegramChatId,
              status: 'CONNECTED',
              connectedAt: now,
            },
          });
        }

        // Invalidate any other outstanding tokens for this user.
        await tx.telegramConnectionToken.updateMany({
          where: {
            userId: tokenRecord.userId,
            id: { not: tokenRecord.id },
            usedAt: null,
            revokedAt: null,
          },
          data: { revokedAt: now },
        });

        return 'CONNECTED';
      });
    } catch (error) {
      // Handle concurrent race where two webhooks link the same Telegram ID simultaneously.
      if (isUniqueConstraintError(error)) {
        outcome = 'TELEGRAM_ALREADY_LINKED_TO_ANOTHER_USER';
      } else {
        throw error;
      }
    }

    const reply = this.replyForOutcome(outcome);
    if (reply) {
      await this.trySendMessage(telegramChatId, reply);
    }

    return { handled: true, outcome };
  }

  private replyForOutcome(outcome: WebhookHandleResult['outcome']): string | null {
    switch (outcome) {
      case 'CONNECTED':
        return TELEGRAM_MESSAGES.CONNECTED;
      case 'ALREADY_CONNECTED_SAME_ACCOUNT':
        return TELEGRAM_MESSAGES.ALREADY_CONNECTED_SAME;
      case 'MISSING_TOKEN':
        return TELEGRAM_MESSAGES.MISSING_TOKEN;
      case 'INVALID_TOKEN':
        return TELEGRAM_MESSAGES.INVALID_TOKEN;
      case 'EXPIRED_TOKEN':
        return TELEGRAM_MESSAGES.EXPIRED_TOKEN;
      case 'TOKEN_ALREADY_USED':
        return TELEGRAM_MESSAGES.TOKEN_ALREADY_USED;
      case 'TOKEN_REVOKED':
        return TELEGRAM_MESSAGES.TOKEN_REVOKED;
      case 'USER_INACTIVE':
        return TELEGRAM_MESSAGES.USER_INACTIVE;
      case 'USER_ALREADY_CONNECTED_DIFFERENT_ACCOUNT':
        return TELEGRAM_MESSAGES.USER_ALREADY_CONNECTED_DIFFERENT;
      case 'TELEGRAM_ALREADY_LINKED_TO_ANOTHER_USER':
        return TELEGRAM_MESSAGES.TELEGRAM_ALREADY_LINKED_TO_OTHER;
      case 'IGNORED':
      default:
        return null;
    }
  }

  /**
   * Best-effort Telegram reply: never rolls back a committed DB connection and
   * never logs bot tokens or raw connection tokens.
   */
  private async trySendMessage(chatId: string, text: string): Promise<void> {
    if (!telegramBotService.isBotApiConfigured()) {
      console.warn('⚠️ Telegram bot token not configured; skipping confirmation message');
      return;
    }

    try {
      await telegramBotService.sendMessage(chatId, text);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('❌ Failed to send Telegram message:', message);
    }
  }
}

export const telegramConnectionService = new TelegramConnectionService();
