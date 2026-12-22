import { isAnyChannelRepliesEnabled, isChannelRepliesEnabled, isTextRepliesEnabled, isWhatsAppRepliesEnabled, TEXT_CHANNELS, type TextChannel } from "@lobbystack/shared";

import { jsonError } from "@/lib/api-helpers";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Whether the deployment answers texts: AI_TEXT_REPLIES_ENABLED is on
 * (docs/roadmap/sms-ai-replies.md). AI settings shows Answer texts and the
 * SMS instructions only then.
 */
export function textRepliesEnabled(env: Environment = process.env): boolean {
  return isTextRepliesEnabled(env);
}

/** Whether the deployment answers texts or WhatsApp messages. Notifications shows the failed-reply alert, which both send, and the packages pages name texts, which WhatsApp chats count as there, only then. */
export function anyRepliesEnabled(env: Environment = process.env): boolean {
  return isAnyChannelRepliesEnabled(env);
}

/** Whether the deployment answers WhatsApp messages: AI_WHATSAPP_REPLIES_ENABLED is on (docs/features/whatsapp.md). AI settings shows Answer WhatsApp only then. */
export function whatsappRepliesEnabled(env: Environment = process.env): boolean {
  return isWhatsAppRepliesEnabled(env);
}

/**
 * Throws a 404 answer for an Answer texts route while the deployment answers
 * none of these channels (AI_TEXT_REPLIES_ENABLED, AI_WHATSAPP_REPLIES_ENABLED),
 * as if the route weren't there (docs/roadmap/sms-ai-replies.md), so a
 * deployment shows nothing of it until its operator turns it on.
 */
export function requireRepliesEnabled(channels: readonly TextChannel[] = TEXT_CHANNELS, env: Environment = process.env): void {
  if (!channels.some((channel) => isChannelRepliesEnabled(channel, env))) throw jsonError("Not found.", 404, "not_found");
}
