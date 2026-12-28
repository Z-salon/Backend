import { prisma } from '../src/libs/prisma';
import { config } from '../src/config/env';
import { ApiError, ErrorCodes } from '../src/utils/api-error';
import { buildConfirmationUrl, formatAppointmentDateTime } from '../src/modules/telegram/telegram.utils';
import { telegramBotService } from '../src/modules/telegram/services/telegram-bot.service';
import { telegramDeliveryService } from '../src/modules/telegram/services/telegram-delivery.service';
import { notificationRecipientService } from '../src/modules/telegram/services/notification-recipient.service';
import {
  PermanentNotificationError,
  telegramNotificationService,
  TransientNotificationError,
} from '../src/modules/telegram/services/telegram-notification.service';

let testCount = 0;
let passCount = 0;

function assert(condition: boolean, description: string) {
  testCount++;
  if (condition) {
    console.log(`  ✓ ${testCount}: ${description}`);
    passCount++;
  } else {
    console.error(`  ✗ FAIL ${testCount}: ${description}`);
    throw new Error(`Test failed: ${description}`);
  }
}

async function assertThrows(
  fn: () => Promise<any>,
  description: string,
  check?: (err: unknown) => boolean
) {
  testCount++;
  try {
    await fn();
    console.error(`  ✗ FAIL ${testCount}: ${description} — expected error but got none`);
    throw new Error(`Test failed: ${description}`);
  } catch (err: any) {
    if (err?.message?.startsWith('Test failed:')) throw err;
    if (check && !check(err)) {
      console.error(`  ✗ FAIL ${testCount}: ${description} — unexpected error: ${err?.message}`);
      throw new Error(`Test failed: ${description}`);
    }
    console.log(`  ✓ ${testCount}: ${description}`);
    passCount++;
  }
}

/**
 * In-memory stub dataset for deterministic, zero-network verification of
 * recipient resolution, salon/branch boundary isolation, deduplication,
 * blocked/disconnected handling, and all notification event templates.
 */
interface MockState {
  users: Record<string, { id: string; phone: string; status: 'ACTIVE' | 'SUSPENDED' }>;
  connections: Record<
    string,
    { id: string; userId: string; telegramChatId: string; status: 'CONNECTED' | 'DISCONNECTED'; disconnectedAt: Date | null }
  >;
  businesses: Record<string, { id: string; name: string; status: 'ACTIVE' | 'SUSPENDED'; owner_id: string }>;
  members: Array<{
    businessId: string;
    userId: string;
    status: 'ACTIVE' | 'SUSPENDED';
    roles: Array<{ isActive: boolean; systemKey: string; scopeType: 'BUSINESS' | 'BRANCH'; branchIds: string[] }>;
  }>;
  customerPhones: Array<{ customerId: string; phone: string; normalizedPhone: string }>;
  appointmentStaff: Array<{ appointmentId: string; staffStatus: 'ACTIVE' | 'INACTIVE'; userId: string | null }>;
  appointments: Record<string, any>;
}

