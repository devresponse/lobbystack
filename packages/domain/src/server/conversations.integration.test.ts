import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { businesses, calls, contacts, conversations, conversationSessions, createDatabaseClient, transcripts, widgetVisitors, withBusinessTransaction, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { PROSPECT_DEMO_WIDGET_ID } from "@lobbystack/shared";

import { recordCallOutcomeInTransaction } from "./callOutcome";
import { finalizeConversationSession, getOrCreateWidgetConversation, loadCallSummaryInput, registerWidgetVisitor } from "./conversations";
import { runPrivacyRetentionSweep } from "./privacy";

// Explicit opt-in only; never fall back to DATABASE_URL or load an env file.
const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) {
    throw new Error("Conversation integration tests require a dedicated local test database.");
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

type Fixture = { db: Database; businessId: string; callId: string; contactId: string; conversationId: string };

async function seedCall(tx: DatabaseTransaction, input: { locale?: string; contactName?: string; phone?: string | null; call?: Partial<typeof calls.$inferInsert>; turns: Array<[string, string]> }): Promise<Fixture> {
  const businessId = randomUUID();
  const contactId = randomUUID();
  const conversationId = randomUUID();
  const callId = randomUUID();
  await tx.insert(businesses).values({ id: businessId, slug: businessId, name: "Call summary test", timezone: "UTC", businessType: "test", defaultLocale: input.locale ?? "en", telemetryEnabled: false });
  await tx.insert(contacts).values({ id: contactId, businessId, phone: input.phone === undefined ? "+15145550100" : input.phone, ...(input.contactName ? { name: input.contactName } : {}) });
  await tx.insert(conversations).values({ id: conversationId, businessId, contactId, channel: "voice" });
  await tx.insert(calls).values({ id: callId, businessId, conversationId, contactId, providerCallId: `rtc_${callId}`, transport: "phone", status: "completed", startedAt: new Date(Date.now() - 60_000), endedAt: new Date(), disposition: "caller_finished", ...input.call });
  await tx.insert(transcripts).values(input.turns.map(([speaker, text], index) => ({ businessId, callId, sequence: index + 1, speaker, text, final: true })));
  await tx.execute(sql`set local role lobbystack_worker`);
  return { db: tx as unknown as Database, businessId, callId, contactId, conversationId };
}

async function readBack(fixture: Fixture) {
  return await withBusinessTransaction(fixture.db, { businessId: fixture.businessId, actorType: "worker" }, async (tx) => ({
    session: (await tx.select({ summaryKind: conversationSessions.summaryKind, summary: conversationSessions.summary }).from(conversationSessions).where(eq(conversationSessions.callId, fixture.callId)))[0],
    conversation: (await tx.select({ summary: conversations.summary }).from(conversations).where(eq(conversations.id, fixture.conversationId)))[0],
    contact: (await tx.select({ name: contacts.name }).from(contacts).where(eq(contacts.id, fixture.contactId)))[0],
  }));
}

const fridayCall: Array<[string, string]> = [
  ["assistant", "Thanks for calling, how can I help?"],
  ["caller", "Hi, this is Marie. Are you open on Friday?"],
  ["assistant", "Yes, we're open 9 to 5."],
];

describe.skipIf(!testUrl)("call summaries against PostgreSQL under worker RLS", () => {
  it("stores the generated summary and a spoken caller name once", async () => {
    await rollbackTest(async (tx) => {
      const fixture = await seedCall(tx, { turns: fridayCall });
      const input = await loadCallSummaryInput({ db: fixture.db }, fixture);
      expect(input).toMatchObject({ conversationId: fixture.conversationId, locale: "en", disposition: "caller_finished", needsSummary: true, needsCallerName: true, needsUnansweredQuestions: true, channel: "voice" });
      expect(input?.transcript).toHaveLength(3);

      const generated = { summary: "Asked about Friday hours; told the office is open 9 to 5.", callerName: "Marie" };
      expect(await finalizeConversationSession({ db: fixture.db }, { ...fixture, generated })).toMatchObject({ finalized: true });
      expect(await readBack(fixture)).toEqual({
        session: { summaryKind: "summary", summary: { kind: "summary", summary: generated.summary } },
        conversation: { summary: generated.summary },
        contact: { name: "Marie" },
      });

      // A retried job neither calls the model again nor rewrites the summary.
      expect(await loadCallSummaryInput({ db: fixture.db }, fixture)).toBeUndefined();
      expect(await finalizeConversationSession({ db: fixture.db }, { ...fixture, generated: { summary: "Different" } })).toMatchObject({ finalized: false });
      expect((await readBack(fixture)).conversation?.summary).toBe(generated.summary);
    });
  });

  it("never replaces an existing contact name or stores an invented one", async () => {
    await rollbackTest(async (tx) => {
      const named = await seedCall(tx, { contactName: "Marie-Claude Roy", turns: fridayCall });
      expect(await loadCallSummaryInput({ db: named.db }, named)).toMatchObject({ needsCallerName: false });
      await finalizeConversationSession({ db: named.db }, { ...named, generated: { summary: "Asked about Friday hours.", callerName: "Marie" } });
      expect((await readBack(named)).contact?.name).toBe("Marie-Claude Roy");
    });
    await rollbackTest(async (tx) => {
      const anonymous = await seedCall(tx, { turns: [["caller", "Are you open on Friday afternoon?"]] });
      await finalizeConversationSession({ db: anonymous.db }, { ...anonymous, generated: { summary: "Asked about Friday hours.", callerName: "John Smith" } });
      expect((await readBack(anonymous)).contact?.name).toBeNull();
    });
  });

  it("names the browser caller's own contact, and never one whose number they booked with", async () => {
    for (const [phone, name] of [[null, "Marie"], ["+15145550100", null]] as const) {
      await rollbackTest(async (tx) => {
        const fixture = await seedCall(tx, { phone, call: { transport: "web_voice" }, turns: fridayCall });
        await finalizeConversationSession({ db: fixture.db }, { ...fixture, generated: { summary: "Asked about Friday hours.", callerName: "Marie" } });
        expect((await readBack(fixture)).contact?.name).toBe(name);
      });
    }
  });

  it("keeps a recorded booking over the generated summary", async () => {
    await rollbackTest(async (tx) => {
      const fixture = await seedCall(tx, { turns: fridayCall });
      const booked = { kind: "booked" as const, serviceName: "Cleaning", startsAt: "2027-01-08T15:00:00.000Z" };
      await withBusinessTransaction(fixture.db, { businessId: fixture.businessId, actorType: "worker" }, async (workerTx) => {
        await recordCallOutcomeInTransaction(workerTx, { businessId: fixture.businessId, callId: fixture.callId, outcome: booked });
      });
      expect(await loadCallSummaryInput({ db: fixture.db }, fixture)).toMatchObject({ needsSummary: false, needsCallerName: true });
      await finalizeConversationSession({ db: fixture.db }, { ...fixture, generated: { callerName: "Marie" } });
      expect(await readBack(fixture)).toMatchObject({ session: { summaryKind: "booked", summary: booked }, contact: { name: "Marie" } });
    });
  });

  it("reads every call but a prospect demo for the questions it left unanswered", async () => {
    const book = async (fixture: Fixture) => await withBusinessTransaction(fixture.db, { businessId: fixture.businessId, actorType: "worker" }, async (workerTx) => {
      await recordCallOutcomeInTransaction(workerTx, { businessId: fixture.businessId, callId: fixture.callId, outcome: { kind: "booked", serviceName: "Cleaning", startsAt: "2027-01-08T15:00:00.000Z" } });
    });
    // A booking and a known name leave the summary nothing else to write.
    await rollbackTest(async (tx) => {
      const fixture = await seedCall(tx, { contactName: "Marie Roy", call: { transport: "web_voice" }, turns: fridayCall });
      await book(fixture);
      expect(await loadCallSummaryInput({ db: fixture.db }, fixture)).toMatchObject({ needsSummary: false, needsCallerName: false, needsUnansweredQuestions: true, channel: "web_voice" });
    });
    await rollbackTest(async (tx) => {
      const demo = await seedCall(tx, { call: { transport: "web_voice", widgetId: PROSPECT_DEMO_WIDGET_ID, sessionPurpose: "prospect_demo" }, turns: fridayCall });
      expect(await loadCallSummaryInput({ db: demo.db }, demo)).toMatchObject({ needsSummary: true, needsUnansweredQuestions: false });
    });
    await rollbackTest(async (tx) => {
      const demo = await seedCall(tx, { contactName: "Marie Roy", call: { transport: "web_voice", sessionPurpose: "prospect_demo" }, turns: fridayCall });
      await book(demo);
      expect(await loadCallSummaryInput({ db: demo.db }, demo)).toBeUndefined();
    });
  });

  it("closes the call's conversation with nobody holding it, so it leaves Action required", async () => {
    await rollbackTest(async (tx) => {
      const fixture = await seedCall(tx, { turns: fridayCall });
      await tx.execute(sql`reset role`);
      await tx.update(conversations).set({ automationState: "human_handoff", automationPausedAt: new Date() }).where(eq(conversations.id, fixture.conversationId));
      await tx.execute(sql`set local role lobbystack_worker`);
      await finalizeConversationSession({ db: fixture.db }, fixture);
      const [conversation] = await withBusinessTransaction(fixture.db, { businessId: fixture.businessId, actorType: "worker" }, async (workerTx) => await workerTx.select({ status: conversations.status, automationState: conversations.automationState, automationPausedAt: conversations.automationPausedAt }).from(conversations).where(eq(conversations.id, fixture.conversationId)));
      expect(conversation).toEqual({ status: "closed", automationState: "ai_active", automationPausedAt: null });
    });
  });

  it("clears the call's summary when the privacy sweep deletes its transcript", async () => {
    const expireTranscript = async (tx: DatabaseTransaction, fixture: Fixture) => {
      await tx.execute(sql`reset role`);
      await tx.update(transcripts).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(transcripts.callId, fixture.callId));
      await tx.execute(sql`set local role lobbystack_worker`);
    };
    await rollbackTest(async (tx) => {
      const fixture = await seedCall(tx, { turns: fridayCall });
      await finalizeConversationSession({ db: fixture.db }, { ...fixture, generated: { summary: "Marie asked whether the office is open Friday.", callerName: "Marie" } });
      await expireTranscript(tx, fixture);
      expect(await runPrivacyRetentionSweep({ db: fixture.db }, fixture)).toMatchObject({ deletedTranscripts: 3 });
      expect(await readBack(fixture)).toEqual({ session: { summaryKind: null, summary: null }, conversation: { summary: null }, contact: { name: "Marie" } });
    });
    // A message taken for the team, saved with its words as earlier versions did,
    // stays marked as one without them.
    await rollbackTest(async (tx) => {
      const fixture = await seedCall(tx, { turns: fridayCall });
      const message = "Marie asks for a call back about Friday.";
      await tx.execute(sql`reset role`);
      await tx.insert(conversationSessions).values({ businessId: fixture.businessId, conversationId: fixture.conversationId, callId: fixture.callId, channel: "voice", status: "closed", summaryKind: "message_taking", summary: { kind: "message_taking", summary: message } });
      await tx.update(conversations).set({ summary: message }).where(eq(conversations.id, fixture.conversationId));
      await expireTranscript(tx, fixture);
      await runPrivacyRetentionSweep({ db: fixture.db }, fixture);
      expect(await readBack(fixture)).toMatchObject({ session: { summaryKind: "message_taking", summary: { kind: "message_taking" } }, conversation: { summary: null } });
    });
    // A conversation whose summary has moved on keeps it.
    await rollbackTest(async (tx) => {
      const fixture = await seedCall(tx, { turns: fridayCall });
      await finalizeConversationSession({ db: fixture.db }, { ...fixture, generated: { summary: "Asked about Friday hours." } });
      await tx.execute(sql`reset role`);
      await tx.update(conversations).set({ summary: "Booked a cleaning for next week." }).where(eq(conversations.id, fixture.conversationId));
      await expireTranscript(tx, fixture);
      await runPrivacyRetentionSweep({ db: fixture.db }, fixture);
      expect(await readBack(fixture)).toMatchObject({ session: { summaryKind: null, summary: null }, conversation: { summary: "Booked a cleaning for next week." } });
    });
  });

  it("falls back to the French heuristic when no summary was generated", async () => {
    await rollbackTest(async (tx) => {
      const fixture = await seedCall(tx, { locale: "fr", turns: [["assistant", "Bonjour, comment puis-je vous aider?"], ["caller", "Oui"]] });
      expect(await loadCallSummaryInput({ db: fixture.db }, fixture)).toMatchObject({ locale: "fr" });
      await tx.execute(sql`reset role`);
      await tx.update(calls).set({ disposition: null }).where(eq(calls.id, fixture.callId));
      await tx.execute(sql`set local role lobbystack_worker`);
      await finalizeConversationSession({ db: fixture.db }, fixture);
      expect((await readBack(fixture)).session).toEqual({ summaryKind: "summary", summary: { kind: "summary", summary: "Résumé de l'appel : Bonjour, comment puis-je vous aider? Oui" } });
    });
  });
});

