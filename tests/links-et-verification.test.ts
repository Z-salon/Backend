import { createHmac } from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/libs/prisma';
import { config } from '../src/config/env';
import {
  linksEtClient,
  verifyLinksEtSignature,
  type LinksEtCallResult,
  type LinksEtEnvelope,
  type LinksEtWebhookEvent,
} from '../src/modules/payment/services/links-et.client';
import {
  extractTransactionReference,
  paymentVerificationService,
} from '../src/modules/payment/services/payment-verification.service';
import { paymentReceiptService } from '../src/modules/payment/services/payment-receipt.service';
import { appointmentReminderService } from '../src/modules/appointment/services/appointment-reminder.service';
import { auditLogService } from '../src/modules/business/services/audit-log.service';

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

async function assertThrows(fn: () => Promise<any>, description: string, expectedStatus?: number) {
  testCount++;
  try {
    await fn();
    console.error(`  ✗ FAIL ${testCount}: ${description} — expected error but got none`);
    throw new Error(`Test failed: ${description}`);
  } catch (err: any) {
    if (err?.message?.startsWith('Test failed:')) throw err;
    if (expectedStatus !== undefined && err?.statusCode !== expectedStatus) {
      console.error(
        `  ✗ FAIL ${testCount}: ${description} — expected status ${expectedStatus}, got ${err?.statusCode}: ${err?.message}`
      );
      throw new Error(`Test failed: ${description}`);
    }
    console.log(`  ✓ ${testCount}: ${description}`);
    passCount++;
  }
}

interface Store {
  businesses: Record<string, { id: string; owner_id: string }>;
  paymentMethods: Record<string, any>;
  appointments: Record<string, any>;
  receipts: Record<string, any>;
  payments: Array<any>;
  statusHistory: Array<any>;
  auditLogs: Array<any>;
  remindersScheduled: string[];
  seq: number;
}

function makeStore(): Store {
  return {
    businesses: {
      'biz-a': { id: 'biz-a', owner_id: 'owner-a' },
      'biz-b': { id: 'biz-b', owner_id: 'owner-b' },
    },
    paymentMethods: {
      'pm-a-telebirr': {
        id: 'pm-a-telebirr',
        businessId: 'biz-a',
        name: 'Telebirr Salon A',
        type: 'MOBILE_MONEY',
        accountName: 'Salon A Beauty',
        accountNumber: '0911000001',
        isActive: true,
      },
      'pm-b-cbe': {
        id: 'pm-b-cbe',
        businessId: 'biz-b',
        name: 'CBE Salon B',
        type: 'BANK_TRANSFER',
        accountName: 'Salon B Studio',
        accountNumber: '1000123456789',
        isActive: true,
      },
    },
    appointments: {
      'appt-a1': {
        id: 'appt-a1',
        businessId: 'biz-a',
        branchId: 'br-a1',
        customerId: 'cust-a1',
        status: 'PENDING',
        totalAmount: new Prisma.Decimal('1500'),
        depositAmount: new Prisma.Decimal('500'),
      },
      'appt-a2': {
        id: 'appt-a2',
        businessId: 'biz-a',
        branchId: 'br-a1',
        customerId: 'cust-a2',
        status: 'PENDING',
        totalAmount: new Prisma.Decimal('1500'),
        depositAmount: new Prisma.Decimal('500'),
      },
      'appt-a3': {
        id: 'appt-a3',
        businessId: 'biz-a',
        branchId: 'br-a1',
        customerId: 'cust-a1',
        status: 'PENDING',
        totalAmount: new Prisma.Decimal('1000'),
        depositAmount: new Prisma.Decimal('300'),
      },
      'appt-b1': {
        id: 'appt-b1',
        businessId: 'biz-b',
        branchId: 'br-b1',
        customerId: 'cust-b1',
        status: 'PENDING',
        totalAmount: new Prisma.Decimal('2000'),
        depositAmount: new Prisma.Decimal('1000'),
      },
    },
    receipts: {},
    payments: [],
    statusHistory: [],
    auditLogs: [],
    remindersScheduled: [],
    seq: 1,
  };
}

function hydrateReceipt(store: Store, r: any) {
  if (!r) return null;
  const pm = store.paymentMethods[r.paymentMethodId];
  const biz = store.businesses[r.businessId];
  const appt = store.appointments[r.appointmentId];
  return {
    ...r,
    paymentMethod: pm,
    business: biz,
    appointment: appt,
  };
}