function createBaseState(): MockState {
  return {
    users: {
      'cust-u': { id: 'cust-u', phone: '+251911000001', status: 'ACTIVE' },
      'cust-unlinked': { id: 'cust-unlinked', phone: '+251911000009', status: 'ACTIVE' },
      'staff-u': { id: 'staff-u', phone: '+251911000002', status: 'ACTIVE' },
      'owner-a': { id: 'owner-a', phone: '+251911000003', status: 'ACTIVE' },
      'admin-a-branch1': { id: 'admin-a-branch1', phone: '+251911000004', status: 'ACTIVE' },
      'admin-a-branch2': { id: 'admin-a-branch2', phone: '+251911000005', status: 'ACTIVE' },
      'admin-b': { id: 'admin-b', phone: '+251911000006', status: 'ACTIVE' },
      'owner-disc': { id: 'owner-disc', phone: '+251911000007', status: 'ACTIVE' },
      'owner-susp': { id: 'owner-susp', phone: '+251911000008', status: 'SUSPENDED' },
    },
    connections: {
      'cust-u': { id: 'c-1', userId: 'cust-u', telegramChatId: '1001', status: 'CONNECTED', disconnectedAt: null },
      'staff-u': { id: 'c-2', userId: 'staff-u', telegramChatId: '1002', status: 'CONNECTED', disconnectedAt: null },
      'owner-a': { id: 'c-3', userId: 'owner-a', telegramChatId: '1003', status: 'CONNECTED', disconnectedAt: null },
      'admin-a-branch1': { id: 'c-4', userId: 'admin-a-branch1', telegramChatId: '1004', status: 'CONNECTED', disconnectedAt: null },
      'admin-a-branch2': { id: 'c-5', userId: 'admin-a-branch2', telegramChatId: '1005', status: 'CONNECTED', disconnectedAt: null },
      'admin-b': { id: 'c-6', userId: 'admin-b', telegramChatId: '1006', status: 'CONNECTED', disconnectedAt: null },
      'owner-disc': { id: 'c-7', userId: 'owner-disc', telegramChatId: '1007', status: 'DISCONNECTED', disconnectedAt: new Date() },
      'owner-susp': { id: 'c-8', userId: 'owner-susp', telegramChatId: '1008', status: 'CONNECTED', disconnectedAt: null },
    },
    businesses: {
      'biz-a': { id: 'biz-a', name: 'Salon A', status: 'ACTIVE', owner_id: 'owner-a' },
      'biz-b': { id: 'biz-b', name: 'Salon B', status: 'ACTIVE', owner_id: 'admin-b' },
    },
    members: [
      {
        businessId: 'biz-a',
        userId: 'admin-a-branch1',
        status: 'ACTIVE',
        roles: [{ isActive: true, systemKey: 'ADMIN', scopeType: 'BRANCH', branchIds: ['br-a1'] }],
      },
      {
        businessId: 'biz-a',
        userId: 'admin-a-branch2',
        status: 'ACTIVE',
        roles: [{ isActive: true, systemKey: 'ADMIN', scopeType: 'BRANCH', branchIds: ['br-a2'] }],
      },
      {
        businessId: 'biz-a',
        userId: 'owner-disc',
        status: 'ACTIVE',
        roles: [{ isActive: true, systemKey: 'ADMIN', scopeType: 'BUSINESS', branchIds: [] }],
      },
      {
        businessId: 'biz-a',
        userId: 'owner-susp',
        status: 'ACTIVE',
        roles: [{ isActive: true, systemKey: 'ADMIN', scopeType: 'BUSINESS', branchIds: [] }],
      },
      {
        businessId: 'biz-b',
        userId: 'admin-b',
        status: 'ACTIVE',
        roles: [{ isActive: true, systemKey: 'OWNER', scopeType: 'BUSINESS', branchIds: [] }],
      },
    ],
    customerPhones: [
      { customerId: 'cust-1', phone: '+251911000001', normalizedPhone: '+251911000001' },
      { customerId: 'cust-unlinked', phone: '+251911000009', normalizedPhone: '+251911000009' },
    ],
    appointmentStaff: [
      { appointmentId: 'appt-1', staffStatus: 'ACTIVE', userId: 'staff-u' },
    ],
    appointments: {
      'appt-1': {
        id: 'appt-1',
        businessId: 'biz-a',
        branchId: 'br-a1',
        customerId: 'cust-1',
        scheduledStart: new Date('2026-12-30T10:00:00Z'),
        scheduledEnd: new Date('2026-12-30T11:00:00Z'),
        branch: { name: 'Bole Branch', timezone: 'Africa/Addis_Ababa' },
        business: { name: 'Salon A' },
        service: { name: 'Haircut' },
        customer: { firstName: 'Sara', lastName: 'T.' },
      },
    },
  };
}

