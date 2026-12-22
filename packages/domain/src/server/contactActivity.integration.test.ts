import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { appointments, businessMemberships, businesses, calls, contacts, conversations, createDatabaseClient, messages, services, staff, users, withBusinessTransaction, type Database, type DatabaseTransaction } from "@lobbystack/db";

import { refreshContactActivity } from "./contactActivity";
import { findOrCreateContactByPhone, listContacts } from "./contacts";

// contacts.last_activity_at (migrations 0197-0199): the time the Contacts list
// sorts by, kept by database triggers on calls, messages, conversations and
// appointments, and by the worker's five-minute pass
// (app.refresh_contact_activity). Every write here runs as the role that makes
// it in production, so the triggers run under row-level security as they do
// there.

// Explicit opt-in only; never fall back to DATABASE_URL or load an env file.
const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) {
    throw new Error("Contact activity integration tests require a dedicated local test database.");
  }
}
const client = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); });

async function rollbackTest(run: (tx: DatabaseTransaction) => Promise<void>) {
  const rollback = new Error("rollback test fixture");
  await expect(client!.db.transaction(async (tx) => {
    // The triggers raise a contact's time as the transaction that writes the
    // row commits. One that never commits asks for them at the end of each
    // statement instead.
    await tx.execute(sql`set constraints all immediate`);
    await run(tx);
    throw rollback;
  })).rejects.toBe(rollback);
}

/** PostgreSQL's error for a step, in a savepoint so the test's transaction goes on, or null when it succeeds. */
async function failure(tx: DatabaseTransaction, run: () => Promise<unknown>): Promise<{ code?: string; message: string } | null> {
  return await tx.transaction(async () => { await run(); }).then(() => null, (error: unknown) => ((error as { cause?: unknown }).cause ?? error) as { code?: string; message: string });
}

const at = (iso: string) => new Date(iso);
const CREATED = at("2026-01-01T09:00:00.000Z");
const FIRST_CALL = at("2026-01-05T10:00:00.000Z");
const TEXT = at("2026-01-06T11:30:00.000Z");
const SECOND_CALL = at("2026-01-07T10:00:00.000Z");
const PAST_APPOINTMENT = at("2026-01-08T15:00:00.000Z");
const FUTURE_APPOINTMENT = at("2099-01-08T15:00:00.000Z");

