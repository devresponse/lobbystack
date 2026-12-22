import { sql } from "drizzle-orm";

import { withBusinessTransaction } from "@lobbystack/db";

import type { DomainContext } from "./context";

// contacts.last_activity_at, which the Contacts list sorts by, is kept by
// database triggers on calls, messages, conversations and appointments
// (migration 0197). A trigger never waits for a contact another transaction
// holds, and no write marks an appointment's start passing, so the worker's
// activity job (every five minutes) runs app.refresh_contact_activity: it
// raises the times those left behind and fills in any that are missing.
// docs/features/contacts.md#know-what-orders-the-list.

/** Contacts one pass fills in when their time is missing. */
export const CONTACT_ACTIVITY_BATCH = 1_000;

/** How long one run goes on filling in missing times; the rest waits for the next run. */
export const CONTACT_ACTIVITY_BUDGET_MS = 15_000;

export type ContactActivityRefresh = {
  /** Contacts whose missing time was filled in. */
  filled: number;
  /** Contacts whose time was raised to a later call, text or started appointment. */
  raised: number;
};

async function contactActivityPass(context: DomainContext, batch: number): Promise<ContactActivityRefresh> {
  const rows = await withBusinessTransaction(context.db, { actorType: "worker" }, async (tx) => (await tx.execute<{ filled: number | string; raised: number | string }>(sql`
    select filled, raised from app.refresh_contact_activity(${batch})
  `)).rows);
  return { filled: Number(rows[0]?.filled ?? 0), raised: Number(rows[0]?.raised ?? 0) };
}

/**
 * Brings every contact's last activity up to date for the whole deployment:
 * one pass, then more while a pass fills in a whole batch and time is left,
 * each in a transaction of its own. A pass that another worker's pass holds
 * off changes nothing.
 */
export async function refreshContactActivity(context: DomainContext, options: { batch?: number; budgetMs?: number; clock?: () => number } = {}): Promise<ContactActivityRefresh> {
  const clock = options.clock ?? Date.now;
  const batch = options.batch ?? CONTACT_ACTIVITY_BATCH;
  const deadline = clock() + (options.budgetMs ?? CONTACT_ACTIVITY_BUDGET_MS);
  const total: ContactActivityRefresh = { filled: 0, raised: 0 };
  for (;;) {
    const pass = await contactActivityPass(context, batch);
    total.filled += pass.filled;
    total.raised += pass.raised;
    if (pass.filled < batch || clock() >= deadline) return total;
  }
}
