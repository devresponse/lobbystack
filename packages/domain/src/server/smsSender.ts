import { and, asc, desc, eq, sql } from "drizzle-orm";

import { billingAccounts, businesses, messages, phoneNumbers, providerEvents, type DatabaseTransaction } from "@lobbystack/db";

/**
 * LobbyStack's own verified number, which texts for every cloud business
 * that has no number of its own. No business owns it, so inbound texts to it
 * don't resolve to a business.
 */
export function sharedSmsSender(): string | null {
  return process.env.TWILIO_ALERT_SMS_FROM?.trim() || null;
}

/** Whether a number is the shared sender. */
export function isSharedSmsSender(phone: string | null | undefined): boolean {
  const shared = sharedSmsSender();
  return Boolean(shared && phone === shared);
}

/**
 * A business's own number for texts: its newest active SMS-enabled number.
 * A replaced number stays active until its release, so one that isn't being
 * released comes first, after `texted` while that is one of them. Null when
 * the business has none.
 */
export async function businessSmsNumber(tx: DatabaseTransaction, businessId: string, texted?: string | null): Promise<string | null> {
  return (await tx.select({ e164: phoneNumbers.e164 }).from(phoneNumbers)
    .where(and(eq(phoneNumbers.businessId, businessId), eq(phoneNumbers.status, "active"), eq(phoneNumbers.smsEnabled, true)))
    .orderBy(...(texted ? [desc(eq(phoneNumbers.e164, texted))] : []), sql`${phoneNumbers.reclaimScheduledAt} is not null`, desc(phoneNumbers.createdAt), asc(phoneNumbers.id))
    .limit(1))[0]?.e164 ?? null;
}

/**
 * The number a reply in a text conversation leaves from, the receptionist's
 * or the team's: the one the customer last texted, so it lands in the thread
 * they wrote in, while the business still texts from it; else
 * businessSmsNumber.
 */
export async function replySmsNumber(tx: DatabaseTransaction, input: { businessId: string; conversationId: string }): Promise<string | null> {
  const [last] = await tx.select({ to: sql<string | null>`${providerEvents.payload}->>'To'` }).from(messages)
    .leftJoin(providerEvents, and(eq(providerEvents.provider, "twilio"), eq(providerEvents.providerEventId, messages.providerMessageId)))
    .where(and(eq(messages.businessId, input.businessId), eq(messages.conversationId, input.conversationId), eq(messages.direction, "inbound"), eq(messages.channel, "sms")))
    .orderBy(desc(messages.createdAt)).limit(1);
  return await businessSmsNumber(tx, input.businessId, last?.to);
}

/**
 * The number a business texts from, for operator alerts and customer texts
 * alike (confirmations, reminders, cancellations and change codes): its own
 * number when it has one, so customers can reply to the business. A cloud
 * business without one texts from the shared sender, TWILIO_ALERT_SMS_FROM; a
 * self-hosted one has no sender. Self-hosted means the self-hosted plan, or,
 * without a billing account, a deployment mode other than cloud. Null when
 * there's no sender.
 */
export async function resolveSmsSender(tx: DatabaseTransaction, businessId: string): Promise<string | null> {
  const own = await businessSmsNumber(tx, businessId);
  if (own) return own;
  const account = (await tx.select({ plan: billingAccounts.plan }).from(billingAccounts).where(eq(billingAccounts.businessId, businessId)).limit(1))[0];
  const business = (await tx.select({ deploymentMode: businesses.deploymentMode }).from(businesses).where(eq(businesses.id, businessId)).limit(1))[0];
  const selfHosted = account?.plan ? account.plan === "self_hosted_standard" : business?.deploymentMode !== "cloud";
  return selfHosted ? null : sharedSmsSender();
}
