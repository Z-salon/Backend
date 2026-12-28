export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  date: number;
  text?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

export interface TelegramConnectResult {
  telegramUrl: string;
  expiresAt: string;
}

export interface TelegramStatusResult {
  connected: boolean;
  telegramConnectedAt: string | null;
  telegramDisconnectedAt: string | null;
}

export type WebhookOutcome =
  | 'CONNECTED'
  | 'ALREADY_CONNECTED_SAME_ACCOUNT'
  | 'IGNORED'
  | 'MISSING_TOKEN'
  | 'INVALID_TOKEN'
  | 'EXPIRED_TOKEN'
  | 'TOKEN_ALREADY_USED'
  | 'TOKEN_REVOKED'
  | 'USER_INACTIVE'
  | 'USER_ALREADY_CONNECTED_DIFFERENT_ACCOUNT'
  | 'TELEGRAM_ALREADY_LINKED_TO_ANOTHER_USER';

export interface WebhookHandleResult {
  handled: boolean;
  outcome: WebhookOutcome;
}