describe.skipIf(!testUrl)("website visitors against PostgreSQL under worker RLS", () => {
  it("keeps the page a new visitor came from when two requests register it at once", async () => {
    // One request inserts the visitor with its page while the other, which
    // found no visitor yet, waits to insert it too.
    const businessId = randomUUID();
    const visitorId = randomUUID();
    const blocker = await client!.pool.connect();
    let pending: Promise<unknown> | undefined;
    try {
      await client!.db.insert(businesses).values({ id: businessId, slug: businessId, name: "Widget visitor race test", timezone: "UTC", businessType: "test", telemetryEnabled: false });
      await blocker.query("begin");
      const settingsRequest = (await blocker.query<{ pid: number }>("insert into widget_visitors (id, business_id, metadata) values ($1, $2, $3) returning pg_backend_pid() as pid", [visitorId, businessId, { userAgent: "Browser", pageUrl: "https://business.test" }])).rows[0]!;
      pending = client!.db.transaction(async (tx) => {
        await tx.execute(sql`set local role lobbystack_worker`);
        return await registerWidgetVisitor({ db: tx as unknown as Database }, { businessId, visitorId, metadata: { userAgent: "Browser" } });
      });
      await vi.waitFor(async () => {
        const result = await client!.pool.query("select count(*)::int as waiting from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", [settingsRequest.pid]);
        expect(result.rows[0].waiting).toBe(1);
      }, { timeout: 3000 });
      await blocker.query("commit");
      await expect(pending).resolves.toEqual({ visitorId, contactId: null });
      const [visitor] = await client!.db.select({ metadata: widgetVisitors.metadata }).from(widgetVisitors).where(eq(widgetVisitors.id, visitorId));
      expect(visitor?.metadata).toEqual({ userAgent: "Browser", pageUrl: "https://business.test" });
    } finally {
      await blocker.query("rollback");
      blocker.release();
      await pending?.catch(() => undefined);
      await client!.db.delete(businesses).where(eq(businesses.id, businessId));
    }
  });

  it("registers the visitor of a session the previous version issued when its chat starts", async () => {
    await rollbackTest(async (tx) => {
      const businessId = randomUUID();
      const visitorId = randomUUID();
      await tx.insert(businesses).values({ id: businessId, slug: businessId, name: "Widget visitor session test", timezone: "UTC", businessType: "test", telemetryEnabled: false });
      await tx.execute(sql`set local role lobbystack_worker`);
      const { conversationId } = await getOrCreateWidgetConversation({ db: tx as unknown as Database }, { businessId, widgetVisitorId: visitorId });
      await tx.execute(sql`reset role`);
      const [visitor] = await tx.select({ businessId: widgetVisitors.businessId }).from(widgetVisitors).where(eq(widgetVisitors.id, visitorId));
      const [conversation] = await tx.select({ widgetVisitorId: conversations.widgetVisitorId, channel: conversations.channel }).from(conversations).where(eq(conversations.id, conversationId));
      expect(visitor).toEqual({ businessId });
      expect(conversation).toEqual({ widgetVisitorId: visitorId, channel: "web_chat" });
    });
  });
});
