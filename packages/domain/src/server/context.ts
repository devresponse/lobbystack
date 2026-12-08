import type { Database } from "@lobbystack/db";
import type { SchedulerAccess } from "@lobbystack/providers/schedulers/access";

import type { SnapshotCacheClient } from "./snapshotCache";

export type DomainContext = {
  db: Database;
  embeddings?: { fingerprint?: string; embed(values: string[], onUsage?: (usage: unknown) => Promise<void> | void): Promise<number[][]> };
  snapshotCache?: SnapshotCacheClient;
  /**
   * Cal.com and Calendly, for services that book there
   * (docs/features/calendar-integrations.md). Without it, or without the
   * linked scheduler's client, those services take requests as messages.
   */
  schedulers?: SchedulerAccess;
  /**
   * The worker's database, for a dashboard request that hands part of its
   * work to the worker's role: connecting or linking a scheduler refreshes
   * its token and sets up its webhook as the worker does. Without it, `db`
   * is used, as in the worker, the API and calls.
   */
  workerDb?: Database;
};
