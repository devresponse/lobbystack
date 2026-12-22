import { DrizzleQueryError } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "../client";
import { applyInTransaction, failureReason } from "./apply";

const migration = { fileName: "0999_test.sql", contents: "select 1", checksum: "abc" };

/** A database whose transactions fail with these errors first, as Drizzle raises them: only the cause has the SQLSTATE. */
function failing(codes: string[]) {
  let attempts = 0;
  const db = {
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<void>) => {
      const code = codes[attempts];
      attempts += 1;
      if (code) throw new DrizzleQueryError("alter table contacts …", [], Object.assign(new Error(`SQLSTATE ${code}`), { code }));
      await callback({ execute: vi.fn() });
    }),
  } as unknown as Database;
  return { db, attempts: () => attempts };
}

describe("applying a migration beside the release still serving", () => {
  it("tries a file again after a deadlock or a lock it didn't get in time, a little later each time", async () => {
    const { db, attempts } = failing(["40P01", "55P03"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const waits: number[] = [];

    await applyInTransaction(db, migration, async (ms) => { waits.push(ms); });

    expect(attempts()).toBe(3);
    expect(waits).toEqual([500, 1000]);
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      "Migration 0999_test.sql met a deadlock with the running release; trying it again (1 of 9).",
      "Migration 0999_test.sql waited too long for a table the running release is using; trying it again (2 of 9).",
    ]);
    warn.mockRestore();
  });

  it("gives up after ten tries, with PostgreSQL's error", async () => {
    const { db, attempts } = failing(Array.from({ length: 12 }, () => "55P03"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(applyInTransaction(db, migration, async () => undefined)).rejects.toMatchObject({ cause: { code: "55P03" } });

    expect(attempts()).toBe(10);
    warn.mockRestore();
  });

  it("never tries a file again for any other error", async () => {
    const { db, attempts } = failing(["23505"]);

    await expect(applyInTransaction(db, migration, async () => undefined)).rejects.toMatchObject({ cause: { code: "23505" } });

    expect(attempts()).toBe(1);
  });
});

describe("why a command failed", () => {
  it("is PostgreSQL's own message, which Drizzle's leaves out", () => {
    const error = new DrizzleQueryError("alter table contacts …", [], new Error("canceling statement due to lock timeout"));
    expect(error.message).not.toContain("lock timeout");
    expect(failureReason(error)).toBe("canceling statement due to lock timeout");
  });

  it("is nothing for an error that says it itself", () => {
    expect(failureReason(new Error("Unknown database command: x"))).toBeUndefined();
    expect(failureReason("text")).toBeUndefined();
  });
});
