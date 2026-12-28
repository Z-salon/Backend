import crypto from 'crypto';
import { prisma } from '../src/libs/prisma';
import { config } from '../src/config/env';
import {
  extractStartToken,
  hashTelegramToken,
  TELEGRAM_MESSAGES,
  telegramConnectionService,
} from '../src/modules/telegram/services/telegram-connection.service';
import { telegramBotService } from '../src/modules/telegram/services/telegram-bot.service';
import { telegramController } from '../src/modules/telegram/controllers/telegram.controller';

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

const TAG = '+tgtst';
const createdBusinessIds: string[] = [];
const createdUserIds: string[] = [];

const sentMessages: Array<{ chatId: string; text: string }> = [];
let sendMessageShouldFail = false;

async function cleanup() {
  if (createdBusinessIds.length > 0) {
    await prisma.business.deleteMany({ where: { id: { in: createdBusinessIds } } });
    createdBusinessIds.length = 0;
  }
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    createdUserIds.length = 0;
  }
  await prisma.user.deleteMany({ where: { phone: { contains: TAG } } });
}

function tokenFromDeepLink(url: string): string {
  const parsed = new URL(url);
  const start = parsed.searchParams.get('start');
  if (!start) throw new Error(`Missing start parameter in ${url}`);
  return start;
}

function makeWebhookUpdate(
  telegramUserId: number,
  chatId: number,
  text: string,
  options?: { chatType?: 'private' | 'group'; isBot?: boolean; username?: string }
) {
  return {
    update_id: Math.floor(Math.random() * 1_000_000),
    message: {
      message_id: Math.floor(Math.random() * 1_000_000),
      date: Math.floor(Date.now() / 1000),
      from: {
        id: telegramUserId,
        is_bot: options?.isBot ?? false,
        username: options?.username ?? 'ignored_username',
      },
      chat: {
        id: chatId,
        type: options?.chatType ?? 'private',
      },
      text,
    },
  };
}

function mockRes() {
  let statusCode = 200;
  let body: any = undefined;
  return {
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: any) {
      body = payload;
      return this;
    },
  };
}

async function runUnitTests() {
  console.log('\n[Unit Tests]');

  assert(extractStartToken('/start abc123') === 'abc123', 'extractStartToken extracts payload');
  assert(
    extractStartToken('/start@ZSalonBot token_xyz-1') === 'token_xyz-1',
    'extractStartToken handles @BotName mention'
  );
  assert(extractStartToken('/start') === null, 'extractStartToken returns null when payload missing');
  assert(extractStartToken('hello world') === undefined, 'extractStartToken ignores non-/start text');

  const h1 = hashTelegramToken('sample-token');
  const h2 = hashTelegramToken('sample-token');
  assert(h1 === h2 && h1.length === 64, 'hashTelegramToken produces deterministic SHA-256 hex digest');
  assert(h1 !== 'sample-token', 'hashTelegramToken never returns raw token');

  const originalSecret = config.telegram.webhookSecret;
  config.telegram.webhookSecret = 'super-secret-webhook-value';
  assert(
    telegramConnectionService.verifyWebhookSecret('super-secret-webhook-value') === true,
    'verifyWebhookSecret accepts matching secret'
  );
  assert(
    telegramConnectionService.verifyWebhookSecret('wrong-secret') === false,
    'verifyWebhookSecret rejects mismatched secret'
  );
  assert(
    telegramConnectionService.verifyWebhookSecret(undefined) === false,
    'verifyWebhookSecret rejects missing secret header'
  );
  config.telegram.webhookSecret = '';
  assert(
    telegramConnectionService.verifyWebhookSecret('anything') === false,
    'verifyWebhookSecret rejects all requests when secret is unconfigured'
  );
  config.telegram.webhookSecret = originalSecret;

  // Webhook controller rejects invalid secret with 401
  config.telegram.webhookSecret = 'test-webhook-secret-123';
  const req: any = {
    get: (name: string) =>
      name.toLowerCase() === 'x-telegram-bot-api-secret-token' ? 'invalid' : undefined,
    body: makeWebhookUpdate(100, 100, '/start abc'),
  };
  const res = mockRes();
  let capturedErr: any = null;
  await telegramController.webhook(req, res as any, (err: any) => {
    capturedErr = err;
  });
  assert(capturedErr?.statusCode === 401, 'webhook controller rejects invalid secret with 401');

  // Unauthenticated connect/status/disconnect return 401
  for (const handler of ['connect', 'status', 'disconnect'] as const) {
    let authErr: any = null;
    await telegramController[handler](
      { auth: undefined } as any,
      mockRes() as any,
      (err: any) => {
        authErr = err;
      }
    );
    assert(authErr?.statusCode === 401, `${handler} controller rejects unauthenticated request with 401`);
  }
}

