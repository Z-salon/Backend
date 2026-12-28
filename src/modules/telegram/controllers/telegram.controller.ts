import { Request, Response, NextFunction } from 'express';
import { telegramConnectionService } from '../services/telegram-connection.service';
import { successResponse } from '../../../utils/api-response';
import { ApiError, ErrorCodes } from '../../../utils/api-error';
import { telegramUpdateSchema } from '../validation/telegram.schemas';

export class TelegramController {
  async connect(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.auth) {
        throw new ApiError(401, 'Authentication required', ErrorCodes.UNAUTHORIZED);
      }

      const result = await telegramConnectionService.createConnectionLink(req.auth.userId);
      res.status(200).json(successResponse('Telegram connection link generated', result));
    } catch (error) {
      next(error);
    }
  }

  async status(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.auth) {
        throw new ApiError(401, 'Authentication required', ErrorCodes.UNAUTHORIZED);
      }

      const result = await telegramConnectionService.getConnectionStatus(req.auth.userId);
      res.status(200).json(successResponse('Telegram connection status retrieved', result));
    } catch (error) {
      next(error);
    }
  }

  async disconnect(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.auth) {
        throw new ApiError(401, 'Authentication required', ErrorCodes.UNAUTHORIZED);
      }

      const result = await telegramConnectionService.disconnect(req.auth.userId);
      res.status(200).json(successResponse('Telegram account disconnected', result));
    } catch (error) {
      next(error);
    }
  }

  async webhook(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const secretHeader = req.get('x-telegram-bot-api-secret-token');

      if (!telegramConnectionService.verifyWebhookSecret(secretHeader)) {
        console.warn('⚠️ Rejected Telegram webhook request: invalid or missing secret token');
        throw new ApiError(
          401,
          'Invalid Telegram webhook secret',
          ErrorCodes.TELEGRAM_WEBHOOK_UNAUTHORIZED
        );
      }

      const update = telegramUpdateSchema.parse(req.body);
      const result = await telegramConnectionService.handleWebhookUpdate(update);
      console.log('📨 Telegram webhook processed:', {
        updateId: update.update_id,
        handled: result.handled,
        outcome: result.outcome,
      });

      // Return 200 for authenticated updates so Telegram does not infinitely retry
      // user-level errors such as expired or invalid tokens.
      res.status(200).json({ ok: true });
    } catch (error) {
      next(error);
    }
  }
}

export const telegramController = new TelegramController();
