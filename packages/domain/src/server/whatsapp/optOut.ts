import { and, eq, sql } from "drizzle-orm";

import { auditLogs, contacts, type DatabaseTransaction } from "@lobbystack/db";

import { insertMessageInTransaction } from "../conversations";
import type { WhatsAppContact } from "./contacts";

// Opting out of WhatsApp messages (docs/features/whatsapp.md#opt-out), apart
// from the consent to texts: a STOP here leaves texts as they are, and one by
// text leaves WhatsApp as it is.

/**
 * Opts a contact out of WhatsApp messages, or back in, with an audit row that
 * says what asked for it, and sends the one confirmation. Nothing happens to
 * one who already is, and a blocked contact gets no confirmation.
 */
export async function setWhatsAppOptOutInTransaction(tx: DatabaseTransaction, input: { businessId: string; conversationId: string; contact: WhatsAppContact; optedOut: boolean; source: string; confirmation: string }): Promise<void> {
  const { businessId, contact } = input;
  if (input.optedOut === (contact.optedOutAt !== null)) return;
  // The database's clock, as the messages' own times: a message is written after the opt-out only if it came later than the one that asked.
  await tx.update(contacts).set({ whatsappOptedOutAt: input.optedOut ? sql`now()` : null, updatedAt: new Date() }).where(and(eq(contacts.id, contact.id), eq(contacts.businessId, businessId)));
  await tx.insert(auditLogs).values({ businessId, eventType: input.optedOut ? "contact.whatsapp_opted_out" : "contact.whatsapp_opted_in", entityType: "contact", entityId: contact.id, payload: { source: input.source } });
  if (contact.blockedAt) return;
  // Saved like any automatic reply, which the receptionist never reads back, and sent though the customer opted out.
  await insertMessageInTransaction(tx, { businessId, conversationId: input.conversationId, body: input.confirmation, direction: "outbound", channel: "whatsapp", providerStatus: "compliance_reply" });
}