function installStubs(store: Store) {
  const orig = {
    tx: prisma.$transaction,
    apptFindUnique: prisma.appointment.findUnique,
    apptUpdate: prisma.appointment.update,
    pmFindUnique: prisma.paymentMethod.findUnique,
    receiptCreate: prisma.paymentReceipt.create,
    receiptFindUnique: prisma.paymentReceipt.findUnique,
    receiptFindFirst: prisma.paymentReceipt.findFirst,
    receiptUpdate: prisma.paymentReceipt.update,
    receiptUpdateMany: prisma.paymentReceipt.updateMany,
    paymentCreate: prisma.appointmentPayment.create,
    paymentFindFirst: prisma.appointmentPayment.findFirst,
    historyCreate: prisma.appointmentStatusHistory.create,
    schedule: appointmentReminderService.scheduleForAppointment,
    audit: auditLogService.createAuditLog,
  };

  (prisma as any).$transaction = async (fn: any) => fn(prisma);

  (prisma.appointment as any).findUnique = async ({ where, include }: any) => {
    const appt = store.appointments[where.id];
    if (!appt) return null;
    if (include?.paymentReceipts) {
      return {
        ...appt,
        paymentReceipts: Object.values(store.receipts).filter((r) => r.appointmentId === appt.id),
      };
    }
    return { ...appt };
  };

  (prisma.appointment as any).update = async ({ where, data }: any) => {
    Object.assign(store.appointments[where.id], data);
    return store.appointments[where.id];
  };

  (prisma.paymentMethod as any).findUnique = async ({ where }: any) =>
    store.paymentMethods[where.id] ?? null;

  (prisma.paymentReceipt as any).create = async ({ data }: any) => {
    const id = `rcpt-${store.seq++}`;
    const record = {
      id,
      linksRequestId: null,
      linksProviderKey: null,
      verifiedTransactionRef: null,
      verifiedAt: null,
      lastWebhookEventId: null,
      verificationMetadata: null,
      rejectionReason: null,
      submittedAt: new Date(),
      reviewedAt: null,
      ...data,
    };
    store.receipts[id] = record;
    return hydrateReceipt(store, record);
  };

  (prisma.paymentReceipt as any).findUnique = async ({ where }: any) => {
    let found: any = null;
    if (where.id) found = store.receipts[where.id];
    else if (where.linksRequestId) {
      found = Object.values(store.receipts).find((r) => r.linksRequestId === where.linksRequestId);
    } else if (where.lastWebhookEventId) {
      found = Object.values(store.receipts).find(
        (r) => r.lastWebhookEventId === where.lastWebhookEventId
      );
    }
    return hydrateReceipt(store, found);
  };

  (prisma.paymentReceipt as any).findFirst = async ({ where }: any) => {
    const found = Object.values(store.receipts).find((r) => {
      if (where.verifiedTransactionRef && r.verifiedTransactionRef !== where.verifiedTransactionRef) {
        return false;
      }
      if (where.id?.not && r.id === where.id.not) return false;
      return true;
    });
    return hydrateReceipt(store, found ?? null);
  };

  (prisma.paymentReceipt as any).update = async ({ where, data }: any) => {
    if (data.verifiedTransactionRef) {
      const dup = Object.values(store.receipts).find(
        (r) => r.id !== where.id && r.verifiedTransactionRef === data.verifiedTransactionRef
      );
      if (dup) {
        throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '5.9.0',
        });
      }
    }
    Object.assign(store.receipts[where.id], data);
    return hydrateReceipt(store, store.receipts[where.id]);
  };

  (prisma.paymentReceipt as any).updateMany = async ({ where, data }: any) => {
    const r = store.receipts[where.id];
    if (!r) return { count: 0 };
    if (where.status?.in && !where.status.in.includes(r.status)) {
      return { count: 0 };
    }
    if (data.verifiedTransactionRef) {
      const dup = Object.values(store.receipts).find(
        (x) => x.id !== where.id && x.verifiedTransactionRef === data.verifiedTransactionRef
      );
      if (dup) {
        throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '5.9.0',
        });
      }
    }
    Object.assign(r, data);
    return { count: 1 };
  };

  (prisma.appointmentPayment as any).findFirst = async ({ where }: any) =>
    store.payments.find(
      (p) =>
        (!where.reference || p.reference === where.reference) &&
        (!where.status || p.status === where.status)
    ) ?? null;

  (prisma.appointmentPayment as any).create = async ({ data }: any) => {
    const p = { id: `pay-${store.seq++}`, ...data };
    store.payments.push(p);
    return p;
  };

  (prisma.appointmentStatusHistory as any).create = async ({ data }: any) => {
    store.statusHistory.push(data);
    return data;
  };

  (appointmentReminderService as any).scheduleForAppointment = async (_tx: any, apptId: string) => {
    store.remindersScheduled.push(apptId);
  };

  (auditLogService as any).createAuditLog = async (data: any) => {
    store.auditLogs.push(data);
  };

  return () => {
    (prisma as any).$transaction = orig.tx;
    (prisma.appointment as any).findUnique = orig.apptFindUnique;
    (prisma.appointment as any).update = orig.apptUpdate;
    (prisma.paymentMethod as any).findUnique = orig.pmFindUnique;
    (prisma.paymentReceipt as any).create = orig.receiptCreate;
    (prisma.paymentReceipt as any).findUnique = orig.receiptFindUnique;
    (prisma.paymentReceipt as any).findFirst = orig.receiptFindFirst;
    (prisma.paymentReceipt as any).update = orig.receiptUpdate;
    (prisma.paymentReceipt as any).updateMany = orig.receiptUpdateMany;
    (prisma.appointmentPayment as any).create = orig.paymentCreate;
    (prisma.appointmentPayment as any).findFirst = orig.paymentFindFirst;
    (prisma.appointmentStatusHistory as any).create = orig.historyCreate;
    (appointmentReminderService as any).scheduleForAppointment = orig.schedule;
    (auditLogService as any).createAuditLog = orig.audit;
  };
}

