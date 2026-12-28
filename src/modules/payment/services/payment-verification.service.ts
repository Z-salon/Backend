import {
  AppointmentActorType,
  AppointmentStatus,
  PaymentVerificationStatus,
  Prisma,
} from '@prisma/client';
import { prisma } from '../../../libs/prisma';
import { config } from '../../../config/env';
import { auditLogService } from '../../business/services/audit-log.service';
import { appointmentReminderService } from '../../appointment/services/appointment-reminder.service';
import { toDecimal } from './payment-finance.helpers';
import {
  linksEtClient,
  type LinksEtEnvelope,
  type LinksEtWebhookEvent,
} from './links-et.client';

export type VerificationState =
  | 'RECEIPT_SUBMITTED'
  | 'VERIFICATION_PENDING'
  | 'PAYMENT_SUCCESSFUL'
  | 'PAYMENT_UNSUCCESSFUL'
  | 'REQUIRES_REVIEW'
  | 'PROVIDER_UNAVAILABLE';

export interface VerificationOutcome {
  verificationState: VerificationState;
  reason?: string;
  receipt?: any;
}

/**
 * Resolve the canonical transaction reference from a provider-specific links.et
 * receipt object. Always prefer the bank-issued receipt reference (`receiptNo`
 * etc.) rather than any user-typed string so mistyped telebirr aliases collapse
 * to the same unique identifier.
 */
export function extractTransactionReference(
  receipt: Record<string, unknown> | null | undefined
): string | null {
  if (!receipt || typeof receipt !== 'object') {
    return null;
  }

  const candidateKeys = [
    'receiptNo',
    'transactionReference',
    'reference',
    'transactionId',
    'refNo',
    'ftNumber',
    'id',
  ];

  for (const key of candidateKeys) {
    const raw = receipt[key];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim().toUpperCase();
    }
  }

  return null;
}

/**
 * Build safe, non-sensitive verification metadata stored on PaymentReceipt.
 */
