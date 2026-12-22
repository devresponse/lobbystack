import { refreshBusinessActivity, refreshContactActivity } from "@lobbystack/domain";
import { logEvent } from "@lobbystack/telemetry/node";

import type { JobResult, WorkerDependencies } from "./handlers";

/**
 * Keeps the counts the All businesses page reads (business_activity_daily) up
 * to date for every business of the deployment. A run logs only when it
 * counted businesses from the start or left some waiting, as after a deploy
 * or a time zone change, so an ordinary run every five minutes says nothing.
 *
 * Then brings each contact's last activity, which the Contacts list sorts by,
 * up to date (refreshContactActivity): appointments that started and times a
 * trigger left behind. It logs only when it filled in times that were
 * missing, which only a migration that couldn't reach every contact leaves.
 */
export async function refreshActivity(dependencies: Pick<WorkerDependencies, "domain">): Promise<JobResult> {
  const outcome = await refreshBusinessActivity(dependencies.domain);
  if (outcome.caughtUp > 0 || outcome.waiting > 0) logEvent("info", "ops.activity.refresh", outcome);
  const contacts = await refreshContactActivity(dependencies.domain);
  if (contacts.filled > 0) logEvent("info", "ops.contact_activity.refresh", contacts);
  const changed = outcome.counted + outcome.caughtUp + contacts.filled + contacts.raised;
  return { status: changed > 0 ? "completed" : "skipped", entityId: `${outcome.counted}:${outcome.caughtUp}:${outcome.waiting}:${contacts.filled}:${contacts.raised}` };
}
