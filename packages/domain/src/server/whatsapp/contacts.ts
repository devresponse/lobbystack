import { and, eq, inArray, or } from "drizzle-orm";

import { auditLogs, contacts, conversations, type DatabaseTransaction } from "@lobbystack/db";
import type { WhatsAppParty } from "@lobbystack/shared";

// Whose WhatsApp message it is (docs/features/whatsapp.md#contacts). WhatsApp
// gives every customer a user ID for the business, and their number too unless
// they hide it behind a username, so a contact is known by either and gets the
// other once a message brings both.

/** What a message's contact decides: whether it's blocked, or opted out of WhatsApp. */
export type WhatsAppContact = { id: string; blockedAt: Date | null; optedOutAt: Date | null };

const contactColumns = { id: contacts.id, operatorBlockedAt: contacts.operatorBlockedAt, whatsappOptedOutAt: contacts.whatsappOptedOutAt, name: contacts.name, phone: contacts.phone, whatsappUserId: contacts.whatsappUserId, whatsappProfileName: contacts.whatsappProfileName };

/** A WhatsApp conversation's contact, locked until the caller's transaction ends. Take it before the conversation, as a message that comes in does. */
export async function lockWhatsAppContactInTransaction(tx: DatabaseTransaction, input: { businessId: string; conversationId: string }): Promise<WhatsAppContact | undefined> {
  const ofConversation = tx.select({ id: conversations.contactId }).from(conversations).where(and(eq(conversations.id, input.conversationId), eq(conversations.businessId, input.businessId)));
  const [contact] = await tx.select({ id: contacts.id, blockedAt: contacts.operatorBlockedAt, optedOutAt: contacts.whatsappOptedOutAt }).from(contacts).where(and(eq(contacts.businessId, input.businessId), inArray(contacts.id, ofConversation))).for("update");
  return contact;
}

const PROFILE_NAME_MAX_CHARACTERS = 120;

/** A profile name as the dashboard shows it: one line without control or text-direction characters, and not too long. Null when nothing anyone can see is left, as of a name set to blank characters. */
function cleanProfileName(value: string | undefined): string | null {
  const line = [...(value ?? "").replace(/[\p{Cc}\s\u202a-\u202e\u2066-\u2069]+/gu, " ").trim()].slice(0, PROFILE_NAME_MAX_CHARACTERS).join("").trim();
  return /[^\p{Default_Ignorable_Code_Point}\s\u2800]/u.test(line) ? line : null;
}

/**
 * The business's contact for a WhatsApp customer, created when missing and
 * locked until the caller's transaction ends, so a customer's messages that
 * come at once take turns. Their number finds it first, then their user ID.
 * When the two are different contacts, as for a caller who first wrote with
 * their number hidden, the number's contact takes over the ID, the WhatsApp
 * chats, the opt-out and the block, with an audit row. The other stays, since
 * an appointment or a file may still point to it, but keeps an opt-out and a
 * block only with a number of its own to hold them for. A name a person gave
 * either contact stays, and until someone gives one, the contact goes by the
 * profile's. The profile's name is kept apart from a given one only while the
 * two differ, so a contact's name is the profile's when they are equal.
 */
export async function findOrCreateWhatsAppContactInTransaction(tx: DatabaseTransaction, input: { businessId: string; from: WhatsAppParty; userId?: string | undefined; profileName?: string | undefined }): Promise<{ contact: WhatsAppContact; created: boolean }> {
  const phone = "phone" in input.from ? input.from.phone : null;
  const userId = input.userId ?? ("userId" in input.from ? input.from.userId : null);
  const profileName = cleanProfileName(input.profileName);
  const own = (id: string) => and(eq(contacts.id, id), eq(contacts.businessId, input.businessId));
  const matches = or(phone ? eq(contacts.phone, phone) : undefined, userId ? eq(contacts.whatsappUserId, userId) : undefined);
  // The contact the user ID leaves. The second try no longer finds it by that ID, so it's kept from the first.
  let other: Pick<typeof contacts.$inferSelect, keyof typeof contactColumns> | undefined;
  // Twice: a contact another message is creating right now is found once that message is saved.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const known = await tx.select(contactColumns).from(contacts).where(and(eq(contacts.businessId, input.businessId), matches)).orderBy(contacts.id).for("update");
    const holder = userId ? known.find((row) => row.whatsappUserId === userId) : undefined;
    const contact = phone ? known.find((row) => row.phone === phone) ?? (holder?.phone === null ? holder : undefined) : holder;
    if (holder && holder !== contact) other = holder;
    // A user ID is one contact's in a business, so the other lets go of it first.
    if (other) await tx.update(contacts).set({ whatsappUserId: null, ...(other.phone === null ? { whatsappOptedOutAt: null, operatorBlockedAt: null } : {}), updatedAt: new Date() }).where(own(other.id));
    // The name a person gave either contact, not just its profile's.
    const given = [contact, other].find((row) => row?.name?.trim() && row.name !== row.whatsappProfileName)?.name;
    const profile = profileName ?? contact?.whatsappProfileName ?? other?.whatsappProfileName ?? null;
    const next = {
      name: given ?? profile,
      phone: contact?.phone ?? phone,
      whatsappUserId: userId ?? contact?.whatsappUserId ?? null,
      whatsappProfileName: profile === given ? null : profile,
      whatsappOptedOutAt: contact?.whatsappOptedOutAt ?? other?.whatsappOptedOutAt ?? null,
      operatorBlockedAt: contact?.operatorBlockedAt ?? other?.operatorBlockedAt ?? null,
    };
    let id = contact?.id;
    if (!contact) id = (await tx.insert(contacts).values({ businessId: input.businessId, ...next }).onConflictDoNothing().returning({ id: contacts.id }))[0]?.id;
    else if ((Object.keys(next) as Array<keyof typeof next>).some((key) => next[key] !== contact[key])) await tx.update(contacts).set({ ...next, updatedAt: new Date() }).where(own(contact.id));
    if (!id) continue;
    if (other) {
      await tx.update(conversations).set({ contactId: id }).where(and(eq(conversations.businessId, input.businessId), eq(conversations.contactId, other.id), eq(conversations.channel, "whatsapp")));
      await tx.insert(auditLogs).values({ businessId: input.businessId, eventType: "contact.whatsapp_joined", entityType: "contact", entityId: id, payload: { fromContactId: other.id, blocked: other.operatorBlockedAt !== null, optedOut: other.whatsappOptedOutAt !== null } });
    }
    return { contact: { id, blockedAt: next.operatorBlockedAt, optedOutAt: next.whatsappOptedOutAt }, created: !contact };
  }
  throw new Error("The WhatsApp contact could not be created.");
}