async function runIntegrationTests() {
  console.log('\n[Integration Tests]');

  // Save and override runtime Telegram config & mock Bot API
  const origConfig = { ...config.telegram };
  config.telegram.botUsername = 'ZSalonTestBot';
  config.telegram.botToken = 'mock-bot-token-not-real';
  config.telegram.webhookSecret = 'test-webhook-secret-123';
  config.telegram.connectRateLimitMax = 5;
  config.telegram.connectRateLimitWindowMinutes = 10;

  const origSendMessage = telegramBotService.sendMessage.bind(telegramBotService);
  telegramBotService.sendMessage = async (chatId: string, text: string) => {
    if (sendMessageShouldFail) {
      throw new Error('Mock Telegram API outage');
    }
    sentMessages.push({ chatId, text });
    return { messageId: String(sentMessages.length) };
  };

  try {
    await cleanup();

    // Seed three user types: owner (multi-salon), staff, customer, plus suspended user
    const owner = await prisma.user.create({
      data: { phone: `+251911900001${TAG}`, status: 'ACTIVE' },
    });
    const staffUser = await prisma.user.create({
      data: { phone: `+251911900002${TAG}`, status: 'ACTIVE' },
    });
    const customerUser = await prisma.user.create({
      data: { phone: `+251911900003${TAG}`, status: 'ACTIVE' },
    });
    const suspendedUser = await prisma.user.create({
      data: { phone: `+251911900004${TAG}`, status: 'SUSPENDED' },
    });
    createdUserIds.push(owner.id, staffUser.id, customerUser.id, suspendedUser.id);

    const biz1 = await prisma.business.create({
      data: { name: 'Salon One', slug: `tg-one-${Date.now()}`, owner_id: owner.id },
    });
    const biz2 = await prisma.business.create({
      data: { name: 'Salon Two', slug: `tg-two-${Date.now()}`, owner_id: owner.id },
    });
    createdBusinessIds.push(biz1.id, biz2.id);

    const branch1 = await prisma.branch.create({
      data: { businessId: biz1.id, name: 'Main', timezone: 'Africa/Addis_Ababa' },
    });

    await prisma.businessMember.createMany({
      data: [
        { businessId: biz1.id, userId: owner.id, status: 'ACTIVE' },
        { businessId: biz2.id, userId: owner.id, status: 'ACTIVE' },
        { businessId: biz1.id, userId: staffUser.id, status: 'ACTIVE' },
      ],
    });

    await prisma.staff.create({
      data: {
        businessId: biz1.id,
        branchId: branch1.id,
        userId: staffUser.id,
        firstName: 'Sam',
        lastName: 'Staff',
      },
    });

    const customer = await prisma.customer.create({
      data: { businessId: biz1.id, firstName: 'Cathy', lastName: 'Client' },
    });
    await prisma.customerPhone.create({
      data: {
        businessId: biz1.id,
        customerId: customer.id,
        phone: customerUser.phone,
        normalizedPhone: customerUser.phone,
        isPrimary: true,
      },
    });

    // 1. Disconnected status initially
    const initialStatus = await telegramConnectionService.getConnectionStatus(owner.id);
    assert(
      initialStatus.connected === false && initialStatus.telegramConnectedAt === null,
      'initial status is disconnected'
    );

    // 2. Token generation & hashed-only persistence
    const ownerLink = await telegramConnectionService.createConnectionLink(owner.id);
    assert(
      ownerLink.telegramUrl.startsWith('https://t.me/ZSalonTestBot?start='),
      'deep link uses configured centralized bot username'
    );
    const ownerRawToken = tokenFromDeepLink(ownerLink.telegramUrl);
    const storedToken = await prisma.telegramConnectionToken.findUnique({
      where: { tokenHash: hashTelegramToken(ownerRawToken) },
    });
    assert(storedToken !== null, 'token hash is persisted');
    assert(storedToken!.tokenHash !== ownerRawToken, 'raw token is never stored');

    // 3. Non-private chat is ignored
    const groupRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(10001, -999, `/start ${ownerRawToken}`, { chatType: 'group' })
    );
    assert(groupRes.outcome === 'IGNORED', 'group chat /start is rejected');

    // 4. Successful connection for multi-salon owner
    sentMessages.length = 0;
    const ownerWebhookRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(10001, 10001, `/start ${ownerRawToken}`, { username: 'owner_tg' })
    );
    assert(ownerWebhookRes.outcome === 'CONNECTED', 'owner connects successfully');
    assert(
      sentMessages.length === 1 && sentMessages[0].text === TELEGRAM_MESSAGES.CONNECTED,
      'confirmation message is sent after successful connection'
    );

    const ownerStatus = await telegramConnectionService.getConnectionStatus(owner.id);
    assert(ownerStatus.connected === true && ownerStatus.telegramConnectedAt !== null, 'owner status is connected');
    assert(
      !('telegramUserId' in ownerStatus) && !('telegramChatId' in ownerStatus),
      'status response does not expose raw Telegram identifiers'
    );

    // 5. Reusing consumed token fails
    const reuseRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(10002, 10002, `/start ${ownerRawToken}`)
    );
    assert(reuseRes.outcome === 'TOKEN_ALREADY_USED', 'reused token is rejected');

    // 6. Already connected owner cannot request new connect link
    await assertThrows(
      () => telegramConnectionService.createConnectionLink(owner.id),
      'connected user receives 409 on duplicate connect request',
      409
    );

    // 7. Staff connects; Telegram ID already linked to owner is rejected
    const staffLink = await telegramConnectionService.createConnectionLink(staffUser.id);
    const staffRawToken = tokenFromDeepLink(staffLink.telegramUrl);
    const dupTgRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(10001, 10001, `/start ${staffRawToken}`)
    );
    assert(
      dupTgRes.outcome === 'TELEGRAM_ALREADY_LINKED_TO_ANOTHER_USER',
      'Telegram ID already linked to owner cannot link to staff'
    );

    // Staff gets new token and connects with own Telegram ID
    const staffLink2 = await telegramConnectionService.createConnectionLink(staffUser.id);
    const staffToken2 = tokenFromDeepLink(staffLink2.telegramUrl);
    const staffConnRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(20002, 20002, `/start ${staffToken2}`)
    );
    assert(staffConnRes.outcome === 'CONNECTED', 'staff connects successfully');

    // 8. Customer connects with own Telegram ID
    const custLink = await telegramConnectionService.createConnectionLink(customerUser.id);
    const custToken = tokenFromDeepLink(custLink.telegramUrl);
    const custConnRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(30003, 30003, `/start ${custToken}`)
    );
    assert(custConnRes.outcome === 'CONNECTED', 'customer connects successfully');

    // 9. Expired token is rejected
    const expRaw = crypto.randomBytes(32).toString('base64url');
    await prisma.telegramConnectionToken.create({
      data: {
        userId: customerUser.id,
        tokenHash: hashTelegramToken(expRaw),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const expRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(40004, 40004, `/start ${expRaw}`)
    );
    assert(expRes.outcome === 'EXPIRED_TOKEN', 'expired token is rejected');

    // 10. Silent connection replacement prevented even with a valid token
    const hijackedRaw = crypto.randomBytes(32).toString('base64url');
    await prisma.telegramConnectionToken.create({
      data: {
        userId: owner.id,
        tokenHash: hashTelegramToken(hijackedRaw),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const replaceRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(99999, 99999, `/start ${hijackedRaw}`)
    );
    assert(
      replaceRes.outcome === 'USER_ALREADY_CONNECTED_DIFFERENT_ACCOUNT',
      'active connection cannot be silently replaced by another Telegram ID'
    );

    // 11. Same Telegram account reconnecting via fresh token is idempotent
    const sameRaw = crypto.randomBytes(32).toString('base64url');
    await prisma.telegramConnectionToken.create({
      data: {
        userId: owner.id,
        tokenHash: hashTelegramToken(sameRaw),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const sameRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(10001, 10001, `/start ${sameRaw}`)
    );
    assert(
      sameRes.outcome === 'ALREADY_CONNECTED_SAME_ACCOUNT',
      'same Telegram account reconnect is idempotent'
    );

    // 12. Suspended user token cannot connect
    const suspRaw = crypto.randomBytes(32).toString('base64url');
    await prisma.telegramConnectionToken.create({
      data: {
        userId: suspendedUser.id,
        tokenHash: hashTelegramToken(suspRaw),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const suspRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(50005, 50005, `/start ${suspRaw}`)
    );
    assert(suspRes.outcome === 'USER_INACTIVE', 'suspended user cannot connect');

    // 13. Disconnect marks DISCONNECTED and revokes outstanding tokens
    const pendingRaw = crypto.randomBytes(32).toString('base64url');
    await prisma.telegramConnectionToken.create({
      data: {
        userId: owner.id,
        tokenHash: hashTelegramToken(pendingRaw),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const discStatus = await telegramConnectionService.disconnect(owner.id);
    assert(
      discStatus.connected === false && discStatus.telegramDisconnectedAt !== null,
      'disconnect updates status and sets disconnectedAt'
    );
    const revokedRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(10001, 10001, `/start ${pendingRaw}`)
    );
    assert(revokedRes.outcome === 'TOKEN_REVOKED', 'disconnect revokes pending tokens');

    // 14. Telegram API failure does not roll back committed DB connection
    sendMessageShouldFail = true;
    const ownerReconnect = await telegramConnectionService.createConnectionLink(owner.id);
    const ownerReconnectToken = tokenFromDeepLink(ownerReconnect.telegramUrl);
    const apiFailRes = await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(10001, 10001, `/start ${ownerReconnectToken}`)
    );
    sendMessageShouldFail = false;
    assert(apiFailRes.outcome === 'CONNECTED', 'connection commits even when Telegram sendMessage fails');

    // 15. Concurrent webhook deliveries with the same token: exactly one succeeds
    await telegramConnectionService.disconnect(owner.id);
    const concLink = await telegramConnectionService.createConnectionLink(owner.id);
    const concToken = tokenFromDeepLink(concLink.telegramUrl);
    const [r1, r2] = await Promise.all([
      telegramConnectionService.handleWebhookUpdate(makeWebhookUpdate(60001, 60001, `/start ${concToken}`)),
      telegramConnectionService.handleWebhookUpdate(makeWebhookUpdate(60002, 60002, `/start ${concToken}`)),
    ]);
    const outcomes = [r1.outcome, r2.outcome].sort();
    assert(
      outcomes[0] === 'CONNECTED' && outcomes[1] === 'TOKEN_ALREADY_USED',
      'concurrent /start with same token succeeds exactly once'
    );

    // 16. Rate limit blocks excessive connect link requests
    const rateUser = await prisma.user.create({
      data: { phone: `+251911900099${TAG}`, status: 'ACTIVE' },
    });
    createdUserIds.push(rateUser.id);
    for (let i = 0; i < 5; i++) {
      await telegramConnectionService.createConnectionLink(rateUser.id);
    }
    await assertThrows(
      () => telegramConnectionService.createConnectionLink(rateUser.id),
      'rate limit rejects 6th connect token within 10 minutes',
      429
    );

    // 17. Hard-deleting a user cascades TelegramConnection & TelegramConnectionToken
    const tempUser = await prisma.user.create({
      data: { phone: `+251911900088${TAG}`, status: 'ACTIVE' },
    });
    const tempLink = await telegramConnectionService.createConnectionLink(tempUser.id);
    const tempToken = tokenFromDeepLink(tempLink.telegramUrl);
    await telegramConnectionService.handleWebhookUpdate(
      makeWebhookUpdate(70007, 70007, `/start ${tempToken}`)
    );
    await prisma.user.delete({ where: { id: tempUser.id } });
    const orphanConn = await prisma.telegramConnection.findUnique({ where: { userId: tempUser.id } });
    assert(orphanConn === null, 'deleting user cascades TelegramConnection');
  } finally {
    telegramBotService.sendMessage = origSendMessage;
    Object.assign(config.telegram, origConfig);
    await cleanup();
  }
}

async function main() {
  try {
    await runUnitTests();

    const shouldRunIntegration = process.env.SKIP_DB_TESTS !== 'true';
    if (shouldRunIntegration) {
      try {
        await prisma.$queryRaw`SELECT 1`;
        await runIntegrationTests();
      } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('Can\'t reach database server') || msg.includes('ECONNREFUSED') || msg.includes('does not exist')) {
          console.warn(`\n⚠️ Skipping DB integration tests (database/table unavailable): ${msg.split('\n')[0]}`);
        } else {
          throw err;
        }
      }
    }

    console.log(`\n✅ All ${passCount}/${testCount} executed tests passed.`);
  } catch (err) {
    console.error('\n❌ Telegram tests failed:', err);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main();
