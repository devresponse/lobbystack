import { randomInt, randomUUID } from "node:crypto";

import { and, asc, eq, sql } from "drizzle-orm";
import { auditLogs, businessMemberships, businesses, contacts, conversations, createDatabaseClient, messages, operatorNotificationDeliveries, outboxMessages, phoneNumbers, textReplySettings, users, whatsappSenders, withBusinessTransaction, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { parseWhatsAppAddress, whatsappAddress, type TextMedia } from "@lobbystack/shared";

import { appendMessage } from "../conversations";
import { claimSmsDelivery, loadSmsDeliveryTarget } from "../sms";
import { receiveInboundWhatsApp } from "./receive";

// What the WhatsApp integration tests share: a client on a dedicated local
// test database, a transaction that always rolls back, the database roles, and
// a business with a WhatsApp number. Not used outside tests.

export type TestClient = ReturnType<typeof createDatabaseClient>;

/** A client on LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL, or undefined when it isn't set so the suite skips. */
export function whatsappTestClient(): TestClient | undefined {
  const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
  if (!testUrl) return undefined;
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) {
    throw new Error("WhatsApp integration tests require a dedicated local test database.");
  }
  return createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl });
}

export async function rollbackTest(client: TestClient, run: (tx: DatabaseTransaction) => Promise<void>) {
  const rollback = new Error("rollback test fixture");
  try {
    await client.db.transaction(async (tx) => {
      // Alerts and saved messages read the billing account: wait out a
      // billing storage test's DDL instead of deadlocking with it.
      await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext('lobbystack.billing_catalog'))`);
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

export async function asWorker(tx: DatabaseTransaction) { await tx.execute(sql`reset role`); await tx.execute(sql`reset session authorization`); await tx.execute(sql`set local session authorization lobbystack_worker`); }
export async function asApp(tx: DatabaseTransaction) { await tx.execute(sql`reset session authorization`); await tx.execute(sql`set local role lobbystack_app`); }
export async function asOwner(tx: DatabaseTransaction) { await tx.execute(sql`reset role`); await tx.execute(sql`reset session authorization`); }

/** A Canadian local number in Vancouver's 604 area code. */
export const vancouverNumber = () => `+1604${randomInt(2, 10)}${String(randomInt(0, 1_000_000)).padStart(6, "0")}`;
/** A customer's user ID for the business, as WhatsApp gives a customer who hides their number. */
export const whatsappUserId = () => `CA.${randomInt(1_000_000_000, 9_999_999_999)}`;
export const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

/** A message as the webhook hands it over: from a number, or a user ID when the customer hides it. */
export type TestWhatsAppMessage = { from: string; userId?: string; profileName?: string; body?: string; sid?: string; to?: string; media?: TextMedia[]; replies?: boolean };

/**
 * A business with an owner who gets alerts by email, and a phone number that
 * is its WhatsApp number too, online unless said. Answer WhatsApp is always,
 * and Answer texts off, unless said.
 */
export async function seedWhatsAppShop(tx: DatabaseTransaction, options: { whatsappMode?: "off" | "always"; mode?: "off" | "always"; sender?: "online" | "offline" | "none" } = {}) {
  await asOwner(tx);
  const businessId = randomUUID();
  await tx.insert(businesses).values({ id: businessId, slug: businessId, name: "Maple Dental", timezone: "America/Vancouver", businessType: "test", telemetryEnabled: false });
  const owner = randomUUID();
  const email = `owner.${owner}@example.test`;
  await tx.insert(users).values({ id: owner, email, normalizedEmail: email });
  await tx.insert(businessMemberships).values({ businessId, userId: owner, role: "business_owner" });
  const number = vancouverNumber();
  await tx.insert(phoneNumbers).values({ businessId, e164: number });
  if (options.sender !== "none") await tx.insert(whatsappSenders).values({ businessId, e164: number, status: options.sender ?? "online" });
  await tx.insert(textReplySettings).values({ businessId, mode: options.mode ?? "off", whatsappMode: options.whatsappMode ?? "always" });
  const db = tx as unknown as Database;
  return {
    db, businessId, owner, number,
    /** Runs as the owner signed in to the dashboard, as its routes do. */
    async asOperator<T>(run: (tx: DatabaseTransaction) => Promise<T>) {
      await asApp(tx);
      return await withBusinessTransaction(db, { businessId, userId: owner, actorType: "operator" }, run);
    },
    async receive(message: TestWhatsAppMessage) {
      await asWorker(tx);
      return await receiveInboundWhatsApp({ db }, inboundWhatsApp(businessId, number, message));
    },
    /** A customer's open WhatsApp chat that holds one message, sent when said (a minute ago), with a contact known by their number or, when hidden, their ID. */
    async chat(options: { from?: string; at?: Date; body?: string } = {}) {
      await asOwner(tx);
      const from = options.from ?? vancouverNumber();
      const contactId = randomUUID();
      const conversationId = randomUUID();
      await tx.insert(contacts).values({ id: contactId, businessId, ...(from.startsWith("+") ? { phone: from } : { whatsappUserId: from }) });
      await tx.insert(conversations).values({ id: conversationId, businessId, contactId, channel: "whatsapp" });
      const messageId = await this.insert(conversationId, { body: options.body ?? "Are you open Saturday?", direction: "inbound", at: options.at ?? minutesAgo(1) });
      return { contactId, conversationId, messageId, from, keys: { businessId, conversationId, messageId, receptionistId: null, channel: "whatsapp" as const } };
    },
    /** A message of a conversation, at a time of its own: everything a test's transaction saves is otherwise from the same moment. */
    async insert(conversationId: string, values: { body: string; direction: "inbound" | "outbound"; at: Date; channel?: "sms" | "whatsapp"; aiGenerated?: boolean; sentByUserId?: string; status?: string; providerStatus?: string; providerMessageId?: string; media?: TextMedia[] }) {
      await asOwner(tx);
      const { at, ...row } = values;
      const [saved] = await tx.insert(messages).values({ businessId, conversationId, channel: "whatsapp", status: values.direction === "inbound" ? "received" : "sent", ...row, createdAt: at }).returning({ id: messages.id });
      return saved!.id;
    },
    /** A team member's reply from Messages, which posts every text channel's as "sms". */
    async write(conversationId: string, body = "Yes, from 9 to 1.") {
      await asApp(tx);
      return await appendMessage({ db }, { businessId, conversationId, body, direction: "outbound", channel: "sms", userId: owner });
    },
    /** What the worker sends for a saved message, or why it holds it. */
    async send(messageId: string) {
      await asWorker(tx);
      if (!await claimSmsDelivery({ db }, { businessId, messageId })) throw new Error("The message could not be claimed.");
      return await loadSmsDeliveryTarget(db, { businessId, messageId });
    },
    async contacts() {
      await asOwner(tx);
      return await tx.select({ id: contacts.id, name: contacts.name, phone: contacts.phone, userId: contacts.whatsappUserId, profileName: contacts.whatsappProfileName, optedOutAt: contacts.whatsappOptedOutAt, blockedAt: contacts.operatorBlockedAt, smsConsent: contacts.smsConsentStatus }).from(contacts).where(eq(contacts.businessId, businessId)).orderBy(asc(contacts.createdAt), asc(contacts.id));
    },
    async conversations() {
      await asOwner(tx);
      return await tx.select({ id: conversations.id, contactId: conversations.contactId, channel: conversations.channel, state: conversations.automationState, receptionistId: conversations.receptionistId, archivedAt: conversations.archivedAt, teamRequestedAt: conversations.teamRequestedAt }).from(conversations).where(eq(conversations.businessId, businessId)).orderBy(asc(conversations.createdAt), asc(conversations.id));
    },
    async thread() {
      await asOwner(tx);
      return await tx.select({ id: messages.id, conversationId: messages.conversationId, direction: messages.direction, channel: messages.channel, body: messages.body, status: messages.status, providerStatus: messages.providerStatus, aiGenerated: messages.aiGenerated }).from(messages).where(eq(messages.businessId, businessId)).orderBy(asc(messages.createdAt), asc(messages.direction));
    },
    async alerts() {
      await asOwner(tx);
      return (await tx.select({ subject: operatorNotificationDeliveries.subject }).from(operatorNotificationDeliveries).where(and(eq(operatorNotificationDeliveries.businessId, businessId), eq(operatorNotificationDeliveries.channel, "email"))).orderBy(asc(operatorNotificationDeliveries.createdAt), asc(operatorNotificationDeliveries.eventKey))).map((row) => row.subject);
    },
    async outbox(topic: string) {
      await asOwner(tx);
      return await tx.select({ aggregateId: outboxMessages.aggregateId, payload: outboxMessages.payload, availableAt: outboxMessages.availableAt }).from(outboxMessages).where(and(eq(outboxMessages.businessId, businessId), eq(outboxMessages.topic, topic)));
    },
    async audit() {
      await asOwner(tx);
      return await tx.select({ eventType: auditLogs.eventType, entityId: auditLogs.entityId, payload: auditLogs.payload }).from(auditLogs).where(eq(auditLogs.businessId, businessId)).orderBy(asc(auditLogs.createdAt));
    },
  };
}
export type WhatsAppShop = Awaited<ReturnType<typeof seedWhatsAppShop>>;

/** What the webhook route gives the domain for a message to a business's number. */
export function inboundWhatsApp(businessId: string, number: string, message: TestWhatsAppMessage): Parameters<typeof receiveInboundWhatsApp>[1] {
  const from = parseWhatsAppAddress(whatsappAddress(message.from));
  if (!from) throw new Error(`Not a WhatsApp customer: ${message.from}`);
  const providerMessageId = message.sid ?? `SM${randomUUID().replaceAll("-", "")}`;
  return {
    businessId,
    providerMessageId,
    from,
    ...(message.userId ? { userId: message.userId } : {}),
    ...(message.profileName ? { profileName: message.profileName } : {}),
    to: message.to ?? number,
    body: message.body ?? "Do you take new patients?",
    payload: { To: whatsappAddress(message.to ?? number), MessageSid: providerMessageId },
    ...(message.media ? { media: message.media } : {}),
    replies: message.replies ?? false,
  };
}
