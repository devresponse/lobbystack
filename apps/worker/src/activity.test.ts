import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { JobEnvelope } from "@lobbystack/contracts";
import { recordProductEvent, refreshBusinessActivity, refreshContactActivity } from "@lobbystack/domain";

vi.mock("@lobbystack/domain", async (importOriginal) => ({
  ...await importOriginal<typeof import("@lobbystack/domain")>(),
  refreshBusinessActivity: vi.fn(),
  refreshContactActivity: vi.fn(),
  recordProductEvent: vi.fn(),
}));

import { handleJob } from "./handlers";

afterEach(() => { vi.clearAllMocks(); });

describe("the activity count the All businesses page reads", () => {
  const job: JobEnvelope = { jobId: randomUUID(), type: "activity.refresh", queue: "maintenance", businessId: null, payload: {}, trace: {}, idempotencyKey: "activity-refresh", scheduled: true, recurring: true };
  const domain = { db: undefined as never };
  const lines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);

  it("counts for the whole deployment and says nothing when every business was up to date", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.mocked(refreshBusinessActivity).mockResolvedValue({ counted: 412, caughtUp: 0, waiting: 0 });
    // Appointments that started and texts whose raise was skipped: routine.
    vi.mocked(refreshContactActivity).mockResolvedValue({ filled: 0, raised: 7 });

    expect(await handleJob(job, { domain })).toEqual({ status: "completed", entityId: "412:0:0:0:7" });
    expect(refreshBusinessActivity).toHaveBeenCalledWith(domain);
    expect(refreshContactActivity).toHaveBeenCalledWith(domain);
    expect(info).not.toHaveBeenCalled();
    // A job for no business in particular leaves no product event.
    expect(recordProductEvent).not.toHaveBeenCalled();
    info.mockRestore();
  });

  it("logs a run that counted businesses from the start, and how many still wait", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.mocked(refreshBusinessActivity).mockResolvedValue({ counted: 0, caughtUp: 300, waiting: 1_700 });
    vi.mocked(refreshContactActivity).mockResolvedValue({ filled: 0, raised: 0 });

    expect(await handleJob(job, { domain })).toEqual({ status: "completed", entityId: "0:300:1700:0:0" });
    expect(lines(info)).toEqual([expect.objectContaining({ level: "info", message: "ops.activity.refresh", counted: 0, caughtUp: 300, waiting: 1_700 })]);
    info.mockRestore();
  });

  it("skips when another worker holds the count or there is no business yet", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.mocked(refreshBusinessActivity).mockResolvedValue({ counted: 0, caughtUp: 0, waiting: 0 });
    vi.mocked(refreshContactActivity).mockResolvedValue({ filled: 0, raised: 0 });

    expect(await handleJob(job, { domain })).toEqual({ status: "skipped", entityId: "0:0:0:0:0" });
    expect(info).not.toHaveBeenCalled();
    info.mockRestore();
  });

  it("logs a run that filled in contacts' missing last activity", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.mocked(refreshBusinessActivity).mockResolvedValue({ counted: 0, caughtUp: 0, waiting: 0 });
    vi.mocked(refreshContactActivity).mockResolvedValue({ filled: 2_000, raised: 3 });

    expect(await handleJob(job, { domain })).toEqual({ status: "completed", entityId: "0:0:0:2000:3" });
    expect(lines(info)).toEqual([expect.objectContaining({ level: "info", message: "ops.contact_activity.refresh", filled: 2_000, raised: 3 })]);
    info.mockRestore();
  });
});
