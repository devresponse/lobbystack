import { and, desc, eq, sql } from "drizzle-orm";

import { conversations, providerEvents, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";
import type { TextMedia, WhatsAppParty } from "@lobbystack/shared";

import type { DomainContext } from "../context";
import { insertMessageInTransaction } from "../conversations";
import { emitWebhookEventInTransaction } from "../publicApi/webhooks";
import { normalizeSmsKeyword } from "../sms";
import { textCodeInTransaction } from "../textCodes";
import { queueUnansweredAlertInTransaction } from "../textReplies/job";
import { prepareTextReplyInTransaction } from "../textReplies/prepare";
import { findOrCreateWhatsAppContactInTransaction } from "./contacts";
import { isWhatsAppStart, isWhatsAppStop, WHATSAPP_START_REPLY, whatsappStopLanguage, whatsappStopReply } from "./keywords";
import { setWhatsAppOptOutInTransaction } from "./optOut";

// A customer's WhatsApp message, from its webhook (docs/features/whatsapp.md):
// receiveInboundSms's steps, on a conversation of its own.

export type InboundWhatsApp = {
  businessId: string;
  /** Twilio's SID for the message, which it's saved once by. */
  providerMessageId: string;
  /** Who wrote: their number, or their user ID when they hide it. */
  from: WhatsAppParty;
  /** Their user ID, which comes with a number too. */
  userId?: string | undefined;
  profileName?: string | undefined;
  /** The business's number they wrote to. */
  to: string;
  body: string;
  payload: Record<string, unknown>;
  /** The picture or file it came with, by its SID at Twilio (twilioInboundMedia). */
  media?: ReadonlyArray<TextMedia> | undefined;
  /** The deployment's AI_WHATSAPP_REPLIES_ENABLED: with it on, a message the business answers queues the reply job instead of the alert. */
  replies?: boolean | undefined;
};

/**
 * Saves the message in the customer's open WhatsApp conversation, or a new
 * one, and says who answers it: the receptionist, through the reply job the
 * texts have, or the team, through an alert once a chat
 * (queueUnansweredAlertInTransaction). STOP and START opt the customer out of
 * WhatsApp and back in, and one who opted out and writes something else gets
 * a person, not the receptionist. A blocked contact's messages are kept and
 * nobody hears of them. A message Twilio delivers again changes nothing.
 */
export async function receiveInboundWhatsApp(context: DomainContext, input: InboundWhatsApp): Promise<{ messageId?: string; duplicate: boolean }> {
  const { businessId } = input;
  return await withBusinessTransaction(context.db, { businessId, actorType: "worker" }, async (tx) => {
    const [event] = await tx.insert(providerEvents).values({ provider: "twilio", providerEventId: input.providerMessageId, eventType: "whatsapp.received", businessId, payload: input.payload, status: "processed" })
      .onConflictDoNothing({ target: [providerEvents.provider, providerEvents.providerEventId] }).returning({ id: providerEvents.id });
    if (!event) return { duplicate: true };
    const { contact, created } = await findOrCreateWhatsAppContactInTransaction(tx, input);
    // A contact who hides their number has nothing to reach them by, so as for a call with its number withheld, no event announces them.
    if (created && "phone" in input.from) await emitWebhookEventInTransaction(tx, { businessId, type: "contact.created", resourceId: contact.id });
    const conversationId = await openConversationInTransaction(tx, { ...input, contactId: contact.id });
    const messageId = await insertMessageInTransaction(tx, { businessId, conversationId, body: input.body, direction: "inbound", channel: "whatsapp", providerMessageId: input.providerMessageId, media: input.media });
    if (!messageId) return { duplicate: true };
    await emitWebhookEventInTransaction(tx, { businessId, type: "text.received", resourceId: messageId });

    const stop = isWhatsAppStop(input.body);
    if (stop || (contact.optedOutAt !== null && isWhatsAppStart(input.body))) {
      await setWhatsAppOptOutInTransaction(tx, { businessId, conversationId, contact, optedOut: stop, source: `keyword:${normalizeSmsKeyword(input.body)}`, confirmation: stop ? whatsappStopReply(whatsappStopLanguage(input.body)) : WHATSAPP_START_REPLY });
    } else if (!contact.blockedAt) {
      const answering = input.replies === true && contact.optedOutAt === null
        && await prepareTextReplyInTransaction(tx, { businessId, conversationId, messageId, to: input.to, hasMedia: Boolean(input.media?.length), channel: "whatsapp" });
      if (!answering) await queueUnansweredAlertInTransaction(tx, { businessId, conversationId, messageId, channel: "whatsapp" });
    }
    return { messageId, duplicate: false };
  });
}

/**
 * The customer's open WhatsApp conversation, or a new one. As for a text, a
 * new one is the receptionist's whose number they wrote to, the default's for
 * a number that is only on WhatsApp, and a message with a sign's code or a
 * listing's MLS® number takes the conversation to the one it names.
 */
async function openConversationInTransaction(tx: DatabaseTransaction, input: { businessId: string; contactId: string; to: string; body: string }): Promise<string> {
  const { businessId } = input;
  const coded = await textCodeInTransaction(tx, { businessId, bodies: [input.body] });
  const named = coded ? sql`app.effective_receptionist(${businessId}::uuid, ${coded.receptionistId}::uuid)` : undefined;
  const [open] = await tx.select({ id: conversations.id }).from(conversations)
    .where(and(eq(conversations.businessId, businessId), eq(conversations.contactId, input.contactId), eq(conversations.channel, "whatsapp"), eq(conversations.status, "open")))
    .orderBy(desc(conversations.updatedAt)).limit(1);
  if (open) {
    if (named) await tx.update(conversations).set({ receptionistId: named }).where(and(eq(conversations.id, open.id), eq(conversations.businessId, businessId)));
    return open.id;
  }
  const ofNumber = sql`(select app.effective_receptionist(number.business_id, number.receptionist_id) from public.phone_numbers number where number.business_id = ${businessId}::uuid and number.e164 = ${input.to} and number.status <> 'reclaimed' order by number.created_at desc, number.id limit 1)`;
  const [created] = await tx.insert(conversations).values({ businessId, contactId: input.contactId, channel: "whatsapp", status: "open", automationState: "ai_active", receptionistId: named ?? ofNumber }).returning({ id: conversations.id });
  if (!created) throw new Error("The WhatsApp conversation could not be created.");
  return created.id;
}
