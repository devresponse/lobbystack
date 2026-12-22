import { and, desc, eq } from "drizzle-orm";

import { contacts, conversations, messages, type DatabaseTransaction } from "@lobbystack/db";
import { whatsappAddress, whatsappWindowOpen, type SmsHoldReason } from "@lobbystack/shared";

import { onlineWhatsAppNumberInTransaction } from "./senders";

/**
 * Whether a message can go to a WhatsApp chat's customer now: where to and
 * from, or why not (docs/features/whatsapp.md#the-24-hour-window). WhatsApp
 * lets a business write for 24 hours after the customer's last message, so no
 * consent is asked for, and what they said about texts doesn't count. One who
 * opted out of WhatsApp hears from the business again only once they write
 * again, or to confirm the opt-out itself. A blocked contact gets nothing.
 */
export async function whatsappReachInTransaction(tx: DatabaseTransaction, input: { businessId: string; conversationId: string; complianceReply?: boolean }): Promise<{ ok: true; to: string; from: string } | { ok: false; reason: SmsHoldReason }> {
  const held = (reason: SmsHoldReason) => ({ ok: false as const, reason });
  const [contact] = await tx.select({ phone: contacts.phone, userId: contacts.whatsappUserId, blockedAt: contacts.operatorBlockedAt, optedOutAt: contacts.whatsappOptedOutAt })
    .from(conversations)
    .innerJoin(contacts, and(eq(contacts.id, conversations.contactId), eq(contacts.businessId, input.businessId)))
    .where(and(eq(conversations.id, input.conversationId), eq(conversations.businessId, input.businessId)))
    .limit(1);
  const party = contact?.phone ?? contact?.userId;
  if (!contact || !party) return held("no_phone");
  if (contact.blockedAt) return held("blocked");
  const [last] = await tx.select({ at: messages.createdAt }).from(messages)
    .where(and(eq(messages.businessId, input.businessId), eq(messages.conversationId, input.conversationId), eq(messages.direction, "inbound"), eq(messages.channel, "whatsapp")))
    .orderBy(desc(messages.createdAt)).limit(1);
  if (contact.optedOutAt && !input.complianceReply && !(last && last.at > contact.optedOutAt)) return held("opted_out");
  if (!whatsappWindowOpen(last?.at)) return held("window_closed");
  const from = await onlineWhatsAppNumberInTransaction(tx, input);
  return from ? { ok: true, to: whatsappAddress(party), from: whatsappAddress(from) } : held("no_sender");
}

/**
 * Whether a WhatsApp chat's customer opted out of WhatsApp. The team may
 * answer whatever they write after that, but the receptionist answers them
 * again only once they send START (receive.ts).
 */
export async function whatsappOptedOutInTransaction(tx: DatabaseTransaction, input: { businessId: string; conversationId: string }): Promise<boolean> {
  const [contact] = await tx.select({ optedOutAt: contacts.whatsappOptedOutAt })
    .from(conversations)
    .innerJoin(contacts, and(eq(contacts.id, conversations.contactId), eq(contacts.businessId, input.businessId)))
    .where(and(eq(conversations.id, input.conversationId), eq(conversations.businessId, input.businessId)))
    .limit(1);
  return Boolean(contact?.optedOutAt);
}
