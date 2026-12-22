import { and, eq, sql } from "drizzle-orm";
import { parsePhoneNumberFromString } from "libphonenumber-js/min";

import { auditLogs, whatsappSenders, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";
import { parseWhatsAppAddress, whatsappAddress } from "@lobbystack/shared";

import type { DomainContext } from "../context";
import { isUniqueViolation } from "../requestHelpers";

// A business's WhatsApp number (docs/features/whatsapp.md): registered as a
// sender in the deployment's Twilio account, and linked to the business by the
// operator (scripts/whatsapp-sender.ts), never by its team.

export type WhatsAppSenderStatus = (typeof whatsappSenders.$inferSelect)["status"];
export type WhatsAppSender = { number: string; displayName: string | null; status: WhatsAppSenderStatus; providerSenderId: string | null };

const senderColumns = { number: whatsappSenders.e164, displayName: whatsappSenders.displayName, status: whatsappSenders.status, providerSenderId: whatsappSenders.providerSenderId };

/** The business's WhatsApp number, online or not. Null when none is linked. */
export async function whatsappSenderInTransaction(tx: DatabaseTransaction, input: { businessId: string }): Promise<WhatsAppSender | null> {
  const [sender] = await tx.select(senderColumns).from(whatsappSenders).where(eq(whatsappSenders.businessId, input.businessId)).limit(1);
  return sender ?? null;
}

/** The number the business's WhatsApp messages go out from. Null until one is linked and online. */
export async function onlineWhatsAppNumberInTransaction(tx: DatabaseTransaction, input: { businessId: string }): Promise<string | null> {
  const sender = await whatsappSenderInTransaction(tx, input);
  return sender?.status === "online" ? sender.number : null;
}

const takenNumber = () => new Error("Another business has that number.");

/**
 * Links a WhatsApp number to a business, in place of the one it had, so
 * messages to it land in the business's Messages and its replies go out from
 * it. Naming the same number again changes only what is given. Refuses a
 * number that can't exist, such as one a digit short, one that is another open
 * business's, on WhatsApp or as its phone number, and one a closed business
 * still has on WhatsApp.
 */
export async function linkWhatsAppSender(
  context: DomainContext,
  input: { businessId: string; number: string; providerSenderId?: string | undefined; displayName?: string | undefined; status?: WhatsAppSenderStatus | undefined },
): Promise<WhatsAppSender> {
  const party = parseWhatsAppAddress(whatsappAddress(input.number));
  if (!party || !("phone" in party) || !parsePhoneNumberFromString(party.phone)?.isValid()) throw new Error(`Give the whole number, with its country code and no spaces, such as +16045550100, not "${input.number}".`);
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const owner = (await tx.execute<{ business_id: string | null }>(sql`select app.resolve_business_by_whatsapp_number(${party.phone}) as business_id`)).rows[0]?.business_id;
    if (owner && owner !== input.businessId) throw takenNumber();
    const current = await whatsappSenderInTransaction(tx, input);
    const kept = current?.number === party.phone ? current : null;
    const values = { e164: party.phone, providerSenderId: input.providerSenderId ?? kept?.providerSenderId ?? null, displayName: input.displayName ?? kept?.displayName ?? null, status: input.status ?? kept?.status ?? "online" };
    const [linked] = await tx.insert(whatsappSenders).values({ businessId: input.businessId, ...values })
      .onConflictDoUpdate({ target: whatsappSenders.businessId, set: { ...values, updatedAt: new Date() } })
      .returning({ id: whatsappSenders.id, ...senderColumns })
      // A closed business's number resolves to nobody, but the link stays its own.
      .catch((error: unknown) => { throw isUniqueViolation(error, "whatsapp_senders_e164_unique") ? takenNumber() : error; });
    if (!linked) throw new Error("The WhatsApp number could not be linked.");
    const { id, ...sender } = linked;
    await tx.insert(auditLogs).values({ businessId: input.businessId, eventType: "whatsapp_sender.linked", entityType: "whatsapp_sender", entityId: id, payload: { number: sender.number, status: sender.status, ...(current && !kept ? { replaced: current.number } : {}) } });
    return sender;
  });
}

/** Takes the business's WhatsApp number away: it answers nobody there, and its conversations stay in Messages. False when it had none. */
export async function unlinkWhatsAppSender(context: DomainContext, input: { businessId: string }): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => await unlinkInTransaction(tx, input));
}

/**
 * Unlinks a number the app gave back to Twilio, when it is the business's
 * WhatsApp number too: whoever gets it next could be another business, whose
 * customers' messages would land here. False when it isn't.
 */
export async function unlinkReleasedWhatsAppNumberInTransaction(tx: DatabaseTransaction, input: { businessId: string; number: string }): Promise<boolean> {
  return await unlinkInTransaction(tx, { ...input, reason: "number_released" });
}

async function unlinkInTransaction(tx: DatabaseTransaction, input: { businessId: string; number?: string; reason?: string }): Promise<boolean> {
  const [unlinked] = await tx.delete(whatsappSenders).where(and(eq(whatsappSenders.businessId, input.businessId), input.number ? eq(whatsappSenders.e164, input.number) : undefined)).returning({ id: whatsappSenders.id, number: whatsappSenders.e164 });
  if (!unlinked) return false;
  await tx.insert(auditLogs).values({ businessId: input.businessId, eventType: "whatsapp_sender.unlinked", entityType: "whatsapp_sender", entityId: unlinked.id, payload: { number: unlinked.number, ...(input.reason ? { reason: input.reason } : {}) } });
  return true;
}