function installPrismaStubs(state: MockState) {
  const originals = {
    userFindMany: prisma.user.findMany,
    userFindUnique: prisma.user.findUnique,
    customerPhoneFindMany: prisma.customerPhone.findMany,
    appointmentStaffFindMany: prisma.appointmentStaff.findMany,
    businessFindUnique: prisma.business.findUnique,
    businessMemberFindMany: prisma.businessMember.findMany,
    appointmentFindUnique: prisma.appointment.findUnique,
    telegramConnectionFindUnique: prisma.telegramConnection.findUnique,
    telegramConnectionUpdateMany: prisma.telegramConnection.updateMany,
  };

  (prisma.customerPhone as any).findMany = async ({ where }: any) =>
    state.customerPhones.filter((p) => p.customerId === where.customerId);

  (prisma.user as any).findMany = async ({ where }: any) =>
    Object.values(state.users).filter(
      (u) => where.phone.in.includes(u.phone) && (!where.status || u.status === where.status)
    );

  (prisma.user as any).findUnique = async ({ where }: any) => {
    if (where.id) return state.users[where.id] ?? null;
    if (where.phone) {
      return Object.values(state.users).find((u) => u.phone === where.phone) ?? null;
    }
    return null;
  };

  (prisma.appointmentStaff as any).findMany = async ({ where }: any) =>
    state.appointmentStaff
      .filter((a) => a.appointmentId === where.appointmentId)
      .map((a) => ({
        staff: {
          status: a.staffStatus,
          userId: a.userId,
          user: a.userId ? { status: state.users[a.userId]?.status } : null,
        },
      }));

  (prisma.business as any).findUnique = async ({ where }: any) => {
    const biz = state.businesses[where.id];
    if (!biz) return null;
    return {
      ...biz,
      user: { status: state.users[biz.owner_id]?.status },
    };
  };

  (prisma.businessMember as any).findMany = async ({ where }: any) =>
    state.members
      .filter((m) => {
        if (m.businessId !== where.businessId || m.status !== 'ACTIVE') return false;
        if (state.users[m.userId]?.status !== 'ACTIVE') return false;
        const roleFilter = where.userRoles?.some;
        if (!roleFilter) return true;
        const allowedKeys: string[] = roleFilter.role?.systemKey?.in ?? [];
        const branchFilter = roleFilter.OR?.[1]?.branches?.some?.branchId;
        return m.roles.some(
          (r) =>
            r.isActive &&
            allowedKeys.includes(r.systemKey) &&
            (r.scopeType === 'BUSINESS' || (r.scopeType === 'BRANCH' && r.branchIds.includes(branchFilter)))
        );
      })
      .map((m) => ({ userId: m.userId }));

  (prisma.appointment as any).findUnique = async ({ where }: any) =>
    state.appointments[where.id] ?? null;

  (prisma.telegramConnection as any).findUnique = async ({ where }: any) => {
    const conn = state.connections[where.userId];
    if (!conn) return null;
    return {
      ...conn,
      user: { status: state.users[conn.userId]?.status },
    };
  };

  (prisma.telegramConnection as any).updateMany = async ({ where, data }: any) => {
    let count = 0;
    for (const conn of Object.values(state.connections)) {
      if (conn.id === where.id && (!where.status || conn.status === where.status)) {
        Object.assign(conn, data);
        count++;
      }
    }
    return { count };
  };

  return () => {
    (prisma.user as any).findMany = originals.userFindMany;
    (prisma.user as any).findUnique = originals.userFindUnique;
    (prisma.customerPhone as any).findMany = originals.customerPhoneFindMany;
    (prisma.appointmentStaff as any).findMany = originals.appointmentStaffFindMany;
    (prisma.business as any).findUnique = originals.businessFindUnique;
    (prisma.businessMember as any).findMany = originals.businessMemberFindMany;
    (prisma.appointment as any).findUnique = originals.appointmentFindUnique;
    (prisma.telegramConnection as any).findUnique = originals.telegramConnectionFindUnique;
    (prisma.telegramConnection as any).updateMany = originals.telegramConnectionUpdateMany;
  };
}

