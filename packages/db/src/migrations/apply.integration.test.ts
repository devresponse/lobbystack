import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDatabaseClient } from "../client";
import { applyInTransaction } from "./apply";

// Explicit opt-in only; never fall back to DATABASE_URL or load an env file.
const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) {
    throw new Error("Migration tests require a dedicated local test database.");
  }
}
const client = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); });

// A migration against tables a running release uses, on two tables of the test's own.
describe.skipIf(!client)("applying a migration while another session works", () => {
  const schemaName = `migration_apply_${randomUUID().replaceAll("-", "")}`;
  const fileName = `${schemaName}.sql`;
  let warnings: string[] = [];

  beforeEach(async () => {
    warnings = [];
    vi.spyOn(console, "warn").mockImplementation((line: string) => { warnings.push(line); });
    await client!.db.execute(sql.raw(`create schema ${schemaName}; create table ${schemaName}.people (id int); create table ${schemaName}.calls (id int)`));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await client!.db.execute(sql.raw(`drop schema if exists ${schemaName} cascade`));
    await client!.db.execute(sql`delete from public.__lobbystack_migrations where name = ${fileName}`);
  });

  const recorded = async () => (await client!.db.execute<{ checksum: string }>(sql`select checksum from public.__lobbystack_migrations where name = ${fileName}`)).rows;
  const columns = async () => (await client!.db.execute<{ name: string }>(sql`
    select table_name || '.' || column_name as name from information_schema.columns where table_schema = ${schemaName} and column_name = 'added' order by 1
  `)).rows.map((row) => row.name);

  it("waits out a page that reads its table for longer than the file waits", async () => {
    const page = await client!.pool.connect();
    try {
      await page.query("begin");
      await page.query(`select count(*) from ${schemaName}.people`);
      const applied = applyInTransaction(client!.db, {
        fileName,
        contents: `set local lock_timeout = '150ms'; alter table ${schemaName}.people add column added int;`,
        checksum: "first",
      });
      await vi.waitFor(() => expect(warnings.length).toBeGreaterThan(0), { timeout: 5000 });
      await page.query("commit");
      await applied;
    } finally {
      page.release();
    }

    expect(warnings[0]).toContain("waited too long for a table");
    expect(await columns()).toEqual(["people.added"]);
    expect(await recorded()).toEqual([{ checksum: "first" }]);
  });

  it("gives way in a deadlock, so the running release's request goes through", async () => {
    const request = await client!.pool.connect();
    let requestError: unknown;
    try {
      await request.query("begin");
      await request.query(`lock table ${schemaName}.calls in row exclusive mode`);
      const applied = applyInTransaction(client!.db, {
        fileName,
        contents: `alter table ${schemaName}.people add column added int; select pg_sleep(0.3); alter table ${schemaName}.calls add column added int;`,
        checksum: "second",
      });
      // The request asks for people while the file has it and before the file asks for calls. So it waits
      // longer than the file does, and would be the one PostgreSQL ends if both looked for a deadlock equally soon.
      await vi.waitFor(async () => {
        const held = await client!.db.execute<{ count: string }>(sql`select count(*) from pg_locks where granted and mode = 'AccessExclusiveLock' and relation = ${`${schemaName}.people`}::regclass`);
        expect(Number(held.rows[0]?.count)).toBe(1);
      }, { timeout: 5000, interval: 5 });
      await request.query(`insert into ${schemaName}.people values (1)`).catch((error: unknown) => { requestError = error; });
      await request.query("commit");
      await applied;
    } finally {
      request.release();
    }

    expect(requestError).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining("met a deadlock")]);
    expect(await columns()).toEqual(["calls.added", "people.added"]);
    expect(await recorded()).toEqual([{ checksum: "second" }]);
  });
});
