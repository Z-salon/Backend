import { SmsProvider } from './sms.types';
import { ConsoleSmsProvider } from './console-sms.provider';
import { config } from '../../../config/env';

let smsProvider: SmsProvider;

export function getSmsProvider(): SmsProvider {
  if (!smsProvider) {
    smsProvider = createSmsProvider();
  }
  return smsProvider;
}

function createSmsProvider(): SmsProvider {
  // NOTE: SMS is now only used for new-user invitation links (where the
  // recipient does not yet have a Z-Salon account or Telegram connection).
  // OTPs and all appointment/reminder/refund/feedback notifications are
  // delivered via the centralized Telegram Bot (src/modules/telegram/).
  if (config.isProduction) {
    console.error(
      '[SMS] Real SMS delivery is not enabled (SMS_PROVIDER=%s). Invitation SMS messages will NOT be delivered in production until a provider is implemented.',
      config.sms.provider
    );
  }
  return new ConsoleSmsProvider();
}

export async function sendInvitationLinkSms(phone: string, invitationUrl: string): Promise<void> {
  const provider = getSmsProvider();
  await provider.sendInvitationLink(phone, invitationUrl);
}