async function runTests() {
  const state = createBaseState();
  const restorePrisma = installPrismaStubs(state);
  const origBotToken = config.telegram.botToken;
  const origSendMessage = telegramBotService.sendMessage.bind(telegramBotService);

  const sent: Array<{ chatId: string; text: string }> = [];
  let sendBehavior: (chatId: string, text: string) => Promise<{ messageId: string | null }> = async (
    chatId,
    text
  ) => {
    sent.push({ chatId, text });
    return { messageId: `msg-${sent.length}` };
  };

  config.telegram.botToken = 'mock-token-for-tests';
  telegramBotService.sendMessage = async (chatId, text) => sendBehavior(chatId, text);

  try {
    console.log('\n[Telegram Utility & Formatting Tests]');
    assert(
      buildConfirmationUrl('https://zsalon.example/', 'tok123') ===
        'https://zsalon.example/appointments/confirm/tok123',
      'buildConfirmationUrl trims trailing slash and preserves confirmation path'
    );
    const formatted = formatAppointmentDateTime(new Date('2026-12-30T10:00:00Z'), 'Africa/Addis_Ababa');
    assert(formatted.includes('01:00 PM'), 'formatAppointmentDateTime converts UTC to branch timezone');

    console.log('\n[Recipient Resolution & Tenant Isolation Tests]');
    const recipients = await notificationRecipientService.resolveAppointmentRecipients({
      appointmentId: 'appt-1',
      businessId: 'biz-a',
      branchId: 'br-a1',
      customerId: 'cust-1',
      includeStaff: true,
      includeAdmins: true,
    });
    assert(
      recipients.customerUserIds.length === 1 && recipients.customerUserIds[0] === 'cust-u',
      'resolves customer user via CustomerPhone -> User.phone'
    );
    assert(
      recipients.staffUserIds.length === 1 && recipients.staffUserIds[0] === 'staff-u',
      'resolves assigned active staff user via AppointmentStaff'
    );
    assert(
      recipients.adminUserIds.includes('owner-a') &&
        recipients.adminUserIds.includes('admin-a-branch1'),
      'resolves business owner and matching branch admin'
    );
    assert(
      !recipients.adminUserIds.includes('admin-a-branch2'),
      'excludes admin scoped to a different branch'
    );
    assert(
      !recipients.adminUserIds.includes('admin-b'),
      'excludes owner/admin belonging to another salon (tenant isolation)'
    );
    assert(
      !recipients.adminUserIds.includes('owner-susp'),
      'excludes suspended admin user'
    );

    console.log('\n[Deduplication Tests]');
    // Owner is ALSO assigned staff on appt-1 -> must receive ONLY 1 message (staff role), not admin too
    state.appointmentStaff.push({ appointmentId: 'appt-1', staffStatus: 'ACTIVE', userId: 'owner-a' });
    const dedupRecipients = await notificationRecipientService.resolveAppointmentRecipients({
      appointmentId: 'appt-1',
      businessId: 'biz-a',
      branchId: 'br-a1',
      customerId: 'cust-1',
      includeStaff: true,
      includeAdmins: true,
    });
    assert(
      dedupRecipients.staffUserIds.includes('owner-a') &&
        !dedupRecipients.adminUserIds.includes('owner-a'),
      'deduplicates user who qualifies as both assigned staff and owner'
    );
    state.appointmentStaff.pop();

    sent.length = 0;
    await telegramDeliveryService.sendToUsers(['cust-u', 'cust-u', 'cust-u'], 'Dedup test');
    assert(sent.length === 1, 'sendToUsers sends only one message for duplicate userIds');

    console.log('\n[Event Notification & Delivery Tests]');
    sent.length = 0;
    const confirmedSummary = await telegramNotificationService.notifyAppointmentConfirmed('appt-1');
    assert(
      confirmedSummary.customerResults.some((r) => r.delivered) &&
        sent.some((m) => m.chatId === '1001' && m.text.includes('Haircut') && m.text.includes('confirmed')),
      'customer receives confirmed appointment Telegram notification'
    );
    assert(
      sent.some((m) => m.chatId === '1002' && m.text.includes('assigned to you')),
      'assigned staff receives confirmed appointment notification'
    );
    assert(
      sent.some((m) => m.chatId === '1003') && sent.some((m) => m.chatId === '1004'),
      'salon owner and branch admin receive confirmed appointment notification'
    );
    assert(
      !sent.some((m) => m.chatId === '1005') && !sent.some((m) => m.chatId === '1006'),
      'other branch admin and other salon admin never receive notification'
    );
    assert(
      !sent.some((m) => m.chatId === '1007') && !sent.some((m) => m.chatId === '1008'),
      'disconnected connection and suspended user are skipped'
    );

    // Pending approval notification
    sent.length = 0;
    await telegramNotificationService.notifyPendingApproval(
      'appt-1',
      'https://zsalon.example/appointments/confirm/tok-pending'
    );
    assert(
      sent.some((m) => m.chatId === '1001' && m.text.includes('awaiting confirmation') && m.text.includes('tok-pending')),
      'pending approval notification includes view link for customer'
    );

    // Approval confirmed notification
    sent.length = 0;
    await telegramNotificationService.notifyApprovalConfirmed(
      'appt-1',
      'https://zsalon.example/appointments/confirm/tok-approved'
    );
    assert(
      sent.some((m) => m.chatId === '1001' && m.text.includes('tok-approved')),
      'approval confirmed notification includes self-service link'
    );

    // Customer cancellation notification
    sent.length = 0;
    await telegramNotificationService.notifyAppointmentCancelledByCustomer('appt-1', 'Schedule conflict');
    assert(
      sent.some((m) => m.chatId === '1001' && m.text.includes('cancelled') && m.text.includes('Schedule conflict')) &&
        sent.some((m) => m.chatId === '1002' && m.text.includes('cancelled by customer')) &&
        sent.some((m) => m.chatId === '1003' && m.text.includes('cancelled by customer')),
      'customer, assigned staff, and salon owner receive cancellation notification with reason'
    );

    // Acknowledgement reminders (customer only)
    sent.length = 0;
    const remRes = await telegramNotificationService.sendAcknowledgementReminder({
      customerId: 'cust-1',
      appointmentUrl: 'https://zsalon.example/appointments/confirm/tok-rem',
      scheduledStart: new Date('2026-12-30T10:00:00Z'),
      timezone: 'Africa/Addis_Ababa',
      branchName: 'Bole Branch',
      stage: 'FIRST',
    });
    assert(
      remRes.delivered === true && remRes.messageId !== null && sent.length === 1 && sent[0].chatId === '1001',
      'FIRST acknowledgement reminder delivers customer-only message and returns messageId'
    );

    // Unlinked customer reminder returns permanent NO_TELEGRAM_CONNECTION
    const unlinkedRem = await telegramNotificationService.sendAcknowledgementReminder({
      customerId: 'cust-unlinked',
      appointmentUrl: 'https://zsalon.example/appointments/confirm/tok-unlinked',
      scheduledStart: new Date('2026-12-30T10:00:00Z'),
      timezone: 'Africa/Addis_Ababa',
      branchName: 'Bole Branch',
      stage: 'SECOND',
    });
    assert(
      unlinkedRem.delivered === false && unlinkedRem.reason === 'NO_TELEGRAM_CONNECTION',
      'customer without Telegram connection returns NO_TELEGRAM_CONNECTION without throwing'
    );

    // Refund approved / rejected / feedback request (customer only)
    sent.length = 0;
    await telegramNotificationService.notifyRefundApproved({
      customerId: 'cust-1',
      amount: '500',
      scheduledStart: new Date('2026-12-30T10:00:00Z'),
    });
    assert(
      sent.length === 1 && sent[0].text.includes('500') && sent[0].text.includes('approved'),
      'refund approved notification sends customer-only Telegram message'
    );

    sent.length = 0;
    await telegramNotificationService.notifyRefundRejected({
      customerId: 'cust-1',
      scheduledStart: new Date('2026-12-30T10:00:00Z'),
      rejectionReason: 'Past deadline',
    });
    assert(
      sent.length === 1 && sent[0].text.includes('rejected') && sent[0].text.includes('Past deadline'),
      'refund rejected notification includes rejection reason'
    );

    sent.length = 0;
    await telegramNotificationService.notifyFeedbackRequest({
      customerId: 'cust-1',
      feedbackUrl: 'https://zsalon.example/feedback/fb-tok',
    });
    assert(
      sent.length === 1 && sent[0].text.includes('https://zsalon.example/feedback/fb-tok'),
      'feedback request notification sends customer-only Telegram link'
    );

    // OTP via Telegram (by phone lookup)
    sent.length = 0;
    const otpByPhone = await telegramNotificationService.sendOtp({
      phone: '+251911000001',
      otp: '482910',
      purpose: 'LOGIN',
      expiresInMinutes: 5,
    });
    assert(
      otpByPhone?.delivered === true &&
        sent.length === 1 &&
        sent[0].chatId === '1001' &&
        sent[0].text.includes('482910') &&
        sent[0].text.includes('5 minutes'),
      'OTP delivers via Telegram using phone -> User -> TelegramConnection lookup'
    );

    // OTP via Telegram (explicit userId for PHONE_CHANGE to an unlinked new number)
    sent.length = 0;
    const otpByUser = await telegramNotificationService.sendOtp({
      phone: '+251999999999',
      otp: '731054',
      purpose: 'PHONE_CHANGE',
      expiresInMinutes: 5,
      userId: 'owner-a',
    });
    assert(
      otpByUser?.delivered === true &&
        sent.length === 1 &&
        sent[0].chatId === '1003' &&
        sent[0].text.includes('731054'),
      'PHONE_CHANGE OTP delivers via Telegram to explicit authenticated userId'
    );

    // OTP for unknown/unregistered phone skips gracefully without throwing
    sent.length = 0;
    const otpUnknown = await telegramNotificationService.sendOtp({
      phone: '+251900000000',
      otp: '111111',
      purpose: 'REGISTRATION',
      expiresInMinutes: 5,
    });
    assert(
      otpUnknown === null && sent.length === 0,
      'OTP for unregistered phone without Telegram connection returns null without throwing'
    );

    console.log('\n[Error Resilience & Blocked Bot Tests]');
    // Transient API failure (500) must surface TransientNotificationError for reminder retries
    sendBehavior = async () => {
      throw new ApiError(502, 'Telegram API sendMessage failed (status 500)', ErrorCodes.TELEGRAM_API_ERROR, {
        telegramErrorCode: 500,
        permanent: false,
        isBlockedOrUnavailable: false,
      });
    };
    const failedDelivery = await telegramDeliveryService.sendToUser('cust-u', 'Test transient');
    assert(
      failedDelivery.delivered === false && failedDelivery.permanent === false,
      'transient Telegram 500 error returns non-throwing failed result'
    );
    await assertThrows(
      () =>
        telegramNotificationService.sendAcknowledgementReminder({
          customerId: 'cust-1',
          appointmentUrl: 'https://zsalon.example/appointments/confirm/tok-retry',
          scheduledStart: new Date('2026-12-30T10:00:00Z'),
          timezone: 'Africa/Addis_Ababa',
          branchName: 'Bole Branch',
          stage: 'FIRST',
        }),
      'reminder throws TransientNotificationError on Telegram 500 so worker retries',
      (err) => err instanceof TransientNotificationError
    );

    // 403 blocked bot disconnects user and surfaces PermanentNotificationError
    sendBehavior = async () => {
      throw new ApiError(502, 'Telegram API sendMessage failed (status 403)', ErrorCodes.TELEGRAM_API_ERROR, {
        telegramErrorCode: 403,
        permanent: true,
        isBlockedOrUnavailable: true,
      });
    };
    await assertThrows(
      () =>
        telegramNotificationService.sendAcknowledgementReminder({
          customerId: 'cust-1',
          appointmentUrl: 'https://zsalon.example/appointments/confirm/tok-blocked',
          scheduledStart: new Date('2026-12-30T10:00:00Z'),
          timezone: 'Africa/Addis_Ababa',
          branchName: 'Bole Branch',
          stage: 'SECOND',
        }),
      'reminder throws PermanentNotificationError on Telegram 403 blocked bot',
      (err) => err instanceof PermanentNotificationError
    );
    assert(
      state.connections['cust-u'].status === 'DISCONNECTED',
      'Telegram 403 blocked bot marks TelegramConnection as DISCONNECTED'
    );

    // Missing bot token skips gracefully without throwing
    config.telegram.botToken = '';
    const unconfigured = await telegramDeliveryService.sendToUser('staff-u', 'Should skip');
    assert(
      unconfigured.skipped === true && unconfigured.reason === 'NOT_CONFIGURED',
      'unconfigured TELEGRAM_BOT_TOKEN skips delivery gracefully'
    );

    console.log(`\n✅ All ${passCount}/${testCount} Telegram notification tests passed.`);
  } catch (err) {
    console.error('\n❌ Telegram notification tests failed:', err);
    process.exitCode = 1;
  } finally {
    telegramBotService.sendMessage = origSendMessage;
    config.telegram.botToken = origBotToken;
    restorePrisma();
    await prisma.$disconnect();
  }
}

runTests();
