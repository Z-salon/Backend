import { prisma } from '../../../libs/prisma';
import { formatAppointmentDateTime } from '../telegram.utils';
import { notificationRecipientService } from './notification-recipient.service';
import {
  telegramDeliveryService,
  type TelegramDeliveryResult,
} from './telegram-delivery.service';

export interface NotificationDispatchSummary {
  customerResults: TelegramDeliveryResult[];
  staffResults: TelegramDeliveryResult[];
  adminResults: TelegramDeliveryResult[];
}

export class PermanentNotificationError extends Error {
  public readonly permanent = true;

  constructor(message: string) {
    super(message);
    this.name = 'PermanentNotificationError';
  }
}

export class TransientNotificationError extends Error {
  public readonly permanent = false;

  constructor(message: string) {
    super(message);
    this.name = 'TransientNotificationError';
  }
}

/**
 * Centralized Z-Salon Telegram notification service.
 *
 * Replaces all SMS notification helpers while keeping message formatting,
 * recipient resolution, and delivery cleanly separated. All callers are
 * best-effort except reminder delivery, which surfaces transient/permanent
 * outcomes to the existing reminder worker for retry tracking.
 */
export class TelegramNotificationService {
  private async loadAppointmentContext(appointmentId: string) {
    return prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: {
        id: true,
        businessId: true,
        branchId: true,
        customerId: true,
        scheduledStart: true,
        scheduledEnd: true,
        branch: { select: { name: true, timezone: true } },
        business: { select: { name: true } },
        service: { select: { name: true } },
        customer: { select: { firstName: true, lastName: true } },
      },
    });
  }

  private customerLabel(customer: { firstName: string; lastName: string } | null): string {
    if (!customer) return 'Customer';
    return `${customer.firstName} ${customer.lastName}`.trim() || 'Customer';
  }

  /**
   * Notify customer (and assigned staff + salon admins) that an appointment is
   * confirmed without a self-service acknowledgement link.
   */
  async notifyAppointmentConfirmed(appointmentId: string): Promise<NotificationDispatchSummary> {
    const appt = await this.loadAppointmentContext(appointmentId);
    if (!appt) {
      return { customerResults: [], staffResults: [], adminResults: [] };
    }

    const branchName = appt.branch.name || appt.business.name;
    const when = formatAppointmentDateTime(appt.scheduledStart, appt.branch.timezone);
    const serviceName = appt.service?.name || 'Appointment';
    const customerName = this.customerLabel(appt.customer);

    const recipients = await notificationRecipientService.resolveAppointmentRecipients({
      appointmentId: appt.id,
      businessId: appt.businessId,
      branchId: appt.branchId,
      customerId: appt.customerId,
      includeStaff: true,
      includeAdmins: true,
    });

    const customerMessage =
      `${branchName}: Your appointment for ${serviceName} on ${when} is confirmed.`;
    const staffMessage =
      `${branchName}: New confirmed appointment assigned to you — ${serviceName} with ${customerName} on ${when}.`;
    const adminMessage =
      `${branchName}: New confirmed appointment — ${serviceName} for ${customerName} on ${when}.`;

    const [customerResults, staffResults, adminResults] = await Promise.all([
      telegramDeliveryService.sendToUsers(recipients.customerUserIds, customerMessage),
      telegramDeliveryService.sendToUsers(recipients.staffUserIds, staffMessage),
      telegramDeliveryService.sendToUsers(recipients.adminUserIds, adminMessage),
    ]);

    return { customerResults, staffResults, adminResults };
  }

  /**
   * Notify customer (and assigned staff + salon admins) that a new appointment
   * request is awaiting staff approval or prepayment verification.
   */
  async notifyPendingApproval(
    appointmentId: string,
    appointmentUrl: string
  ): Promise<NotificationDispatchSummary> {
    const appt = await this.loadAppointmentContext(appointmentId);
    if (!appt) {
      return { customerResults: [], staffResults: [], adminResults: [] };
    }

    const branchName = appt.branch.name || appt.business.name;
    const when = formatAppointmentDateTime(appt.scheduledStart, appt.branch.timezone);
    const serviceName = appt.service?.name || 'Appointment';
    const customerName = this.customerLabel(appt.customer);

    const recipients = await notificationRecipientService.resolveAppointmentRecipients({
      appointmentId: appt.id,
      businessId: appt.businessId,
      branchId: appt.branchId,
      customerId: appt.customerId,
      includeStaff: true,
      includeAdmins: true,
    });

    const customerMessage =
      `${branchName}: We received your appointment request for ${when}. It is awaiting confirmation. View details: ${appointmentUrl}`;
    const staffMessage =
      `${branchName}: Pending appointment request assigned to you — ${serviceName} with ${customerName} on ${when}.`;
    const adminMessage =
      `${branchName}: New appointment request awaiting confirmation — ${serviceName} for ${customerName} on ${when}.`;

    const [customerResults, staffResults, adminResults] = await Promise.all([
      telegramDeliveryService.sendToUsers(recipients.customerUserIds, customerMessage),
      telegramDeliveryService.sendToUsers(recipients.staffUserIds, staffMessage),
      telegramDeliveryService.sendToUsers(recipients.adminUserIds, adminMessage),
    ]);

    return { customerResults, staffResults, adminResults };
  }

  /**
   * Notify customer (and assigned staff + salon admins) after approval or
   * prepayment confirmation, including the customer self-service link.
   */
  async notifyApprovalConfirmed(
    appointmentId: string,
    appointmentUrl: string
  ): Promise<NotificationDispatchSummary> {
    const appt = await this.loadAppointmentContext(appointmentId);
    if (!appt) {
      return { customerResults: [], staffResults: [], adminResults: [] };
    }

    const branchName = appt.branch.name || appt.business.name;
    const when = formatAppointmentDateTime(appt.scheduledStart, appt.branch.timezone);
    const serviceName = appt.service?.name || 'Appointment';
    const customerName = this.customerLabel(appt.customer);

    const recipients = await notificationRecipientService.resolveAppointmentRecipients({
      appointmentId: appt.id,
      businessId: appt.businessId,
      branchId: appt.branchId,
      customerId: appt.customerId,
      includeStaff: true,
      includeAdmins: true,
    });

    const customerMessage =
      `${branchName}: Your appointment on ${when} is confirmed. View, reschedule or cancel: ${appointmentUrl}`;
    const staffMessage =
      `${branchName}: Confirmed appointment assigned to you — ${serviceName} with ${customerName} on ${when}.`;
    const adminMessage =
      `${branchName}: Appointment confirmed — ${serviceName} for ${customerName} on ${when}.`;

    const [customerResults, staffResults, adminResults] = await Promise.all([
      telegramDeliveryService.sendToUsers(recipients.customerUserIds, customerMessage),
      telegramDeliveryService.sendToUsers(recipients.staffUserIds, staffMessage),
      telegramDeliveryService.sendToUsers(recipients.adminUserIds, adminMessage),
    ]);

    return { customerResults, staffResults, adminResults };
  }

  /**
   * Notify customer (and assigned staff + salon admins) when a customer cancels
   * an appointment via authenticated endpoint or public self-service link.
   */
  async notifyAppointmentCancelledByCustomer(
    appointmentId: string,
    reason?: string
  ): Promise<NotificationDispatchSummary> {
    const appt = await this.loadAppointmentContext(appointmentId);
    if (!appt) {
      return { customerResults: [], staffResults: [], adminResults: [] };
    }

    const branchName = appt.branch.name || appt.business.name;
    const when = formatAppointmentDateTime(appt.scheduledStart, appt.branch.timezone);
    const serviceName = appt.service?.name || 'Appointment';
    const customerName = this.customerLabel(appt.customer);
    const reasonSuffix = reason ? ` Reason: ${reason}` : '';

    const recipients = await notificationRecipientService.resolveAppointmentRecipients({
      appointmentId: appt.id,
      businessId: appt.businessId,
      branchId: appt.branchId,
      customerId: appt.customerId,
      includeStaff: true,
      includeAdmins: true,
    });

    const customerMessage =
      `${branchName}: Your appointment on ${when} has been cancelled.${reasonSuffix}`;
    const staffMessage =
      `${branchName}: Appointment cancelled by customer — ${serviceName} with ${customerName} on ${when}.${reasonSuffix}`;
    const adminMessage =
      `${branchName}: Appointment cancelled by customer — ${serviceName} for ${customerName} on ${when}.${reasonSuffix}`;

    const [customerResults, staffResults, adminResults] = await Promise.all([
      telegramDeliveryService.sendToUsers(recipients.customerUserIds, customerMessage),
      telegramDeliveryService.sendToUsers(recipients.staffUserIds, staffMessage),
      telegramDeliveryService.sendToUsers(recipients.adminUserIds, adminMessage),
    ]);

    return { customerResults, staffResults, adminResults };
  }

  /**
   * Customer-only acknowledgement reminder used by the existing durable
   * reminder worker (`src/workers/reminder-worker.ts`).
   *
   * Returns `{ delivered: false, reason }` when no user has a connected Telegram
   * account (permanent, no retry). Throws `PermanentNotificationError` or
   * `TransientNotificationError` when delivery to a connected recipient fails
   * so the worker records delivery attempts and retries transient errors.
   */
  async sendAcknowledgementReminder(params: {
    customerId: string;
    appointmentUrl: string;
    scheduledStart: Date;
    timezone: string;
    branchName: string;
    stage: 'FIRST' | 'SECOND';
  }): Promise<
    | { delivered: true; messageId: string | null }
    | { delivered: false; reason: 'NO_TELEGRAM_CONNECTION' }
  > {
    const customerUserIds = await notificationRecipientService.resolveCustomerUserIds(
      params.customerId
    );
    if (customerUserIds.length === 0) {
      return { delivered: false, reason: 'NO_TELEGRAM_CONNECTION' };
    }

    const when = formatAppointmentDateTime(params.scheduledStart, params.timezone);
    const lead = params.stage === 'FIRST' ? 'tomorrow' : 'soon';
    const message =
      `${params.branchName}: Reminder - your appointment is ${lead} on ${when}. Please confirm: ${params.appointmentUrl}`;

    const results = await telegramDeliveryService.sendToUsers(customerUserIds, message);
    const delivered = results.find((r) => r.delivered);
    if (delivered) {
      return { delivered: true, messageId: delivered.messageId };
    }

    const hasConnectedAttempt = results.some((r) => !r.skipped);
    if (!hasConnectedAttempt) {
      return { delivered: false, reason: 'NO_TELEGRAM_CONNECTION' };
    }

    const transientFailure = results.find((r) => !r.skipped && !r.permanent);
    if (transientFailure) {
      throw new TransientNotificationError(
        transientFailure.errorMessage || 'Temporary Telegram delivery failure'
      );
    }

    const permanentFailure = results.find((r) => !r.skipped && r.permanent);
    throw new PermanentNotificationError(
      permanentFailure?.errorMessage || 'Permanent Telegram delivery failure'
    );
  }

  /**
   * Customer-only refund approval notification.
   */
  async notifyRefundApproved(params: {
    customerId: string;
    amount: string | number;
    scheduledStart: Date;
    timezone?: string;
  }): Promise<TelegramDeliveryResult[]> {
    const customerUserIds = await notificationRecipientService.resolveCustomerUserIds(
      params.customerId
    );
    if (customerUserIds.length === 0) return [];

    const when = params.timezone
      ? formatAppointmentDateTime(params.scheduledStart, params.timezone)
      : params.scheduledStart.toLocaleString();
    const message =
      `Your refund of ${params.amount} for the appointment on ${when} has been approved. You will receive it shortly.`;

    return telegramDeliveryService.sendToUsers(customerUserIds, message);
  }

  /**
   * Customer-only refund rejection notification.
   */
  async notifyRefundRejected(params: {
    customerId: string;
    scheduledStart: Date;
    rejectionReason?: string;
    timezone?: string;
  }): Promise<TelegramDeliveryResult[]> {
    const customerUserIds = await notificationRecipientService.resolveCustomerUserIds(
      params.customerId
    );
    if (customerUserIds.length === 0) return [];

    const when = params.timezone
      ? formatAppointmentDateTime(params.scheduledStart, params.timezone)
      : params.scheduledStart.toLocaleString();
    const message =
      `Your refund request for the appointment on ${when} has been rejected.${
        params.rejectionReason ? ` Reason: ${params.rejectionReason}` : ''
      }`;

    return telegramDeliveryService.sendToUsers(customerUserIds, message);
  }

  /**
   * Customer-only post-appointment feedback request notification.
   */
  async notifyFeedbackRequest(params: {
    customerId: string;
    feedbackUrl: string;
  }): Promise<TelegramDeliveryResult[]> {
    const customerUserIds = await notificationRecipientService.resolveCustomerUserIds(
      params.customerId
    );
    if (customerUserIds.length === 0) return [];

    const message =
      `Thank you for visiting us! We'd love to hear your feedback: ${params.feedbackUrl}`;

    return telegramDeliveryService.sendToUsers(customerUserIds, message);
  }

  /**
   * Deliver an authentication OTP via Telegram to an active user's connected
   * Telegram account. Prefers explicit `userId` (needed for PHONE_CHANGE where
   * `phone` is the new unlinked number), falling back to `User.phone` lookup.
   *
   * Never falls back to SMS and never logs the OTP code.
   */
  async sendOtp(params: {
    phone: string;
    otp: string;
    purpose: string;
    expiresInMinutes: number;
    userId?: string;
  }): Promise<TelegramDeliveryResult | null> {
    let targetUserId = params.userId ?? null;

    if (!targetUserId) {
      const user = await prisma.user.findUnique({
        where: { phone: params.phone },
        select: { id: true, status: true },
      });
      if (!user || user.status !== 'ACTIVE') {
        return null;
      }
      targetUserId = user.id;
    }

    const message =
      `Your Z-Salon verification code is: ${params.otp}\n` +
      `Purpose: ${params.purpose.replace(/_/g, ' ').toLowerCase()}\n` +
      `This code expires in ${params.expiresInMinutes} minutes. Do not share it with anyone.`;

    return telegramDeliveryService.sendToUser(targetUserId, message);
  }
}

export const telegramNotificationService = new TelegramNotificationService();