/** A business with an owner, one service and one staff member, written as the migrator. */
async function seedBusiness(db: Database | DatabaseTransaction) {
  const businessId = randomUUID(), userId = randomUUID(), serviceId = randomUUID(), staffId = randomUUID();
  await db.insert(businesses).values({ id: businessId, slug: businessId, name: "Contact activity test", timezone: "UTC", businessType: "test", telemetryEnabled: false });
  await db.insert(users).values({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid` });
  await db.insert(businessMemberships).values({ businessId, userId, role: "business_owner" });
  await db.insert(services).values({ id: serviceId, businessId, name: "Consultation", slug: "consultation", durationMinutes: 30 });
  await db.insert(staff).values({ id: staffId, businessId, name: "Sam", timezone: "UTC" });
  return { businessId, userId, serviceId, staffId };
}
type Seeded = Awaited<ReturnType<typeof seedBusiness>>;

/** Runs a step as the worker, in the business's own transaction, as webhooks and jobs write calls and texts. */
async function asWorker<T>(tx: DatabaseTransaction, businessId: string, run: (scoped: DatabaseTransaction) => Promise<T>): Promise<T> {
  await tx.execute(sql`set local role lobbystack_worker`);
  try { return await withBusinessTransaction(tx as unknown as Database, { businessId, actorType: "worker" }, run); } finally { await tx.execute(sql`reset role`); }
}

/** What the contact's row holds, read as the migrator. */
async function stored(db: Database | DatabaseTransaction, contactId: string): Promise<Date | null> {
  const [row] = await db.select({ lastActivityAt: contacts.lastActivityAt }).from(contacts).where(eq(contacts.id, contactId));
  return row!.lastActivityAt;
}

async function addContact(tx: DatabaseTransaction, seeded: Seeded, createdAt = CREATED): Promise<string> {
  return await asWorker(tx, seeded.businessId, async (scoped) => (await scoped.insert(contacts).values({ businessId: seeded.businessId, phone: `+1604555${String(Math.floor(Math.random() * 10_000)).padStart(4, "0")}`, createdAt }).returning({ id: contacts.id }))[0]!.id);
}

async function addCall(tx: DatabaseTransaction, seeded: Seeded, contactId: string, startedAt: Date): Promise<string> {
  return await asWorker(tx, seeded.businessId, async (scoped) => {
    const [conversation] = await scoped.insert(conversations).values({ businessId: seeded.businessId, contactId, channel: "voice" }).returning({ id: conversations.id });
    const [call] = await scoped.insert(calls).values({ businessId: seeded.businessId, conversationId: conversation!.id, contactId, provider: "twilio", providerCallId: `CA${randomUUID().replaceAll("-", "")}`, transport: "voice", status: "completed", startedAt, endedAt: new Date(startedAt.getTime() + 60_000) }).returning({ id: calls.id });
    return call!.id;
  });
}

/** A text thread (or a website chat with no contact yet) with one message at each time given. */
async function addChat(tx: DatabaseTransaction, seeded: Seeded, contactId: string | null, times: Date[], channel: "sms" | "web_chat" = "sms"): Promise<string> {
  return await asWorker(tx, seeded.businessId, async (scoped) => {
    const [conversation] = await scoped.insert(conversations).values({ businessId: seeded.businessId, contactId, channel }).returning({ id: conversations.id });
    for (const createdAt of times) await scoped.insert(messages).values({ businessId: seeded.businessId, conversationId: conversation!.id, direction: "inbound", channel, body: "Hello", createdAt });
    return conversation!.id;
  });
}

async function addAppointment(tx: DatabaseTransaction, seeded: Seeded, contactId: string, startsAt: Date): Promise<string> {
  return await asWorker(tx, seeded.businessId, async (scoped) => (await scoped.insert(appointments).values({ businessId: seeded.businessId, contactId, serviceId: seeded.serviceId, staffId: seeded.staffId, startsAt, endsAt: new Date(startsAt.getTime() + 30 * 60_000), timezone: "UTC", sourceChannel: "voice" }).returning({ id: appointments.id }))[0]!.id);
}

/** The worker's five-minute pass, as activity.refresh runs it. */
async function sweep(tx: DatabaseTransaction | Database): Promise<{ filled: number; raised: number }> {
  const run = async (scoped: DatabaseTransaction) => {
    const [row] = (await scoped.execute<{ filled: number; raised: number }>(sql`select filled, raised from app.refresh_contact_activity()`)).rows;
    return { filled: Number(row!.filled), raised: Number(row!.raised) };
  };
  if ("rollback" in tx) {
    await tx.execute(sql`set local role lobbystack_worker`);
    try { return await withBusinessTransaction(tx as unknown as Database, { actorType: "worker" }, run); } finally { await tx.execute(sql`reset role`); }
  }
  return await (tx as Database).transaction(async (outer) => {
    await outer.execute(sql`set local role lobbystack_worker`);
    return await withBusinessTransaction(outer as unknown as Database, { actorType: "worker" }, run);
  });
}

describe.skipIf(!client)("each contact's last activity", () => {
  it("starts at the contact's creation", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      const contactId = await addContact(tx, seeded);
      expect(await stored(tx, contactId)).toEqual(CREATED);
      // The way a text or a call from a new number creates its contact.
      const { contact } = await asWorker(tx, seeded.businessId, (scoped) => findOrCreateContactByPhone(scoped, { businessId: seeded.businessId, phone: "+16045550111" }));
      const [row] = await tx.select({ createdAt: contacts.createdAt, lastActivityAt: contacts.lastActivityAt }).from(contacts).where(eq(contacts.id, contact.id));
      expect(row!.lastActivityAt).not.toBeNull();
      expect(row!.lastActivityAt).toEqual(row!.createdAt);
    });
  });

  it("moves to each new call, text and appointment that has started, never back, and not to one still to come", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      const contactId = await addContact(tx, seeded);
      await addCall(tx, seeded, contactId, FIRST_CALL);
      expect(await stored(tx, contactId)).toEqual(FIRST_CALL);
      await addChat(tx, seeded, contactId, [TEXT]);
      expect(await stored(tx, contactId)).toEqual(TEXT);
      await addAppointment(tx, seeded, contactId, PAST_APPOINTMENT);
      expect(await stored(tx, contactId)).toEqual(PAST_APPOINTMENT);
      await addAppointment(tx, seeded, contactId, FUTURE_APPOINTMENT);
      expect(await stored(tx, contactId)).toEqual(PAST_APPOINTMENT);
      // A call saved late, with an earlier start, leaves the later time.
      await addCall(tx, seeded, contactId, at("2026-01-02T08:00:00.000Z"));
      expect(await stored(tx, contactId)).toEqual(PAST_APPOINTMENT);
    });
  });

  it("falls back to what is left when the latest call or chat is deleted", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      const contactId = await addContact(tx, seeded);
      const firstCall = await addCall(tx, seeded, contactId, FIRST_CALL);
      const chat = await addChat(tx, seeded, contactId, [TEXT]);
      const secondCall = await addCall(tx, seeded, contactId, SECOND_CALL);
      expect(await stored(tx, contactId)).toEqual(SECOND_CALL);

      await asWorker(tx, seeded.businessId, (scoped) => scoped.delete(calls).where(eq(calls.id, secondCall)));
      expect(await stored(tx, contactId)).toEqual(TEXT);
      // The chat's messages go with it.
      await asWorker(tx, seeded.businessId, (scoped) => scoped.delete(conversations).where(eq(conversations.id, chat)));
      expect(await stored(tx, contactId)).toEqual(FIRST_CALL);
      await asWorker(tx, seeded.businessId, (scoped) => scoped.delete(calls).where(eq(calls.id, firstCall)));
      expect(await stored(tx, contactId)).toEqual(CREATED);
    });
  });

  it("counts a website chat's messages from when the chat is linked to the contact", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      const contactId = await addContact(tx, seeded);
      const chat = await addChat(tx, seeded, null, [TEXT], "web_chat");
      expect(await stored(tx, contactId)).toEqual(CREATED);
      await asWorker(tx, seeded.businessId, (scoped) => scoped.update(conversations).set({ contactId }).where(eq(conversations.id, chat)));
      expect(await stored(tx, contactId)).toEqual(TEXT);
    });
  });

  it("works both contacts out again when a chat moves from one to the other", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      const from = await addContact(tx, seeded);
      const to = await addContact(tx, seeded);
      const chat = await addChat(tx, seeded, from, [TEXT]);
      expect([await stored(tx, from), await stored(tx, to)]).toEqual([TEXT, CREATED]);
      await asWorker(tx, seeded.businessId, (scoped) => scoped.update(conversations).set({ contactId: to }).where(eq(conversations.id, chat)));
      expect([await stored(tx, from), await stored(tx, to)]).toEqual([CREATED, TEXT]);
    });
  });

  it("works a contact the backfill hasn't reached out in full on its next text", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      const contactId = await addContact(tx, seeded);
      await addCall(tx, seeded, contactId, SECOND_CALL);
      await tx.update(contacts).set({ lastActivityAt: null }).where(eq(contacts.id, contactId));
      // A text older than the call: the call's start still counts.
      await addChat(tx, seeded, contactId, [TEXT]);
      expect(await stored(tx, contactId)).toEqual(SECOND_CALL);
    });
  });

  it("lets a business with calls, chats and appointments be deleted", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      const other = await seedBusiness(tx);
      const contactIds = [await addContact(tx, seeded), await addContact(tx, seeded)];
      for (const contactId of contactIds) {
        await addCall(tx, seeded, contactId, FIRST_CALL);
        await addChat(tx, seeded, contactId, [TEXT, SECOND_CALL]);
        await addAppointment(tx, seeded, contactId, contactId === contactIds[0] ? PAST_APPOINTMENT : FUTURE_APPOINTMENT);
      }
      const otherContact = await addContact(tx, other);
      await addCall(tx, other, otherContact, FIRST_CALL);

      await tx.delete(businesses).where(eq(businesses.id, seeded.businessId));
      expect(await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.businessId, seeded.businessId))).toEqual([]);
      expect(await stored(tx, otherContact)).toEqual(FIRST_CALL);
    });
  });

  it("leaves the time alone for a call, a text and an appointment saved and deleted in one transaction", async () => {
    const seeded = await seedBusiness(client!.db);
    try {
      const createdAt = new Date(Date.now() - 2 * 3_600_000), recently = new Date(Date.now() - 60_000);
      const [contact] = await client!.db.insert(contacts).values({ businessId: seeded.businessId, phone: "+16045550197", createdAt }).returning({ id: contacts.id });
      // Committed, since the time is raised as the transaction that writes the row commits.
      await client!.db.transaction(async (tx) => {
        const [conversation] = await tx.insert(conversations).values({ businessId: seeded.businessId, contactId: contact!.id, channel: "sms" }).returning({ id: conversations.id });
        const [call] = await tx.insert(calls).values({ businessId: seeded.businessId, conversationId: conversation!.id, contactId: contact!.id, provider: "twilio", providerCallId: `CA${randomUUID().replaceAll("-", "")}`, transport: "voice", status: "completed", startedAt: recently }).returning({ id: calls.id });
        const [message] = await tx.insert(messages).values({ businessId: seeded.businessId, conversationId: conversation!.id, direction: "inbound", channel: "sms", body: "Hello", createdAt: recently }).returning({ id: messages.id });
        const [appointment] = await tx.insert(appointments).values({ businessId: seeded.businessId, contactId: contact!.id, serviceId: seeded.serviceId, staffId: seeded.staffId, startsAt: recently, endsAt: new Date(recently.getTime() + 30 * 60_000), timezone: "UTC", sourceChannel: "voice" }).returning({ id: appointments.id });
        await tx.delete(calls).where(eq(calls.id, call!.id));
        await tx.delete(messages).where(eq(messages.id, message!.id));
        await tx.delete(appointments).where(eq(appointments.id, appointment!.id));
      });
      expect(await stored(client!.db, contact!.id)).toEqual(createdAt);
    } finally {
      await client!.db.delete(businesses).where(eq(businesses.id, seeded.businessId));
      await client!.db.delete(users).where(eq(users.id, seeded.userId));
    }
  });

  it("never deadlocks a STOP that comes in while the receptionist's reply is being saved", async () => {
    const seeded = await seedBusiness(client!.db);
    const reply = await client!.pool.connect();
    const inbound = await client!.pool.connect();
    try {
      const createdAt = new Date(Date.now() - 2 * 3_600_000);
      const [contact] = await client!.db.insert(contacts).values({ businessId: seeded.businessId, phone: "+16045550198", createdAt }).returning({ id: contacts.id });
      const [conversation] = await client!.db.insert(conversations).values({ businessId: seeded.businessId, contactId: contact!.id, channel: "sms" }).returning({ id: conversations.id });
      // Each side as the worker writes it: a message, then its conversation (sms.ts, conversations.ts).
      const begin = async (connection: typeof reply) => {
        await connection.query("begin");
        await connection.query("set local role lobbystack_worker");
        await connection.query("select set_config('app.user_id', '', true), set_config('app.business_id', $1, true), set_config('app.actor_type', 'worker', true)", [seeded.businessId]);
      };
      const saveMessage = (connection: typeof reply, direction: "inbound" | "outbound", body: string, at: Date) =>
        connection.query("insert into messages (business_id, conversation_id, direction, channel, body, created_at) values ($1, $2, $3, 'sms', $4, $5)", [seeded.businessId, conversation!.id, direction, body, at]);
      const touchConversation = (connection: typeof reply) =>
        connection.query("update conversations set updated_at = now() where id = $1 and business_id = $2", [conversation!.id, seeded.businessId]);
      const replyAt = new Date(Date.now() - 60_000), stopAt = new Date(Date.now() - 30_000);

      await begin(reply);
      const replyPid = (await reply.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!.pid;
      await saveMessage(reply, "outbound", "We're open until 5.", replyAt);
      await begin(inbound);
      await saveMessage(inbound, "inbound", "STOP", stopAt);
      await touchConversation(inbound);
      // The reply's conversation update waits for the STOP's transaction...
      const replySaved = touchConversation(reply).then(() => reply.query("commit"));
      for (let tries = 0; ; tries += 1) {
        const [waiting] = (await client!.db.execute<{ waiting: boolean }>(sql`select wait_event_type = 'Lock' as waiting from pg_stat_activity where pid = ${replyPid}`)).rows;
        if (waiting?.waiting) break;
        if (tries > 200) throw new Error("The reply's conversation update never waited.");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      // ...so the STOP, which opts the contact out, must not wait for the reply.
      await inbound.query("update contacts set sms_consent_status = 'opted_out', updated_at = now() where id = $1 and business_id = $2", [contact!.id, seeded.businessId]);
      await inbound.query("commit");
      await replySaved;

      expect(await stored(client!.db, contact!.id)).toEqual(stopAt);
    } finally {
      await reply.query("rollback").catch(() => undefined);
      await inbound.query("rollback").catch(() => undefined);
      reply.release();
      inbound.release();
      await client!.db.delete(businesses).where(eq(businesses.id, seeded.businessId));
      await client!.db.delete(users).where(eq(users.id, seeded.userId));
    }
  });
});

describe.skipIf(!client)("the worker's five-minute pass over contacts' last activity", () => {
  it("counts an appointment once its start has passed", async () => {
    await rollbackTest(async (tx) => {
      const [{ now }] = (await tx.execute<{ now: Date }>(sql`select now() as now`)).rows as [{ now: Date }];
      const transactionStart = new Date(now);
      const seeded = await seedBusiness(tx);
      const contactId = await addContact(tx, seeded, new Date(transactionStart.getTime() - 2 * 86_400_000));
      const appointmentId = await addAppointment(tx, seeded, contactId, new Date(transactionStart.getTime() + 3_600_000));
      expect(await stored(tx, contactId)).toEqual(new Date(transactionStart.getTime() - 2 * 86_400_000));

      // The clock passing the start writes nothing, so no trigger fires: move
      // the start back with the triggers off to stand for that.
      const started = new Date(transactionStart.getTime() - 30 * 60_000);
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.update(appointments).set({ startsAt: started, endsAt: transactionStart }).where(eq(appointments.id, appointmentId));
      await tx.execute(sql`set local session_replication_role = origin`);
      expect(await stored(tx, contactId)).toEqual(new Date(transactionStart.getTime() - 2 * 86_400_000));

      expect((await sweep(tx)).raised).toBeGreaterThanOrEqual(1);
      expect(await stored(tx, contactId)).toEqual(started);
    });
  });

  it("fills in a contact whose time is missing", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      const contactId = await addContact(tx, seeded);
      await addCall(tx, seeded, contactId, FIRST_CALL);
      await tx.update(contacts).set({ lastActivityAt: null }).where(eq(contacts.id, contactId));

      expect((await sweep(tx)).filled).toBeGreaterThanOrEqual(1);
      expect(await stored(tx, contactId)).toEqual(FIRST_CALL);
    });
  });

  it("refuses anyone but the worker", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      await tx.execute(sql`set local role lobbystack_app`);
      const app = await failure(tx, () => withBusinessTransaction(tx as unknown as Database, { userId: seeded.userId, businessId: seeded.businessId, actorType: "operator" }, (scoped) => scoped.execute(sql`select * from app.refresh_contact_activity()`)));
      expect(app?.code).toBe("42501");
      await tx.execute(sql`reset role`);
      await tx.execute(sql`set local role lobbystack_worker`);
      const notWorker = await failure(tx, () => withBusinessTransaction(tx as unknown as Database, { businessId: seeded.businessId, actorType: "system" }, (scoped) => scoped.execute(sql`select * from app.refresh_contact_activity()`)));
      expect(notWorker).toMatchObject({ code: "42501", message: expect.stringContaining("Only the worker") });
      await tx.execute(sql`reset role`);
    });
  });

  it("never makes a new text wait for a contact another transaction holds, and catches up on its next pass", async () => {
    const seeded = await seedBusiness(client!.db);
    const blocker = await client!.pool.connect();
    try {
      const createdAt = new Date(Date.now() - 2 * 3_600_000);
      const [contact] = await client!.db.insert(contacts).values({ businessId: seeded.businessId, phone: "+16045550199", createdAt }).returning({ id: contacts.id });
      const [conversation] = await client!.db.insert(conversations).values({ businessId: seeded.businessId, contactId: contact!.id, channel: "sms" }).returning({ id: conversations.id });

      // Another transaction holds the contact, as a block from the dashboard does.
      await blocker.query("begin");
      await blocker.query("select id from contacts where id = $1 for update", [contact!.id]);

      const textAt = new Date(Date.now() - 10 * 60_000);
      await client!.db.transaction(async (tx) => {
        // A wait would end here in an error instead of a saved text.
        await tx.execute(sql`set local lock_timeout = '2s'`);
        await asWorker(tx, seeded.businessId, (scoped) => scoped.insert(messages).values({ businessId: seeded.businessId, conversationId: conversation!.id, direction: "inbound", channel: "sms", body: "Are you open today?", createdAt: textAt }));
      });
      expect(await client!.db.select({ id: messages.id }).from(messages).where(and(eq(messages.conversationId, conversation!.id), eq(messages.businessId, seeded.businessId)))).toHaveLength(1);
      expect(await stored(client!.db, contact!.id)).toEqual(createdAt);

      await blocker.query("rollback");
      expect((await sweep(client!.db)).raised).toBeGreaterThanOrEqual(1);
      expect(await stored(client!.db, contact!.id)).toEqual(textAt);
    } finally {
      await blocker.query("rollback").catch(() => undefined);
      blocker.release();
      await client!.db.delete(businesses).where(eq(businesses.id, seeded.businessId));
      await client!.db.delete(users).where(eq(users.id, seeded.userId));
    }
  });
});

describe.skipIf(!client)("refreshContactActivity, the worker's pass", () => {
  /** The worker's domain context on the test's transaction: each pass runs in a savepoint of it. */
  async function asWorkerContext<T>(tx: DatabaseTransaction, run: (context: { db: Database }) => Promise<T>): Promise<T> {
    await tx.execute(sql`set local role lobbystack_worker`);
    try { return await run({ db: tx as unknown as Database }); } finally { await tx.execute(sql`reset role`); }
  }

  async function threeContactsWithoutATime(tx: DatabaseTransaction) {
    const seeded = await seedBusiness(tx);
    const contactIds = [await addContact(tx, seeded), await addContact(tx, seeded), await addContact(tx, seeded)];
    for (const contactId of contactIds) await addCall(tx, seeded, contactId, FIRST_CALL);
    await tx.update(contacts).set({ lastActivityAt: null }).where(eq(contacts.businessId, seeded.businessId));
    return contactIds;
  }

  it("fills in missing times a batch at a time until none is left", async () => {
    await rollbackTest(async (tx) => {
      const contactIds = await threeContactsWithoutATime(tx);
      const outcome = await asWorkerContext(tx, (context) => refreshContactActivity(context, { batch: 1 }));
      expect(outcome.filled).toBe(3);
      for (const contactId of contactIds) expect(await stored(tx, contactId)).toEqual(FIRST_CALL);
    });
  });

  it("leaves the rest for its next run once its time is spent", async () => {
    await rollbackTest(async (tx) => {
      const contactIds = await threeContactsWithoutATime(tx);
      const readings = [0, 60_000];
      const outcome = await asWorkerContext(tx, (context) => refreshContactActivity(context, { batch: 1, budgetMs: 30_000, clock: () => readings.shift() ?? 60_000 }));
      expect(outcome.filled).toBe(1);
      const left = await Promise.all(contactIds.map((contactId) => stored(tx, contactId)));
      expect(left.filter((time) => time === null)).toHaveLength(2);
    });
  });
});

describe.skipIf(!client)("the Contacts list, latest activity first", () => {
  it("orders by the stored time, pages without gaps, and counts each row on the page", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      const called = await addContact(tx, seeded);
      await addCall(tx, seeded, called, FIRST_CALL);
      const texted = await addContact(tx, seeded);
      await addChat(tx, seeded, texted, [TEXT, at("2026-01-06T11:31:00.000Z")]);
      const booked = await addContact(tx, seeded);
      await addAppointment(tx, seeded, booked, PAST_APPOINTMENT);
      await addAppointment(tx, seeded, booked, FUTURE_APPOINTMENT);
      const quiet = await addContact(tx, seeded, at("2025-12-01T00:00:00.000Z"));
      // The list reads the stored time, whatever wrote it.
      const imported = await addContact(tx, seeded);
      await tx.update(contacts).set({ lastActivityAt: at("2026-02-01T00:00:00.000Z") }).where(eq(contacts.id, imported));
      // A time the backfill hasn't reached yet sorts last and shows the contact's creation.
      const unreached = await addContact(tx, seeded, at("2025-11-01T00:00:00.000Z"));
      await addCall(tx, seeded, unreached, SECOND_CALL);
      await tx.update(contacts).set({ lastActivityAt: null }).where(eq(contacts.id, unreached));

      await tx.execute(sql`set local role lobbystack_app`);
      const page = (offset: number) => listContacts({ db: tx as unknown as Database }, { userId: seeded.userId, businessId: seeded.businessId, limit: 4, offset });
      const first = await page(0);
      const second = await page(4);
      await tx.execute(sql`reset role`);

      expect(first.pagination).toEqual({ limit: 4, offset: 0, total: 6, hasNext: true });
      expect(second.pagination).toEqual({ limit: 4, offset: 4, total: 6, hasNext: false });
      const rows = [...first.contacts, ...second.contacts].map((contact) => ({ id: contact.id, lastInteractionAt: new Date(contact.lastInteractionAt), callCount: Number(contact.callCount), messageCount: Number(contact.messageCount), appointmentCount: Number(contact.appointmentCount), channels: contact.channels }));
      expect(rows).toEqual([
        { id: imported, lastInteractionAt: at("2026-02-01T00:00:00.000Z"), callCount: 0, messageCount: 0, appointmentCount: 0, channels: [] },
        { id: booked, lastInteractionAt: PAST_APPOINTMENT, callCount: 0, messageCount: 0, appointmentCount: 2, channels: [] },
        { id: texted, lastInteractionAt: at("2026-01-06T11:31:00.000Z"), callCount: 0, messageCount: 2, appointmentCount: 0, channels: ["sms"] },
        { id: called, lastInteractionAt: FIRST_CALL, callCount: 1, messageCount: 0, appointmentCount: 0, channels: ["voice"] },
        { id: quiet, lastInteractionAt: at("2025-12-01T00:00:00.000Z"), callCount: 0, messageCount: 0, appointmentCount: 0, channels: [] },
        { id: unreached, lastInteractionAt: at("2025-11-01T00:00:00.000Z"), callCount: 1, messageCount: 0, appointmentCount: 0, channels: ["voice"] },
      ]);
    });
  });
});
