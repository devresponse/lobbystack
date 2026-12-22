import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { appointments, businessMemberships, businesses, calls, contacts, conversations, createDatabaseClient, messages, rlsContextStatement, services, staff, users, type DatabaseTransaction } from "@lobbystack/db";

// The tenant policies (docs/features/multitenancy.md#know-how-businesses-are-kept-apart)
// check that the person is a member of the business in context once per
// statement, in a subselect PostgreSQL runs once (migration 0200), not once
// for each row. These tests hold every policy to that and check that each
// still keeps businesses apart.

// Explicit opt-in only; never fall back to DATABASE_URL or load an env file.
const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) {
    throw new Error("Tenant policy integration tests require a dedicated local test database.");
  }
}
const client = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); });

async function rollbackTest(run: (tx: DatabaseTransaction) => Promise<void>) {
  const rollback = new Error("rollback test fixture");
  await expect(client!.db.transaction(async (tx) => {
    await run(tx);
    throw rollback;
  })).rejects.toBe(rollback);
}

/** PostgreSQL's error for a step, in a savepoint so the test's transaction goes on, or null when it succeeds. */
async function failure(tx: DatabaseTransaction, run: () => Promise<unknown>): Promise<{ code?: string } | null> {
  return await tx.transaction(async () => { await run(); }).then(() => null, (error: unknown) => ((error as { cause?: unknown }).cause ?? error) as { code?: string });
}

