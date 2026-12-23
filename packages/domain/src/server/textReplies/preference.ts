import { and, eq, gt, isNull } from "drizzle-orm";

import { appointments, contacts, conversations, schedulerBookings, type DatabaseTransaction } from "@lobbystack/db";

import { recordSmsConsentAnswerInTransaction, type SmsConsentOnFile } from "../contactSmsConsent";

// The reminder question by text (docs/roadmap/sms-ai-replies.md, "Phase 2's
// sixth"): once a booking by text is made, the receptionist asks whether the
// customer wants texts about their appointments, as a call does, and its
// recordTextPreference tool tells the reply job the answer. The job saves it
// here, with the reply that confirms it, for the conversation's own number:
// the one that texted, never one the customer typed. STOP always wins, and a
// contact the business blocked stays blocked (recordSmsConsentAnswerInTransaction).

/** Where an answer given by text comes from, as the contact's page and its consent event show it. */
export const TEXT_PREFERENCE_SOURCE = "assistant:text_preference";

/**
 * Whether a visit the contact booked by text is still to come: a booking
 * whose reply had no room for the question leaves it to the next reply. One
 * in Cal.com or Calendly asks nothing: they confirm and remind by email.
 */
export async function hasTextBookingAheadInTransaction(tx: DatabaseTransaction, input: { businessId: string; contactId: string; now: Date }): Promise<boolean> {
  const [booking] = await tx.select({ id: appointments.id }).from(appointments)
    .leftJoin(schedulerBookings, and(eq(schedulerBookings.appointmentId, appointments.id), eq(schedulerBookings.businessId, appointments.businessId)))
    .where(and(eq(appointments.businessId, input.businessId), eq(appointments.contactId, input.contactId), eq(appointments.sourceChannel, "sms"), eq(appointments.status, "confirmed"), gt(appointments.startsAt, input.now), isNull(schedulerBookings.appointmentId)))
    .limit(1);
  return booking !== undefined;
}

/**
 * Saves the answer the customer texted about texts about their appointments,
 * for the text conversation's contact, with a consent event. Returns the
 * answer on file afterwards, or null when the conversation has no contact
 * with a number.
 */
export async function saveTextPreferenceInTransaction(tx: DatabaseTransaction, input: { businessId: string; conversationId: string; answer: "agreed" | "declined" }): Promise<SmsConsentOnFile | null> {
  // Locked, so a STOP that lands meanwhile is either seen here or applied after, and wins either way.
  const [contact] = await tx.select({ id: contacts.id, phone: contacts.phone, smsConsentStatus: contacts.smsConsentStatus, operatorBlockedAt: contacts.operatorBlockedAt })
    .from(conversations)
    .innerJoin(contacts, and(eq(contacts.id, conversations.contactId), eq(contacts.businessId, input.businessId)))
    .where(and(eq(conversations.id, input.conversationId), eq(conversations.businessId, input.businessId), eq(conversations.channel, "sms")))
    .limit(1)
    .for("update");
  if (!contact?.phone) return null;
  return await recordSmsConsentAnswerInTransaction(tx, { businessId: input.businessId, contactId: contact.id, phone: contact.phone, contact, answer: input.answer, source: TEXT_PREFERENCE_SOURCE });
}
