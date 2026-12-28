import { createHmac, timingSafeEqual } from 'crypto';
import { config } from '../../../config/env';

const WEBHOOK_REPLAY_WINDOW_SECONDS = 300; // per https://links.et/docs/webhooks.md

export interface LinksEtExpect {
  receiverAccount?: string;
  receiverName?: string;
  amount?: number;
}

export interface LinksEtVerifyRequest {
  url: string;
  expect?: LinksEtExpect;
  waitMs?: number;
  webhookUrl?: string;
  idempotencyKey?: string;
}

export interface LinksEtReceiverCheck {
  match: boolean | null;
  account: 'match' | 'mismatch' | 'not_shown' | 'not_sent';
  name: 'match' | 'mismatch' | 'not_shown' | 'not_sent';
  receiver?: { name: string | null; account: string | null };
}

export interface LinksEtAmountCheck {
  match: boolean | null;
  result: 'exact' | 'over' | 'under' | null;
  expected: number;
  paid: number | null;
  difference: number | null;
}

export interface LinksEtHistory {
  scope: string;
  checkedBefore: boolean;
  previousChecks: number;
  firstCheckedAt: string | null;
  lastCheckedAt: string | null;
}

export interface LinksEtEnvelope {
  ok: boolean;
  requestId?: string;
  processingStatus?: string;
  providerKey?: string;
  resolvedUrl?: string;
  httpStatus?: number;
  fetchedAt?: string;
  cached?: boolean;
  error?: string | { code?: string; message?: string } | null;
  receipt?: Record<string, unknown> | null;
  history?: LinksEtHistory | null;
  receiverCheck?: LinksEtReceiverCheck | null;
  amountCheck?: LinksEtAmountCheck | null;
  typo?: {
    reference: string;
    suggestion: string | null;
    message: string;
    verification: LinksEtEnvelope | null;
  } | null;
}

export interface LinksEtQueuedResponse {
  processingStatus: string;
  requestId: string;
  statusUrl?: string;
  eventsUrl?: string;
}

export type LinksEtCallResult =
  | { kind: 'COMPLETED'; httpStatus: number; envelope: LinksEtEnvelope }
  | { kind: 'QUEUED'; httpStatus: 202; queued: LinksEtQueuedResponse }
  | { kind: 'UNAVAILABLE'; httpStatus: number | null; errorCode: string; message: string }
  | { kind: 'INVALID'; httpStatus: number; errorCode: string; message: string; envelope?: LinksEtEnvelope };

export interface LinksEtWebhookEvent {
  id: string;
  type: 'verification.completed' | 'verification.failed' | 'image.completed' | 'image.failed';
  createdAt: string;
  data: LinksEtEnvelope;
}

/**
 * Verify the `Links-Signature` webhook header using HMAC-SHA256 over
 * `${t}.${rawBody}` per https://links.et/docs/webhooks.md.
 *
 * Uses constant-time comparison and rejects timestamps older/newer than 300s.
 */
export function verifyLinksEtSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): boolean {
  if (!secret || !signatureHeader || !rawBody) {
    return false;
  }

  const parts: Record<string, string> = {};
  for (const segment of signatureHeader.split(',')) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = segment.slice(0, eqIndex).trim();
    const value = segment.slice(eqIndex + 1).trim();
    parts[key] = value;
  }

  const timestamp = Number(parts.t);
  const providedSig = parts.v1;
  if (!Number.isFinite(timestamp) || !providedSig) {
    return false;
  }

  if (Math.abs(nowSeconds - timestamp) >= WEBHOOK_REPLAY_WINDOW_SECONDS) {
    return false;
  }

  const expectedSig = createHmac('sha256', secret)
    .update(`${parts.t}.${rawBody}`)
    .digest('hex');

  if (providedSig.length !== expectedSig.length) {
    return false;
  }

  try {
    return timingSafeEqual(
      Buffer.from(providedSig, 'hex'),
      Buffer.from(expectedSig, 'hex')
    );
  } catch {
    return false;
  }
}

/**
 * Extracts a human-readable error message and code from a links.et response body.
 */
function parseErrorField(
  data: LinksEtEnvelope | null | undefined,
  fallbackCode: string,
  fallbackMessage: string
): { code: string; message: string } {
  if (!data?.error) {
    return { code: fallbackCode, message: fallbackMessage };
  }
  if (typeof data.error === 'string') {
    return { code: fallbackCode, message: data.error };
  }
  return {
    code: data.error.code || fallbackCode,
    message: data.error.message || fallbackMessage,
  };
}

