import { z } from 'zod';

const telegramUserSchema = z.object({
  id: z.number().int().positive(),
  is_bot: z.boolean().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  username: z.string().optional(),
});

const telegramChatSchema = z.object({
  id: z.number().int(),
  type: z.enum(['private', 'group', 'supergroup', 'channel']),
});

const telegramMessageSchema = z.object({
  message_id: z.number().int(),
  from: telegramUserSchema.optional(),
  chat: telegramChatSchema,
  date: z.number().int(),
  text: z.string().optional(),
});

/**
 * Permissive enough to accept all valid Telegram webhook updates without
 * rejecting future update types (e.g. edited_message, my_chat_member) that
 * our handler safely ignores.
 */
export const telegramUpdateSchema = z
  .object({
    update_id: z.number().int(),
    message: telegramMessageSchema.optional(),
  })
  .passthrough();

export type ValidatedTelegramUpdate = z.infer<typeof telegramUpdateSchema>;
