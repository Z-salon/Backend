import { Router } from 'express';
import { telegramController } from '../controllers/telegram.controller';
import { authenticate } from '../../../middlewares/authenticate';

const router = Router();

/**
 * @openapi
 * /api/v1/telegram/connect:
 *   post:
 *     tags: [Telegram]
 *     summary: Generate a single-use Telegram connection deep link for the authenticated user
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: Telegram connection link generated
 *       401:
 *         description: Authentication required
 *       409:
 *         description: Telegram account already connected
 *       429:
 *         description: Rate limit exceeded
 *       503:
 *         description: Telegram integration not configured
 */
router.post('/connect', authenticate, telegramController.connect.bind(telegramController));

/**
 * @openapi
 * /api/v1/telegram/status:
 *   get:
 *     tags: [Telegram]
 *     summary: Get the authenticated user's Telegram connection status
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: Telegram connection status retrieved
 *       401:
 *         description: Authentication required
 */
router.get('/status', authenticate, telegramController.status.bind(telegramController));

/**
 * @openapi
 * /api/v1/telegram/disconnect:
 *   post:
 *     tags: [Telegram]
 *     summary: Disconnect the authenticated user's Telegram account
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: Telegram account disconnected
 *       401:
 *         description: Authentication required
 */
router.post('/disconnect', authenticate, telegramController.disconnect.bind(telegramController));

/**
 * @openapi
 * /api/v1/telegram/webhook:
 *   post:
 *     tags: [Telegram]
 *     summary: Receive updates from the centralized Telegram Bot webhook
 *     parameters:
 *       - in: header
 *         name: x-telegram-bot-api-secret-token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Webhook update processed
 *       400:
 *         description: Invalid webhook payload
 *       401:
 *         description: Invalid webhook secret token
 */
router.post('/webhook', telegramController.webhook.bind(telegramController));

export default router;