function makeEnvelope(overrides: Partial<LinksEtEnvelope> = {}): LinksEtEnvelope {
  return {
    ok: true,
    providerKey: 'telebirr',
    resolvedUrl: 'https://transactioninfo.ethiotelecom.et/receipt/ABV1CD2EF3',
    httpStatus: 200,
    fetchedAt: '2026-12-28T10:00:00.000Z',
    cached: false,
    error: null,
    receipt: { source: 'telebirr-html', receiptNo: 'ABV1CD2EF3' },
    history: { scope: 'account', checkedBefore: false, previousChecks: 0, firstCheckedAt: null, lastCheckedAt: null },
    receiverCheck: { match: true, account: 'match', name: 'match' },
    amountCheck: { match: true, result: 'exact', expected: 500, paid: 500, difference: 0 },
    ...overrides,
  };
}

async function runTests() {
  const store = makeStore();
  const restore = installStubs(store);
  const origApiKey = config.linksEt.apiKey;
  const origSecret = config.linksEt.webhookSecret;
  const origWebhookUrl = config.linksEt.webhookUrl;
  const origVerify = linksEtClient.verifyReceipt.bind(linksEtClient);

  config.linksEt.apiKey = 'vk_test_mock';
  config.linksEt.webhookSecret = 'whsec_test_secret_12345';
  config.linksEt.webhookUrl = 'https://zsalon.example.com/api/v1/payments/links-webhook';

  let lastVerifyRequest: any = null;
  let mockCallResult: LinksEtCallResult = {
    kind: 'COMPLETED',
    httpStatus: 200,
    envelope: makeEnvelope(),
  };

  linksEtClient.verifyReceipt = async (req) => {
    lastVerifyRequest = req;
    return mockCallResult;
  };

  try {
    console.log('\n[links.et Signature & Reference Helpers]');
    const rawBody = '{"id":"evt-1","type":"verification.completed"}';
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', config.linksEt.webhookSecret)
      .update(`${ts}.${rawBody}`)
      .digest('hex');

    assert(
      verifyLinksEtSignature(rawBody, `t=${ts},v1=${sig}`, config.linksEt.webhookSecret, ts) === true,
      'valid Links-Signature passes verification'
    );
    assert(
      verifyLinksEtSignature(rawBody, `t=${ts},v1=${sig}`, 'wrong-secret', ts) === false,
      'invalid webhook secret fails signature verification'
    );
    assert(
      verifyLinksEtSignature(`${rawBody} `, `t=${ts},v1=${sig}`, config.linksEt.webhookSecret, ts) === false,
      'tampered raw body fails signature verification'
    );
    assert(
      verifyLinksEtSignature(rawBody, `t=${ts - 301},v1=${sig}`, config.linksEt.webhookSecret, ts) === false,
      'replayed timestamp older than 300s fails verification'
    );
    assert(
      extractTransactionReference({ receiptNo: 'abv1cd2ef3' }) === 'ABV1CD2EF3',
      'extractTransactionReference normalizes telebirr receiptNo to uppercase'
    );
    assert(
      extractTransactionReference({ transactionReference: 'ft12345678' }) === 'FT12345678',
      'extractTransactionReference reads BoA transactionReference'
    );

    console.log('\n[Synchronous Verification & Salon Isolation Tests]');
    // 1. Valid receipt with exact amount & receiver -> APPROVED, PAID, CONFIRMED
    const r1 = (await paymentReceiptService.submitReceipt('appt-a1', 'cust-a1', {
      paymentMethodId: 'pm-a-telebirr',
      submittedAmount: 9999, // frontend amount must NOT be trusted!
      receiptImageUrl: 'https://transactioninfo.ethiotelecom.et/receipt/ABV1CD2EF3',
    })) as any;
    assert(
      lastVerifyRequest.expect.receiverAccount === '0911000001' &&
        lastVerifyRequest.expect.amount === 500,
      'uses backend salon receiver account and appointment depositAmount (ignores frontend amount)'
    );
    assert(
      r1.verificationState === 'PAYMENT_SUCCESSFUL' &&
        store.receipts[r1.id].status === 'APPROVED' &&
        store.appointments['appt-a1'].status === 'CONFIRMED',
      'valid sync receipt approves receipt and confirms appointment'
    );
    assert(
      store.payments.length === 1 &&
        store.payments[0].status === 'PAID' &&
        store.payments[0].reference === 'ABV1CD2EF3' &&
        store.remindersScheduled.includes('appt-a1'),
      'records PAID AppointmentPayment with canonical ref and schedules reminders once'
    );

    // 2. Duplicate transaction reference submitted for another appointment -> REJECTED
    const r2 = (await paymentReceiptService.submitReceipt('appt-a2', 'cust-a2', {
      paymentMethodId: 'pm-a-telebirr',
      receiptImageUrl: 'https://transactioninfo.ethiotelecom.et/receipt/ABV1CD2EF3',
    })) as any;
    assert(
      r2.verificationState === 'PAYMENT_UNSUCCESSFUL' &&
        store.receipts[r2.id].status === 'REJECTED' &&
        store.appointments['appt-a2'].status === 'PENDING',
      'duplicate transaction reference is rejected and appointment stays PENDING'
    );

    // 3. Different salon uses its own CBE receiving account
    mockCallResult = {
      kind: 'COMPLETED',
      httpStatus: 200,
      envelope: makeEnvelope({
        providerKey: 'cbe',
        receipt: { source: 'cbe-pdf', transactionReference: 'FT99887766' },
        receiverCheck: { match: true, account: 'match', name: 'match' },
        amountCheck: { match: true, result: 'exact', expected: 1000, paid: 1000, difference: 0 },
      }),
    };
    const rBizB = (await paymentReceiptService.submitReceipt('appt-b1', 'cust-b1', {
      paymentMethodId: 'pm-b-cbe',
      receiptImageUrl: 'https://apps.cbe.com.et/?id=FT99887766',
    })) as any;
    assert(
      lastVerifyRequest.expect.receiverAccount === '1000123456789' &&
        lastVerifyRequest.expect.amount === 1000 &&
        rBizB.verificationState === 'PAYMENT_SUCCESSFUL',
      'Salon B verifies against its own CBE account and deposit amount'
    );

    // 4. Customer attempting to pay another customer's appointment -> 403
    await assertThrows(
      () =>
        paymentReceiptService.submitReceipt('appt-a2', 'cust-a1', {
          paymentMethodId: 'pm-a-telebirr',
          receiptImageUrl: 'https://transactioninfo.ethiotelecom.et/receipt/NEW1',
        }),
      'customer cannot submit receipt for another customer appointment',
      403
    );

    // 5. Cross-salon payment method rejected -> 400
    await assertThrows(
      () =>
        paymentReceiptService.submitReceipt('appt-a2', 'cust-a2', {
          paymentMethodId: 'pm-b-cbe',
          receiptImageUrl: 'https://apps.cbe.com.et/?id=FT1',
        }),
      'cannot submit receipt using another salon payment method',
      400
    );

    // 6. Wrong amount -> MANUAL_REVIEW (never auto-approved)
    mockCallResult = {
      kind: 'COMPLETED',
      httpStatus: 200,
      envelope: makeEnvelope({
        receipt: { source: 'telebirr-html', receiptNo: 'UNDER001' },
        amountCheck: { match: false, result: 'under', expected: 500, paid: 400, difference: -100 },
      }),
    };
    const rUnder = (await paymentReceiptService.submitReceipt('appt-a2', 'cust-a2', {
      paymentMethodId: 'pm-a-telebirr',
      receiptImageUrl: 'https://transactioninfo.ethiotelecom.et/receipt/UNDER001',
    })) as any;
    assert(
      rUnder.verificationState === 'REQUIRES_REVIEW' &&
        store.receipts[rUnder.id].status === 'MANUAL_REVIEW' &&
        store.appointments['appt-a2'].status === 'PENDING',
      'wrong amount routes receipt to MANUAL_REVIEW without confirming appointment'
    );

    // 7. Wrong receiver -> MANUAL_REVIEW
    store.receipts[rUnder.id].status = 'REJECTED';
    mockCallResult = {
      kind: 'COMPLETED',
      httpStatus: 200,
      envelope: makeEnvelope({
        receipt: { source: 'telebirr-html', receiptNo: 'WRONGREC01' },
        receiverCheck: { match: false, account: 'mismatch', name: 'mismatch' },
      }),
    };
    const rWrongRec = (await paymentReceiptService.submitReceipt('appt-a2', 'cust-a2', {
      paymentMethodId: 'pm-a-telebirr',
      receiptImageUrl: 'https://transactioninfo.ethiotelecom.et/receipt/WRONGREC01',
    })) as any;
    assert(
      rWrongRec.verificationState === 'REQUIRES_REVIEW' &&
        store.receipts[rWrongRec.id].status === 'MANUAL_REVIEW',
      'wrong receiver routes receipt to MANUAL_REVIEW without confirming appointment'
    );

    // 8. Invalid receipt URL -> 400
    await assertThrows(
      () =>
        paymentReceiptService.submitReceipt('appt-a3', 'cust-a1', {
          paymentMethodId: 'pm-a-telebirr',
          receiptImageUrl: 'not-a-valid-url',
        }),
      'invalid receipt URL is rejected with 400',
      400
    );

    // 9. Unrecognized receipt (INVALID from links.et) -> REJECTED
    mockCallResult = {
      kind: 'INVALID',
      httpStatus: 400,
      errorCode: 'unsupported_provider',
      message: 'Unsupported receipt URL',
    };
    const rInvalid = (await paymentReceiptService.submitReceipt('appt-a3', 'cust-a1', {
      paymentMethodId: 'pm-a-telebirr',
      receiptImageUrl: 'https://unknown.example.com/receipt/123',
    })) as any;
    assert(
      rInvalid.verificationState === 'PAYMENT_UNSUCCESSFUL' &&
        store.receipts[rInvalid.id].status === 'REJECTED',
      'unrecognized receipt is marked REJECTED so customer can resubmit'
    );

    // 10. Provider timeout / unavailable -> stays PENDING (retryable)
    mockCallResult = {
      kind: 'UNAVAILABLE',
      httpStatus: null,
      errorCode: 'timeout',
      message: 'Verification provider timed out',
    };
    const rTimeout = (await paymentReceiptService.submitReceipt('appt-a3', 'cust-a1', {
      paymentMethodId: 'pm-a-telebirr',
      receiptImageUrl: 'https://transactioninfo.ethiotelecom.et/receipt/TIMEOUT1',
    })) as any;
    assert(
      rTimeout.verificationState === 'PROVIDER_UNAVAILABLE' &&
        store.receipts[rTimeout.id].status === 'PENDING',
      'provider timeout keeps receipt PENDING instead of marking failed'
    );

    // 11. Async HTTP 202 queued + webhook completion + duplicate webhook idempotency
    store.receipts[rTimeout.id].status = 'REJECTED';
    mockCallResult = {
      kind: 'QUEUED',
      httpStatus: 202,
      queued: {
        processingStatus: 'queued',
        requestId: 'req-async-123',
        statusUrl: '/api/verify/req-async-123',
      },
    };
    const rAsync = (await paymentReceiptService.submitReceipt('appt-a3', 'cust-a1', {
      paymentMethodId: 'pm-a-telebirr',
      receiptImageUrl: 'https://transactioninfo.ethiotelecom.et/receipt/ASYNC001',
    })) as any;
    assert(
      rAsync.verificationState === 'VERIFICATION_PENDING' &&
        store.receipts[rAsync.id].linksRequestId === 'req-async-123' &&
        store.appointments['appt-a3'].status === 'PENDING',
      'HTTP 202 stores linksRequestId and keeps appointment PENDING until webhook'
    );

    const webhookEvent: LinksEtWebhookEvent = {
      id: 'evt-async-123',
      type: 'verification.completed',
      createdAt: '2026-12-28T10:01:00.000Z',
      data: makeEnvelope({
        requestId: 'req-async-123',
        processingStatus: 'completed',
        receipt: { source: 'telebirr-html', receiptNo: 'ASYNC001' },
        amountCheck: { match: true, result: 'exact', expected: 300, paid: 300, difference: 0 },
      }),
    };
    const wh1 = await paymentVerificationService.handleWebhookEvent(webhookEvent);
    assert(
      wh1.handled === true &&
        wh1.outcome === 'PAYMENT_SUCCESSFUL' &&
        store.appointments['appt-a3'].status === 'CONFIRMED',
      'webhook completes async verification and confirms appointment'
    );

    const whDup = await paymentVerificationService.handleWebhookEvent(webhookEvent);
    assert(
      whDup.handled === true && whDup.duplicate === true,
      'duplicate webhook event is processed idempotently'
    );

    const whUnknown = await paymentVerificationService.handleWebhookEvent({
      ...webhookEvent,
      id: 'evt-unknown-999',
      data: { ...webhookEvent.data, requestId: 'does-not-exist' },
    });
    assert(
      whUnknown.handled === false && whUnknown.ignored === true,
      'webhook for unknown requestId is safely ignored'
    );

    // 12. Concurrent claims for same transaction ref: exactly one succeeds
    store.appointments['appt-c1'] = {
      id: 'appt-c1',
      businessId: 'biz-a',
      branchId: 'br-a1',
      customerId: 'cust-a1',
      status: 'PENDING',
      totalAmount: new Prisma.Decimal('500'),
      depositAmount: new Prisma.Decimal('500'),
    };
    store.appointments['appt-c2'] = {
      id: 'appt-c2',
      businessId: 'biz-a',
      branchId: 'br-a1',
      customerId: 'cust-a2',
      status: 'PENDING',
      totalAmount: new Prisma.Decimal('500'),
      depositAmount: new Prisma.Decimal('500'),
    };
    const cRec1 = await prisma.paymentReceipt.create({
      data: {
        appointmentId: 'appt-c1',
        customerId: 'cust-a1',
        businessId: 'biz-a',
        branchId: 'br-a1',
        paymentMethodId: 'pm-a-telebirr',
        expectedAmount: new Prisma.Decimal('500'),
        receiptImageUrl: 'https://transactioninfo.ethiotelecom.et/receipt/RACE001',
        status: 'PENDING',
      },
    });
    const cRec2 = await prisma.paymentReceipt.create({
      data: {
        appointmentId: 'appt-c2',
        customerId: 'cust-a2',
        businessId: 'biz-a',
        branchId: 'br-a1',
        paymentMethodId: 'pm-a-telebirr',
        expectedAmount: new Prisma.Decimal('500'),
        receiptImageUrl: 'https://transactioninfo.ethiotelecom.et/receipt/RACE001',
        status: 'PENDING',
      },
    });
    const raceEnv = makeEnvelope({
      receipt: { source: 'telebirr-html', receiptNo: 'RACE001' },
      amountCheck: { match: true, result: 'exact', expected: 500, paid: 500, difference: 0 },
    });
    const [race1, race2] = await Promise.all([
      paymentVerificationService.applyEnvelopeResult(cRec1.id, raceEnv),
      paymentVerificationService.applyEnvelopeResult(cRec2.id, raceEnv),
    ]);
    const raceStates = [race1.verificationState, race2.verificationState].sort();
    assert(
      raceStates[0] === 'PAYMENT_SUCCESSFUL' && raceStates[1] === 'PAYMENT_UNSUCCESSFUL',
      'concurrent claims for same receipt approve exactly one and reject the duplicate'
    );

    console.log(`\n✅ All ${passCount}/${testCount} links.et verification tests passed.`);
  } catch (err) {
    console.error('\n❌ links.et verification tests failed:', err);
    process.exitCode = 1;
  } finally {
    linksEtClient.verifyReceipt = origVerify;
    config.linksEt.apiKey = origApiKey;
    config.linksEt.webhookSecret = origSecret;
    config.linksEt.webhookUrl = origWebhookUrl;
    restore();
    await prisma.$disconnect();
  }
}

runTests();