/**
 * Reusable HTTP client for the official links.et receipt verification API.
 *
 * Security notes:
 * - Never exposes or logs `LINKS_ET_API_KEY` or `LINKS_ET_WEBHOOK_SECRET`.
 * - Enforces explicit request timeouts.
 * - Normalizes sync (200), async (202), invalid, and temporary outage outcomes.
 */
export class LinksEtClient {
  isConfigured(): boolean {
    return Boolean(config.linksEt.apiKey && config.linksEt.baseUrl);
  }

  hasWebhookConfig(): boolean {
    return Boolean(
      config.linksEt.webhookSecret &&
        config.linksEt.webhookUrl &&
        config.linksEt.webhookUrl.startsWith('https://')
    );
  }

  async verifyReceipt(request: LinksEtVerifyRequest): Promise<LinksEtCallResult> {
    if (!this.isConfigured()) {
      return {
        kind: 'UNAVAILABLE',
        httpStatus: null,
        errorCode: 'not_configured',
        message: 'links.et API is not configured',
      };
    }

    const endpoint = `${config.linksEt.baseUrl}/api/verify`;
    const body: Record<string, unknown> = {
      url: request.url,
    };

    if (request.expect) {
      const expect: Record<string, unknown> = {};
      if (request.expect.receiverAccount) {
        expect.receiverAccount = request.expect.receiverAccount;
      }
      if (request.expect.receiverName) {
        expect.receiverName = request.expect.receiverName;
      }
      if (typeof request.expect.amount === 'number' && Number.isFinite(request.expect.amount)) {
        expect.amount = request.expect.amount;
      }
      if (Object.keys(expect).length > 0) {
        body.expect = expect;
      }
    }

    if (typeof request.waitMs === 'number' && request.waitMs > 0) {
      body.waitMs = Math.min(Math.floor(request.waitMs), 30000);
    }

    if (request.webhookUrl && request.webhookUrl.startsWith('https://')) {
      body.webhookUrl = request.webhookUrl;
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-api-key': config.linksEt.apiKey,
    };

    if (request.idempotencyKey) {
      headers['Idempotency-Key'] = request.idempotencyKey;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.linksEt.timeoutMs);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const rawText = await response.text();
      let json: any = null;
      try {
        json = rawText ? JSON.parse(rawText) : null;
      } catch {
        json = null;
      }

      if (response.status === 202 && json?.requestId) {
        return {
          kind: 'QUEUED',
          httpStatus: 202,
          queued: {
            processingStatus: String(json.processingStatus || 'queued'),
            requestId: String(json.requestId),
            statusUrl: json.statusUrl,
            eventsUrl: json.eventsUrl,
          },
        };
      }

      if (response.status === 429 || response.status >= 500) {
        // Note: a 502 for a mistyped telebirr reference can still carry typo.verification
        if (json?.typo?.verification?.ok === true) {
          return {
            kind: 'COMPLETED',
            httpStatus: response.status,
            envelope: json as LinksEtEnvelope,
          };
        }
        const parsed = parseErrorField(
          json,
          response.status === 429 ? 'rate_limited' : 'provider_unavailable',
          `Verification provider returned HTTP ${response.status}`
        );
        return {
          kind: 'UNAVAILABLE',
          httpStatus: response.status,
          errorCode: parsed.code,
          message: parsed.message,
        };
      }

      if (!response.ok) {
        if (json?.typo?.verification?.ok === true) {
          return {
            kind: 'COMPLETED',
            httpStatus: response.status,
            envelope: json as LinksEtEnvelope,
          };
        }
        const parsed = parseErrorField(
          json,
          'invalid_request',
          `Receipt verification failed (HTTP ${response.status})`
        );
        return {
          kind: 'INVALID',
          httpStatus: response.status,
          errorCode: parsed.code,
          message: parsed.message,
          envelope: json as LinksEtEnvelope | undefined,
        };
      }

      if (!json || typeof json !== 'object') {
        return {
          kind: 'UNAVAILABLE',
          httpStatus: response.status,
          errorCode: 'invalid_response',
          message: 'Verification provider returned an invalid response',
        };
      }

      return {
        kind: 'COMPLETED',
        httpStatus: response.status,
        envelope: json as LinksEtEnvelope,
      };
    } catch (error) {
      const isTimeout = error instanceof Error && error.name === 'AbortError';
      return {
        kind: 'UNAVAILABLE',
        httpStatus: null,
        errorCode: isTimeout ? 'timeout' : 'network_error',
        message: isTimeout
          ? 'Verification provider timed out'
          : 'Unable to reach verification provider',
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

export const linksEtClient = new LinksEtClient();
