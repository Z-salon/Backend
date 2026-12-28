import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { config } from '../../../config/env';
import { ApiError, ErrorCodes } from '../../../utils/api-error';
import { verifyLinksEtSignature, type LinksEtWebhookEvent } from '../services/links-et.client';
import { paymentVerificationService } from '../services/payment-verification.service';

const linksWebhookEventSchema = z.object({
  id: z.string().min(1),
  type: z.enum([
    'verification.completed',
    'verification.failed',
    'image.completed',
    'image.failed',
  ]),
  createdAt: z.string().min(1),
  data: z.record(z.unknown()),
});

const router = Router();

/**
 * @openapi
 * /api/v1/payments/links-webhook:
 *   post:
 *     tags: [Payments]
 *     summary: Receive asynchronous links.et receipt verification webhooks
 *     description: >
 *       Authenticated via HMAC-SHA256 `Links-Signature` header (`t=<unix>,v1=<hex>`)
 *       computed over `${t}.${rawBody}` using LINKS_ET_WEBHOOK_SECRET.
 *     parameters:
 *       - in: header
 *         name: Links-Signature
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Webhook processed }
 *       400: { description: Invalid webhook payload }
 *       401: { description: Invalid or expired webhook signature }
 */
router.post(
  '/links-webhook',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const signature = req.get('links-signature');
      const rawBody = (req as Request & { rawBody?: string }).rawBody ?? '';

      if (!verifyLinksEtSignature(rawBody, signature, config.linksEt.webhookSecret)) {
        throw new ApiError(
          401,
          'Invalid links.et webhook signature',
          ErrorCodes.LINKS_ET_WEBHOOK_UNAUTHORIZED
        );
      }

      const parsed = linksWebhookEventSchema.parse(req.body) as unknown as LinksEtWebhookEvent;
      const result = await paymentVerificationService.handleWebhookEvent(parsed);

      res.status(200).json({ ok: true, ...result });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