const MEMBERSHIP_CALL = /\b(has_business_membership|can_access_business)\(/g;

/** Whether the text at `index` sits inside a `( SELECT ...)` group, which PostgreSQL runs once for the statement. */
function insideSubselect(text: string, index: number): boolean {
  let depth = 0;
  for (let position = index - 1; position >= 0; position -= 1) {
    const character = text[position];
    if (character === ")") depth += 1;
    else if (character === "(") {
      if (depth > 0) depth -= 1;
      else if (/^\(\s*SELECT\b/i.test(text.slice(position, position + 12))) return true;
    }
  }
  return false;
}

/** Each membership call of a policy expression that would run once for each row, as "function(argument)". */
function perRowMembershipChecks(expression: string | null): string[] {
  if (!expression) return [];
  const found: string[] = [];
  for (const match of expression.matchAll(MEMBERSHIP_CALL)) {
    const start = match.index + match[0].length;
    let depth = 1, end = start;
    while (end < expression.length && depth > 0) {
      if (expression[end] === "(") depth += 1;
      if (expression[end] === ")") depth -= 1;
      end += 1;
    }
    const argument = expression.slice(start, end - 1);
    if (argument !== "app.current_business_id()" || !insideSubselect(expression, match.index)) found.push(`${match[1]}(${argument})`);
  }
  return found;
}

describe("perRowMembershipChecks", () => {
  it("finds a call on a column and a call outside a subselect, and passes the subselect form", () => {
    expect(perRowMembershipChecks("((business_id = app.current_business_id()) AND ((app.current_actor_type() = ANY (ARRAY['system'::text])) OR app.has_business_membership(business_id)))")).toEqual(["has_business_membership(business_id)"]);
    expect(perRowMembershipChecks("((business_id = app.current_business_id()) AND app.has_business_membership(app.current_business_id()))")).toEqual(["has_business_membership(app.current_business_id())"]);
    expect(perRowMembershipChecks("((business_id = app.current_business_id()) AND ( SELECT ((app.current_actor_type() = ANY (ARRAY['system'::text])) OR app.has_business_membership(app.current_business_id())) AS \"?column?\"))")).toEqual([]);
    expect(perRowMembershipChecks("(app.can_access_business(id) OR (id = app.current_business_id()))")).toEqual(["can_access_business(id)"]);
    expect(perRowMembershipChecks(null)).toEqual([]);
  });
});

/** A business with one member, a service, a staff member, and two each of contacts, chats, messages, calls and appointments. */
async function seedBusiness(tx: DatabaseTransaction) {
  const businessId = randomUUID(), userId = randomUUID(), serviceId = randomUUID(), staffId = randomUUID();
  await tx.insert(businesses).values({ id: businessId, slug: businessId, name: "Tenant policy test", timezone: "UTC", businessType: "test", telemetryEnabled: false });
  await tx.insert(users).values({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid` });
  await tx.insert(businessMemberships).values({ businessId, userId, role: "business_owner" });
  await tx.insert(services).values({ id: serviceId, businessId, name: "Consultation", slug: "consultation", durationMinutes: 30 });
  await tx.insert(staff).values({ id: staffId, businessId, name: "Sam", timezone: "UTC" });
  for (const index of [0, 1]) {
    const [contact] = await tx.insert(contacts).values({ businessId, name: `Contact ${index}` }).returning({ id: contacts.id });
    const [conversation] = await tx.insert(conversations).values({ businessId, contactId: contact!.id, channel: "sms" }).returning({ id: conversations.id });
    await tx.insert(messages).values({ businessId, conversationId: conversation!.id, direction: "inbound", channel: "sms", body: "Hello" });
    await tx.insert(calls).values({ businessId, conversationId: conversation!.id, contactId: contact!.id, provider: "twilio", providerCallId: `CA${randomUUID().replaceAll("-", "")}`, transport: "voice", status: "completed", startedAt: new Date("2026-01-05T10:00:00Z") });
    const startsAt = new Date(Date.UTC(2026, 0, 8 + index, 15));
    await tx.insert(appointments).values({ businessId, contactId: contact!.id, serviceId, staffId, startsAt, endsAt: new Date(startsAt.getTime() + 30 * 60_000), timezone: "UTC", sourceChannel: "voice" });
  }
  return { businessId, userId };
}

const TABLES = ["contacts", "conversations", "messages", "calls", "appointments"] as const;

async function countsAs(tx: DatabaseTransaction, context: { userId: string; businessId: string }) {
  await tx.execute(sql`set local role lobbystack_app`);
  await tx.execute(rlsContextStatement({ ...context, actorType: "operator" }));
  const counts: Record<string, number> = {};
  for (const table of TABLES) counts[table] = Number((await tx.execute<{ count: string }>(sql.raw(`select count(*)::text as count from public.${table}`))).rows[0]!.count);
  await tx.execute(sql`reset role`);
  return counts;
}

describe.skipIf(!client)("tenant policies", () => {
  it("check membership in a subselect, never for each row", async () => {
    const policies = (await client!.db.execute<{ tablename: string; policyname: string; qual: string | null; with_check: string | null }>(sql`
      select tablename, policyname, qual, with_check from pg_policies where schemaname = 'public' order by tablename, policyname
    `)).rows;
    expect(policies.length).toBeGreaterThan(100);
    const perRow = policies
      // The businesses row itself, read one at a time by its id.
      .filter((policy) => policy.policyname !== "businesses_tenant_isolation")
      .flatMap((policy) => [...perRowMembershipChecks(policy.qual), ...perRowMembershipChecks(policy.with_check)].map((call) => `${policy.policyname}: ${call}`));
    expect(perRow).toEqual([]);
  });

  it("check a member's membership once a statement, however many rows they read", async () => {
    await rollbackTest(async (tx) => {
      const seeded = await seedBusiness(tx);
      await tx.execute(sql`set local track_functions = 'all'`);
      expect(await countsAs(tx, seeded)).toEqual({ contacts: 2, conversations: 2, messages: 2, calls: 2, appointments: 2 });
      const [checks] = (await tx.execute<{ calls: string }>(sql`
        select coalesce(sum(calls), 0)::text as calls from pg_stat_xact_user_functions where schemaname = 'app' and funcname = 'has_business_membership'
      `)).rows;
      expect(Number(checks!.calls)).toBe(TABLES.length);
    });
  });

  it("show a member their own business only, and a non-member or a canceled business nothing", async () => {
    await rollbackTest(async (tx) => {
      const own = await seedBusiness(tx);
      const other = await seedBusiness(tx);
      expect(await countsAs(tx, own)).toEqual({ contacts: 2, conversations: 2, messages: 2, calls: 2, appointments: 2 });
      // The business in context names one the person isn't a member of.
      const none = { contacts: 0, conversations: 0, messages: 0, calls: 0, appointments: 0 };
      expect(await countsAs(tx, { userId: own.userId, businessId: other.businessId })).toEqual(none);
      await tx.execute(sql`set local role lobbystack_app`);
      await tx.execute(rlsContextStatement({ userId: own.userId, businessId: other.businessId, actorType: "operator" }));
      expect((await failure(tx, () => tx.insert(contacts).values({ businessId: other.businessId, name: "Planted" })))?.code).toBe("42501");
      await tx.execute(sql`reset role`);

      await tx.update(businesses).set({ status: "canceled" }).where(eq(businesses.id, own.businessId));
      expect(await countsAs(tx, own)).toEqual(none);
    });
  });
});
