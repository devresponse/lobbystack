import { sql } from "drizzle-orm";

import type { Database } from "../client";

// How a migration file runs beside the release that is still serving, which
// it shares its tables with until the new containers take over.

/** What passes by itself when a file meets the running release, by SQLSTATE: 40P01 is a deadlock, 55P03 a lock the file's lock_timeout gave up on. */
const PASSES = new Map([
  ["40P01", "met a deadlock with the running release"],
  ["55P03", "waited too long for a table the running release is using"],
]);

/** Ten tries of a file that waits five seconds each take a little over a minute. */
const MAX_ATTEMPTS = 10;

/** What went wrong underneath: Drizzle's own message is the whole statement, and PostgreSQL's reason is its cause. */
function causeOf(error: unknown): { code?: unknown; message?: unknown } | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === "object" && cause !== null ? cause : undefined;
}

/** PostgreSQL's reason for a failed command, when the error's own message leaves it out. */
export function failureReason(error: unknown): string | undefined {
  const message = causeOf(error)?.message;
  return typeof message === "string" && message ? message : undefined;
}

/**
 * Runs a file and records it, in one transaction, so a failure never marks a
 * migration as done. PostgreSQL treats a multi-statement simple query as a
 * single implicit transaction, so the explicit one only adds the record.
 *
 * It gives way to the release still serving. A page that reads a table for
 * longer than the file waits for it, or a deadlock with a request, runs the
 * file again a moment later instead of ending the upgrade halfway. And in a
 * deadlock this session is nearly always the one PostgreSQL ends, because it
 * looks for one ten times sooner than the others do: they don't all try again,
 * and a call or a text would be lost. Only a superuser may set that, so
 * another role leaves it, and takes its chance.
 */
export async function applyInTransaction(
  db: Database,
  migration: { fileName: string; contents: string; checksum: string },
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('deadlock_timeout', '100ms', true) from pg_roles where rolname = current_user and rolsuper`);
        await tx.execute(sql.raw(migration.contents));
        await tx.execute(sql`
          insert into public.__lobbystack_migrations (name, checksum)
          values (${migration.fileName}, ${migration.checksum})
          on conflict (name) do update set checksum = excluded.checksum, applied_at = now()
        `);
      });
      return;
    } catch (error) {
      const met = PASSES.get(String(causeOf(error)?.code));
      if (!met || attempt >= MAX_ATTEMPTS) throw error;
      console.warn(`Migration ${migration.fileName} ${met}; trying it again (${attempt} of ${MAX_ATTEMPTS - 1}).`);
      await wait(500 * attempt);
    }
  }
}
