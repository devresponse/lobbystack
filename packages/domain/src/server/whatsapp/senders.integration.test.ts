import { randomInt, randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { auditLogs, businessMemberships, businesses, contacts, createDatabaseClient, phoneNumbers, textReplySettings, users, whatsappSenders, withBusinessTransaction, type Database, type DatabaseTransaction } from "@lobbystack/db";

import { linkWhatsAppSender, unlinkReleasedWhatsAppNumberInTransaction, unlinkWhatsAppSender, whatsappSenderInTransaction } from "./senders";

// A business's WhatsApp number (migration 0194): who links it, who reads it,
// and which business a message to it reaches, with the app's and the worker's
// roles.

// Explicit opt-in only; never fall back to DATABASE_URL or load an env file.
const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) {
    throw new Error("WhatsApp integration tests require a dedicated local test database.");
  }
}
const client = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); });

async function rollbackTest(run: (tx: DatabaseTransaction) => Promise<void>) {
  const rollback = new Error("rollback test fixture");
  try {
    await client!.db.transaction(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

async function asWorker(tx: DatabaseTransaction) { await tx.execute(sql`reset role`); await tx.execute(sql`reset session authorization`); await tx.execute(sql`set local session authorization lobbystack_worker`); }
async function asApp(tx: DatabaseTransaction) { await tx.execute(sql`reset session authorization`); await tx.execute(sql`set local role lobbystack_app`); }
async function asOwner(tx: DatabaseTransaction) { await tx.execute(sql`reset role`); await tx.execute(sql`reset session authorization`); }

const localNumber = () => `+1604${randomInt(2, 10)}${String(randomInt(0, 1_000_000)).padStart(6, "0")}`;

async function seed(tx: DatabaseTransaction, options: { status?: "active" | "canceled" } = {}) {
  await asOwner(tx);
  const businessId = randomUUID();
  await tx.insert(businesses).values({ id: businessId, slug: businessId, name: "Maple Dental", timezone: "America/Vancouver", businessType: "test", telemetryEnabled: false, status: options.status ?? "active" });
  const owner = randomUUID();
  const email = `owner.${owner}@example.test`;
  await tx.insert(users).values({ id: owner, email, normalizedEmail: email });
  await tx.insert(businessMemberships).values({ businessId, userId: owner, role: "business_owner" });
  const number = localNumber();
  await tx.insert(phoneNumbers).values({ businessId, e164: number });
  const db = tx as unknown as Database;
  const asOperator = async <T>(run: (appTx: DatabaseTransaction) => Promise<T>) => { await asApp(tx); return await withBusinessTransaction(db, { businessId, userId: owner, actorType: "operator" }, run); };
  const link = async (values: { number: string; providerSenderId?: string; displayName?: string; status?: "pending" | "online" | "offline" }) => { await asWorker(tx); return await linkWhatsAppSender({ db }, { businessId, ...values }); };
  const unlink = async () => { await asWorker(tx); return await unlinkWhatsAppSender({ db }, { businessId }); };
  return { db, businessId, owner, number, asOperator, link, unlink };
}

/** The business a message to a WhatsApp number reaches, as the webhook asks. */
async function reached(tx: DatabaseTransaction, number: string): Promise<string | null> {
  await asApp(tx);
  const result = await tx.execute<{ business_id: string | null }>(sql`select app.resolve_business_by_whatsapp_number(${number}) as business_id`);
  return result.rows[0]!.business_id;
}

/** Runs a statement in a savepoint and returns its error, so the test's transaction carries on. */
async function failure(tx: DatabaseTransaction, run: (inner: DatabaseTransaction) => Promise<unknown>): Promise<string> {
  try {
    await tx.transaction(async (inner) => { await run(inner); });
  } catch (error) {
    return String((error as { cause?: unknown }).cause ?? error);
  }
  return "no error";
}

describe.skipIf(!client)("a business's WhatsApp number", () => {
  it("is linked, changed and unlinked by the operator's script, each recorded, and read by the dashboard only", async () => {
    await rollbackTest(async (tx) => {
      const shop = await seed(tx);
      const read = async () => await shop.asOperator(async (appTx) => await whatsappSenderInTransaction(appTx, { businessId: shop.businessId }));
      expect(await read()).toBeNull();

      const spare = localNumber();
      await shop.link({ number: spare, providerSenderId: "XE0123456789abcdef0123456789abcdef", displayName: "Maple Dental" });
      expect(await read()).toEqual({ number: spare, displayName: "Maple Dental", status: "online", providerSenderId: "XE0123456789abcdef0123456789abcdef" });

      // One number a business: linking another replaces it, and what isn't given is kept only for the same number.
      await shop.link({ number: spare, status: "offline" });
      expect(await read()).toMatchObject({ number: spare, status: "offline", displayName: "Maple Dental" });
      await shop.link({ number: shop.number });
      expect(await read()).toEqual({ number: shop.number, displayName: null, status: "online", providerSenderId: null });

      expect(await shop.unlink()).toBe(true);
      expect(await shop.unlink()).toBe(false);
      expect(await read()).toBeNull();

      await asOwner(tx);
      const audit = await tx.select({ eventType: auditLogs.eventType, payload: auditLogs.payload }).from(auditLogs).where(and(eq(auditLogs.businessId, shop.businessId), eq(auditLogs.entityType, "whatsapp_sender")));
      expect(audit.map((row) => row.eventType).sort()).toEqual(["whatsapp_sender.linked", "whatsapp_sender.linked", "whatsapp_sender.linked", "whatsapp_sender.unlinked"]);
      expect(audit).toContainEqual({ eventType: "whatsapp_sender.linked", payload: { number: spare, status: "offline" } });
      expect(audit).toContainEqual({ eventType: "whatsapp_sender.linked", payload: { number: shop.number, status: "online", replaced: spare } });

      // Nobody on the team can point a number at their business.
      expect(await failure(tx, async (inner) => { await asApp(inner); await inner.execute(sql`select set_config('app.business_id', ${shop.businessId}, true), set_config('app.actor_type', 'operator', true), set_config('app.user_id', ${shop.owner}, true)`); await inner.insert(whatsappSenders).values({ businessId: shop.businessId, e164: localNumber() }); })).toMatch(/permission denied/);
    });
  });

  it("takes a message to a linked number to its business, and one to an unlinked number to the business that owns it", async () => {
    await rollbackTest(async (tx) => {
      const shop = await seed(tx);
      const other = await seed(tx);
      const spare = localNumber();
      expect(await reached(tx, spare)).toBeNull();
      expect(await reached(tx, shop.number)).toBe(shop.businessId);
      await shop.link({ number: spare });
      expect(await reached(tx, spare)).toBe(shop.businessId);
      expect(await reached(tx, other.number)).toBe(other.businessId);

      // A business that closed gets nothing on it.
      await asOwner(tx);
      await tx.update(businesses).set({ status: "canceled" }).where(eq(businesses.id, shop.businessId));
      expect(await reached(tx, spare)).toBeNull();
    });
  });

  it("refuses a number another business has, as its phone number or its WhatsApp number, and one that isn't a number", async () => {
    await rollbackTest(async (tx) => {
      const shop = await seed(tx);
      const other = await seed(tx);
      const spare = localNumber();
      await other.link({ number: spare });
      await expect(shop.link({ number: other.number })).rejects.toThrow("Another business has that number.");
      expect(await failure(tx, async (inner) => { await asWorker(inner); await linkWhatsAppSender({ db: inner as unknown as Database }, { businessId: shop.businessId, number: spare }); })).toMatch(/Another business has that number/);
      // The last is a digit short: messages to the real number would go nowhere.
      for (const number of ["604 555 0100", "+604", "+1604555010"]) await expect(shop.link({ number })).rejects.toThrow("Give the whole number, with its country code and no spaces, such as +16045550100");
      expect(await reached(tx, other.number)).toBe(other.businessId);
      expect(await reached(tx, spare)).toBe(other.businessId);

      // A closed business keeps its number until it is unlinked.
      await asOwner(tx);
      await tx.update(businesses).set({ status: "canceled" }).where(eq(businesses.id, other.businessId));
      expect(await failure(tx, async (inner) => { await asWorker(inner); await linkWhatsAppSender({ db: inner as unknown as Database }, { businessId: shop.businessId, number: spare }); })).toMatch(/Another business has that number/);
    });
  });

  it("goes with its phone number once the app gives that back to Twilio, so the next business with it gets its messages", async () => {
    await rollbackTest(async (tx) => {
      const shop = await seed(tx);
      const next = await seed(tx);
      await shop.link({ number: shop.number });
      const released = async (number: string) => {
        await asWorker(tx);
        return await withBusinessTransaction(tx as unknown as Database, { businessId: shop.businessId, actorType: "worker" }, async (inner) => await unlinkReleasedWhatsAppNumberInTransaction(inner, { businessId: shop.businessId, number }));
      };
      // Another number of the business's was given back: WhatsApp stays.
      expect(await released(localNumber())).toBe(false);
      expect(await reached(tx, shop.number)).toBe(shop.businessId);
      expect(await released(shop.number)).toBe(true);
      expect(await released(shop.number)).toBe(false);
      expect(await shop.asOperator(async (appTx) => await whatsappSenderInTransaction(appTx, { businessId: shop.businessId }))).toBeNull();

      await asOwner(tx);
      expect(await tx.select({ payload: auditLogs.payload }).from(auditLogs).where(and(eq(auditLogs.businessId, shop.businessId), eq(auditLogs.eventType, "whatsapp_sender.unlinked")))).toEqual([{ payload: { number: shop.number, reason: "number_released" } }]);
      await tx.update(phoneNumbers).set({ status: "reclaimed" }).where(eq(phoneNumbers.businessId, shop.businessId));
      await tx.insert(phoneNumbers).values({ businessId: next.businessId, e164: shop.number });
      expect(await reached(tx, shop.number)).toBe(next.businessId);
    });
  });

  it("keeps each business's number to itself", async () => {
    await rollbackTest(async (tx) => {
      const shop = await seed(tx);
      const other = await seed(tx);
      await shop.link({ number: localNumber() });
      expect(await other.asOperator(async (appTx) => await appTx.select().from(whatsappSenders))).toEqual([]);
      expect(await other.asOperator(async (appTx) => await whatsappSenderInTransaction(appTx, { businessId: shop.businessId }))).toBeNull();
    });
  });

  it("starts with replies on WhatsApp off, takes off or always, and one contact for each user ID", async () => {
    await rollbackTest(async (tx) => {
      const shop = await seed(tx);
      const [setting] = await tx.insert(textReplySettings).values({ businessId: shop.businessId, mode: "always" }).returning({ whatsappMode: textReplySettings.whatsappMode });
      expect(setting).toEqual({ whatsappMode: "off" });
      expect(await failure(tx, async (inner) => await inner.update(textReplySettings).set({ whatsappMode: "sometimes" }).where(eq(textReplySettings.businessId, shop.businessId)))).toMatch(/whatsapp_mode_check/);
      const userId = `CA.${randomInt(1_000_000_000, 9_999_999_999)}`;
      await tx.insert(contacts).values({ businessId: shop.businessId, whatsappUserId: userId, whatsappProfileName: "Sam" });
      expect(await failure(tx, async (inner) => await inner.insert(contacts).values({ businessId: shop.businessId, whatsappUserId: userId }))).toMatch(/contacts_business_whatsapp_user_unique/);
    });
  });
});