function buildMetadata(envelope: LinksEtEnvelope, extra: Record<string, unknown> = {}) {
  return {
    providerKey: envelope.providerKey ?? null,
    resolvedUrl: envelope.resolvedUrl ?? null,
    httpStatus: envelope.httpStatus ?? null,
    fetchedAt: envelope.fetchedAt ?? null,
    cached: Boolean(envelope.cached),
    processingStatus: envelope.processingStatus ?? null,
    receiverCheck: envelope.receiverCheck ?? null,
    amountCheck: envelope.amountCheck ?? null,
    history: envelope.history ?? null,
    usedTypoSuggestion: Boolean(!envelope.ok && envelope.typo?.verification?.ok),
    ...extra,
  } as Prisma.InputJsonValue;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

/**
 * Evaluates a completed links.et response against strict Z-Salon payment rules.
 *
 * Security invariants:
 * - Never trusts `ok === true` alone.
 * - Requires receiver match (`receiverCheck.match === true`).
 * - Requires exact amount match (`amountCheck.match === true && result === 'exact'`).
 * - Requires a canonical verified transaction reference.
 * - Enforces duplicate receipt protection in Z-Salon's PostgreSQL DB via both
 *   explicit lookup and unique constraint on `PaymentReceipt.verifiedTransactionRef`.
 * - Never depends on Telegram or any notification channel.
 */
export class PaymentVerificationService {
  /**
   * Compute expected prepayment amount strictly from backend DB appointment data.
   * Prefers `depositAmount` (> 0), falling back to `totalAmount`.
   */
  resolveExpectedAmount(appointment: {
    depositAmount: Prisma.Decimal | null;
    totalAmount: Prisma.Decimal;
  }): Prisma.Decimal {
    const deposit = toDecimal(appointment.depositAmount);
    if (deposit.gt(0)) {
      return deposit;
    }
    return toDecimal(appointment.totalAmount);
  }

  /**
   * Trigger links.et verification for a newly created PaymentReceipt.
   * Returns a normalized VerificationOutcome describing the resulting state.
   */
  async verifySubmittedReceipt(
    receiptId: string,
    receiptUrl: string
  ): Promise<VerificationOutcome> {
    if (!linksEtClient.isConfigured()) {
      const receipt = await prisma.paymentReceipt.findUnique({
        where: { id: receiptId },
        include: { paymentMethod: { select: { name: true, type: true } } },
      });
      return {
        verificationState: 'RECEIPT_SUBMITTED',
        receipt,
      };
    }

    const receiptRecord = await prisma.paymentReceipt.findUnique({
      where: { id: receiptId },
      include: {
        paymentMethod: {
          select: { id: true, name: true, type: true, accountName: true, accountNumber: true },
        },
        business: { select: { id: true, owner_id: true } },
        appointment: {
          select: { id: true, status: true, branchId: true, businessId: true },
        },
      },
    });

    if (!receiptRecord) {
      return {
        verificationState: 'PAYMENT_UNSUCCESSFUL',
        reason: 'Payment receipt record not found',
      };
    }

    const expect: { receiverAccount?: string; receiverName?: string; amount: number } = {
      amount: Number(toDecimal(receiptRecord.expectedAmount).toString()),
    };
    if (receiptRecord.paymentMethod.accountNumber?.trim()) {
      expect.receiverAccount = receiptRecord.paymentMethod.accountNumber.trim();
    }
    if (receiptRecord.paymentMethod.accountName?.trim()) {
      expect.receiverName = receiptRecord.paymentMethod.accountName.trim();
    }

    const webhookUrl = linksEtClient.hasWebhookConfig()
      ? config.linksEt.webhookUrl
      : undefined;

    const result = await linksEtClient.verifyReceipt({
      url: receiptUrl,
      expect,
      waitMs: config.linksEt.waitMs,
      webhookUrl,
      idempotencyKey: `zsalon-receipt-${receiptRecord.id}`,
    });

    if (result.kind === 'QUEUED') {
      const updated = await prisma.paymentReceipt.update({
        where: { id: receiptRecord.id },
        data: {
          linksRequestId: result.queued.requestId,
          verificationMetadata: {
            processingStatus: result.queued.processingStatus,
            queuedAt: new Date().toISOString(),
          } as Prisma.InputJsonValue,
        },
        include: { paymentMethod: { select: { name: true, type: true } } },
      });

      return {
        verificationState: 'VERIFICATION_PENDING',
        receipt: updated,
      };
    }

    if (result.kind === 'UNAVAILABLE') {
      // Do NOT mark payment as failed on temporary outage/timeout.
      const updated = await prisma.paymentReceipt.update({
        where: { id: receiptRecord.id },
        data: {
          verificationMetadata: {
            lastErrorCode: result.errorCode,
            lastErrorMessage: result.message,
            lastAttemptAt: new Date().toISOString(),
          } as Prisma.InputJsonValue,
        },
        include: { paymentMethod: { select: { name: true, type: true } } },
      });

      return {
        verificationState: 'PROVIDER_UNAVAILABLE',
        reason: result.message,
        receipt: updated,
      };
    }

    if (result.kind === 'INVALID') {
      const updated = await prisma.paymentReceipt.update({
        where: { id: receiptRecord.id },
        data: {
          status: PaymentVerificationStatus.REJECTED,
          rejectionReason: result.message,
          verificationMetadata: {
            errorCode: result.errorCode,
            errorMessage: result.message,
            failedAt: new Date().toISOString(),
          } as Prisma.InputJsonValue,
        },
        include: { paymentMethod: { select: { name: true, type: true } } },
      });

      return {
        verificationState: 'PAYMENT_UNSUCCESSFUL',
        reason: result.message,
        receipt: updated,
      };
    }

    // Completed synchronous result (200 or 502 with typo.verification)
    return this.applyEnvelopeResult(receiptRecord.id, result.envelope);
  }

  /**
   * Process an authenticated links.et webhook event idempotently.
   */
  async handleWebhookEvent(event: LinksEtWebhookEvent): Promise<{
    handled: boolean;
    duplicate?: boolean;
    ignored?: boolean;
    outcome?: VerificationState;
  }> {
    if (event.type !== 'verification.completed' && event.type !== 'verification.failed') {
      return { handled: false, ignored: true };
    }

    const requestId = event.data?.requestId;
    if (!requestId) {
      return { handled: false, ignored: true };
    }

    // Duplicate event check (links.et retries at-least-once with same event id).
    const alreadyHandled = await prisma.paymentReceipt.findUnique({
      where: { lastWebhookEventId: event.id },
      select: { id: true },
    });
    if (alreadyHandled) {
      return { handled: true, duplicate: true };
    }

    const receipt = await prisma.paymentReceipt.findUnique({
      where: { linksRequestId: requestId },
      select: { id: true, status: true },
    });

    if (!receipt) {
      return { handled: false, ignored: true };
    }

    // Already finalized (e.g. via synchronous waitMs response or staff review).
    if (
      receipt.status === PaymentVerificationStatus.APPROVED ||
      receipt.status === PaymentVerificationStatus.REJECTED
    ) {
      await prisma.paymentReceipt
        .update({
          where: { id: receipt.id },
          data: { lastWebhookEventId: event.id },
        })
        .catch(() => undefined);
      return { handled: true, duplicate: true };
    }

    const outcome = await this.applyEnvelopeResult(receipt.id, event.data, event.id);
    return { handled: true, outcome: outcome.verificationState };
  }

  /**
   * Evaluate a links.et envelope (from sync response or webhook) and apply the
   * resulting state atomically inside a database transaction.
   */
  async applyEnvelopeResult(
    receiptId: string,
    rawEnvelope: LinksEtEnvelope,
    webhookEventId?: string
  ): Promise<VerificationOutcome> {
    // Handle mistyped telebirr reference per official links.et docs:
    // use `typo.verification` if present and successful.
    const effective: LinksEtEnvelope | null | undefined = rawEnvelope.ok
      ? rawEnvelope
      : rawEnvelope.typo?.verification;

    if (!effective || !effective.ok) {
      const errorMessage =
        typeof rawEnvelope.error === 'string'
          ? rawEnvelope.error
          : rawEnvelope.error?.message || 'Receipt could not be verified';

      const updated = await prisma.paymentReceipt.update({
        where: { id: receiptId },
        data: {
          status: PaymentVerificationStatus.REJECTED,
          rejectionReason: errorMessage,
          ...(webhookEventId ? { lastWebhookEventId: webhookEventId } : {}),
          verificationMetadata: buildMetadata(rawEnvelope, { failureReason: errorMessage }),
        },
        include: { paymentMethod: { select: { name: true, type: true } } },
      });

      return {
        verificationState: 'PAYMENT_UNSUCCESSFUL',
        reason: errorMessage,
        receipt: updated,
      };
    }

    const receiptRecord = await prisma.paymentReceipt.findUnique({
      where: { id: receiptId },
      include: {
        paymentMethod: {
          select: { id: true, name: true, type: true, accountName: true, accountNumber: true },
        },
        business: { select: { id: true, owner_id: true } },
        appointment: {
          select: { id: true, status: true, branchId: true, businessId: true },
        },
      },
    });

    if (!receiptRecord) {
      return {
        verificationState: 'PAYMENT_UNSUCCESSFUL',
        reason: 'Payment receipt record not found',
      };
    }

    const now = new Date();
    const metadata = buildMetadata(effective, {
      originalRequestId: rawEnvelope.requestId ?? null,
    });

    // 1. Validate canonical transaction reference.
    const transactionRef = extractTransactionReference(effective.receipt);
    if (!transactionRef) {
      return this.markForManualReview(
        receiptRecord.id,
        'Verified receipt did not contain a recognizable transaction reference',
        effective.providerKey,
        metadata,
        webhookEventId
      );
    }

    // 2. Validate salon receiving account configuration and receiverCheck.
    const hasExpectedReceiver = Boolean(
      receiptRecord.paymentMethod.accountNumber?.trim() ||
        receiptRecord.paymentMethod.accountName?.trim()
    );
    if (!hasExpectedReceiver) {
      return this.markForManualReview(
        receiptRecord.id,
        'Salon payment method is missing receiver account details for automatic verification',
        effective.providerKey,
        metadata,
        webhookEventId
      );
    }

    if (!effective.receiverCheck || effective.receiverCheck.match !== true) {
      const reason =
        effective.receiverCheck?.match === false
          ? 'Receipt receiver account or name does not match the salon payment account'
          : 'Receiver account could not be automatically verified on this receipt';
      return this.markForManualReview(
        receiptRecord.id,
        reason,
        effective.providerKey,
        metadata,
        webhookEventId
      );
    }

    // 3. Validate exact expected prepayment amount.
    if (
      !effective.amountCheck ||
      effective.amountCheck.match !== true ||
      effective.amountCheck.result !== 'exact' ||
      effective.amountCheck.paid === null
    ) {
      const reason =
        effective.amountCheck?.result === 'under'
          ? `Paid amount (${effective.amountCheck.paid}) is less than expected (${effective.amountCheck.expected})`
          : effective.amountCheck?.result === 'over'
            ? `Paid amount (${effective.amountCheck.paid}) exceeds expected (${effective.amountCheck.expected})`
            : 'Payment amount could not be automatically verified on this receipt';
      return this.markForManualReview(
        receiptRecord.id,
        reason,
        effective.providerKey,
        metadata,
        webhookEventId
      );
    }

    const paidAmount = new Prisma.Decimal(effective.amountCheck.paid.toString());

    // 4. Atomically enforce uniqueness, approve receipt, record PAID payment, and confirm appointment.
    let approvedReceipt: any = null;
    let didConfirm = false;

    try {
      const txResult = await prisma.$transaction(async (tx) => {
        // Re-check duplicate transaction reference inside transaction.
        const existingReceiptWithRef = await tx.paymentReceipt.findFirst({
          where: {
            verifiedTransactionRef: transactionRef,
            id: { not: receiptRecord.id },
          },
          select: { id: true },
        });
        if (existingReceiptWithRef) {
          return { duplicate: true as const };
        }

        const existingPaymentWithRef = await tx.appointmentPayment.findFirst({
          where: {
            reference: transactionRef,
            status: 'PAID',
          },
          select: { id: true },
        });
        if (existingPaymentWithRef) {
          return { duplicate: true as const };
        }

        // Claim the receipt atomically so concurrent webhooks/requests cannot double-approve.
        const claimed = await tx.paymentReceipt.updateMany({
          where: {
            id: receiptRecord.id,
            status: {
              in: [PaymentVerificationStatus.PENDING, PaymentVerificationStatus.MANUAL_REVIEW],
            },
          },
          data: {
            status: PaymentVerificationStatus.APPROVED,
            submittedAmount: paidAmount,
            linksProviderKey: effective.providerKey ?? null,
            verifiedTransactionRef: transactionRef,
            verifiedAt: now,
            reviewedAt: now,
            rejectionReason: null,
            ...(webhookEventId ? { lastWebhookEventId: webhookEventId } : {}),
            verificationMetadata: metadata,
          },
        });

        if (claimed.count !== 1) {
          return { alreadyProcessed: true as const };
        }

        const freshAppointment = await tx.appointment.findUnique({
          where: { id: receiptRecord.appointmentId },
          select: { id: true, status: true, branchId: true, businessId: true },
        });

        if (
          !freshAppointment ||
          ['CANCELLED', 'EXPIRED', 'COMPLETED', 'NO_SHOW'].includes(freshAppointment.status)
        ) {
          // Receipt verified but appointment is no longer confirmable -> require manual review.
          const reviewed = await tx.paymentReceipt.update({
            where: { id: receiptRecord.id },
            data: {
              status: PaymentVerificationStatus.MANUAL_REVIEW,
              rejectionReason: `Payment verified, but appointment is in ${freshAppointment?.status ?? 'UNKNOWN'} status`,
            },
            include: { paymentMethod: { select: { name: true, type: true } } },
          });
          return { manualReview: true as const, receipt: reviewed };
        }

        const updatedReceipt = await tx.paymentReceipt.findUnique({
          where: { id: receiptRecord.id },
          include: { paymentMethod: { select: { name: true, type: true } } },
        });

        // Create verified AppointmentPayment (uses salon owner as system recorder to preserve FK).
        await tx.appointmentPayment.create({
          data: {
            appointmentId: freshAppointment.id,
            businessId: freshAppointment.businessId,
            branchId: freshAppointment.branchId,
            paymentMethodId: receiptRecord.paymentMethodId,
            amount: paidAmount,
            status: 'PAID',
            reference: transactionRef,
            notes: `Automatically verified via links.et (${effective.providerKey ?? 'unknown'})`,
            recordedById: receiptRecord.business.owner_id,
          },
        });

        const shouldConfirm = freshAppointment.status === AppointmentStatus.PENDING;
        if (shouldConfirm) {
          await tx.appointment.update({
            where: { id: freshAppointment.id },
            data: {
              status: AppointmentStatus.CONFIRMED,
              confirmedAt: now,
            },
          });

          await tx.appointmentStatusHistory.create({
            data: {
              appointmentId: freshAppointment.id,
              statusFrom: freshAppointment.status,
              statusTo: AppointmentStatus.CONFIRMED,
              actorId: null,
              actorType: AppointmentActorType.SYSTEM,
              reason: 'Payment receipt automatically verified via links.et — appointment confirmed',
            },
          });

          await appointmentReminderService.scheduleForAppointment(tx, freshAppointment.id, {
            reason: 'Prepayment verified via links.et',
          });
        }

        await auditLogService.createAuditLog(
          {
            businessId: freshAppointment.businessId,
            actorId: null,
            action: 'PAYMENT_RECEIPT_AUTO_APPROVED',
            entityType: 'PaymentReceipt',
            entityId: receiptRecord.id,
            newValues: {
              appointmentId: freshAppointment.id,
              verifiedTransactionRef: transactionRef,
              providerKey: effective.providerKey ?? null,
              verifiedAmount: paidAmount.toString(),
              newAppointmentStatus: shouldConfirm
                ? AppointmentStatus.CONFIRMED
                : freshAppointment.status,
            },
          },
          tx
        );

        return {
          approved: true as const,
          receipt: updatedReceipt,
          didConfirm: shouldConfirm,
        };
      });

      if ('duplicate' in txResult) {
        return this.rejectDuplicateReceipt(
          receiptRecord.id,
          effective.providerKey,
          metadata,
          webhookEventId
        );
      }

      if ('manualReview' in txResult) {
        return {
          verificationState: 'REQUIRES_REVIEW',
          reason: txResult.receipt?.rejectionReason ?? undefined,
          receipt: txResult.receipt,
        };
      }

      if ('alreadyProcessed' in txResult) {
        const current = await prisma.paymentReceipt.findUnique({
          where: { id: receiptRecord.id },
          include: { paymentMethod: { select: { name: true, type: true } } },
        });
        return {
          verificationState:
            current?.status === PaymentVerificationStatus.APPROVED
              ? 'PAYMENT_SUCCESSFUL'
              : 'REQUIRES_REVIEW',
          receipt: current,
        };
      }

      approvedReceipt = txResult.receipt;
      didConfirm = txResult.didConfirm;
    } catch (error) {
      // Unique constraint violation on `verifiedTransactionRef` during concurrent race.
      if (isUniqueViolation(error)) {
        return this.rejectDuplicateReceipt(
          receiptRecord.id,
          effective.providerKey,
          metadata,
          webhookEventId
        );
      }
      throw error;
    }

    // Post-commit confirmation notification: strictly best-effort and MUST NOT
    // block, fail, or roll back payment verification.
    if (didConfirm) {
      void this.dispatchConfirmationNotification(receiptRecord.appointmentId);
    }

    return {
      verificationState: 'PAYMENT_SUCCESSFUL',
      receipt: approvedReceipt,
    };
  }

  private async rejectDuplicateReceipt(
    receiptId: string,
    providerKey: string | undefined,
    metadata: Prisma.InputJsonValue,
    webhookEventId?: string
  ): Promise<VerificationOutcome> {
    const reason = 'This transaction receipt has already been used for another appointment';
    const updated = await prisma.paymentReceipt.update({
      where: { id: receiptId },
      data: {
        status: PaymentVerificationStatus.REJECTED,
        linksProviderKey: providerKey ?? null,
        rejectionReason: reason,
        ...(webhookEventId ? { lastWebhookEventId: webhookEventId } : {}),
        verificationMetadata: metadata,
      },
      include: { paymentMethod: { select: { name: true, type: true } } },
    });

    return {
      verificationState: 'PAYMENT_UNSUCCESSFUL',
      reason,
      receipt: updated,
    };
  }

  private async markForManualReview(
    receiptId: string,
    reason: string,
    providerKey: string | undefined,
    metadata: Prisma.InputJsonValue,
    webhookEventId?: string
  ): Promise<VerificationOutcome> {
    const updated = await prisma.paymentReceipt.update({
      where: { id: receiptId },
      data: {
        status: PaymentVerificationStatus.MANUAL_REVIEW,
        linksProviderKey: providerKey ?? null,
        rejectionReason: reason,
        ...(webhookEventId ? { lastWebhookEventId: webhookEventId } : {}),
        verificationMetadata: metadata,
      },
      include: { paymentMethod: { select: { name: true, type: true } } },
    });

    return {
      verificationState: 'REQUIRES_REVIEW',
      reason,
      receipt: updated,
    };
  }

  private async dispatchConfirmationNotification(appointmentId: string): Promise<void> {
    try {
      const { customerConfirmationService } = await import(
        '../../appointment/services/customer-confirmation.service'
      );
      const sent = await customerConfirmationService
        .dispatchBookingNotification(appointmentId)
        .catch(() => null);

      if (!sent) {
        const { telegramNotificationService } = await import(
          '../../telegram/services/telegram-notification.service'
        );
        await telegramNotificationService
          .notifyAppointmentConfirmed(appointmentId)
          .catch(() => undefined);
      }
    } catch {
      // Never fail verification due to notification delivery errors.
    }
  }
}

export const paymentVerificationService = new PaymentVerificationService();
