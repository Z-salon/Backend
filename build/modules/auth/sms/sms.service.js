"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getSmsProvider = getSmsProvider;
exports.sendInvitationLinkSms = sendInvitationLinkSms;
const console_sms_provider_1 = require("./console-sms.provider");
const env_1 = require("../../../config/env");
let smsProvider;
function getSmsProvider() {
    if (!smsProvider) {
        smsProvider = createSmsProvider();
    }
    return smsProvider;
}
function createSmsProvider() {
    // NOTE: SMS is now only used for new-user invitation links (where the
    // recipient does not yet have a Z-Salon account or Telegram connection).
    // OTPs and all appointment/reminder/refund/feedback notifications are
    // delivered via the centralized Telegram Bot (src/modules/telegram/).
    if (env_1.config.isProduction) {
        console.error('[SMS] Real SMS delivery is not enabled (SMS_PROVIDER=%s). Invitation SMS messages will NOT be delivered in production until a provider is implemented.', env_1.config.sms.provider);
    }
    return new console_sms_provider_1.ConsoleSmsProvider();
}
function sendInvitationLinkSms(phone, invitationUrl) {
    return __awaiter(this, void 0, void 0, function* () {
        const provider = getSmsProvider();
        yield provider.sendInvitationLink(phone, invitationUrl);
    });
}
