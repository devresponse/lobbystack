import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { JobEnvelope } from "@lobbystack/contracts";
import { enqueueOutbox } from "@lobbystack/db";
import { queueStarterFactsRefreshInTransaction, unlinkReleasedWhatsAppNumberInTransaction } from "@lobbystack/domain";
import { reportWarning } from "@lobbystack/telemetry/node";

const mocks = vi.hoisted(() => {
  const numberId = "8b0f0f5e-3a43-4f4e-9d39-6f1f0c2b7a11";
  const query = { from: () => query, where: async () => [{ id: numberId }] };
  // Every update finds the number: active when it's claimed for release, then reclaiming once released.
  const update = { set: () => update, where: () => update, returning: async () => [{ id: numberId, providerPhoneId: "PN123", e164: "+16045550100" }] };
  return { numberId, select: () => query, update: () => update };
});

vi.mock("@lobbystack/db", async (importOriginal) => ({
  ...await importOriginal<typeof import("@lobbystack/db")>(),
  withBusinessTransaction: async (_db: unknown, _scope: unknown, callback: (tx: unknown) => unknown) => await callback({ select: mocks.select, update: mocks.update }),
  enqueueOutbox: vi.fn(async () => randomUUID()),
}));

vi.mock("@lobbystack/domain", async (importOriginal) => ({
  ...await importOriginal<typeof import("@lobbystack/domain")>(),
  queueStarterFactsRefreshInTransaction: vi.fn(async () => undefined),
  unlinkReleasedWhatsAppNumberInTransaction: vi.fn(async () => false),
}));

vi.mock("@lobbystack/telemetry/node", async (importOriginal) => ({
  ...await importOriginal<typeof import("@lobbystack/telemetry/node")>(),
  reportWarning: vi.fn(async () => undefined),
}));

import { handleJob } from "./handlers";

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

function sweep(businessId: string): JobEnvelope {
  return { jobId: randomUUID(), type: "phoneNumber.reclaim", queue: "maintenance", businessId, payload: {}, trace: {}, idempotencyKey: `phone-number-reclaim:${businessId}`, scheduled: true, recurring: true };
}

describe("phoneNumber.reclaim sweep", () => {
  it("queues a new release each hour, so a failed release is tried again", async () => {
    const businessId = randomUUID();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-09T14:05:00Z"));
    await handleJob(sweep(businessId), { domain: { db: {} as never } });
    vi.setSystemTime(new Date("2026-10-09T15:05:00Z"));
    await handleJob(sweep(businessId), { domain: { db: {} as never } });

    const keys = vi.mocked(enqueueOutbox).mock.calls.map(([, input]) => input.dedupeKey);
    expect(keys).toEqual([`phone-number:${mocks.numberId}:reclaim:2026-10-09T14`, `phone-number:${mocks.numberId}:reclaim:2026-10-09T15`]);
  });
});

describe("phoneNumber.reclaim release", () => {
  const release = async (businessId: string) => {
    const releasePhoneNumber = vi.fn(async () => undefined);
    const job: JobEnvelope = { jobId: randomUUID(), type: "phoneNumber.reclaim", queue: "maintenance", businessId, payload: { phoneNumberId: mocks.numberId }, trace: {}, idempotencyKey: `phone-number:${mocks.numberId}:reclaim`, scheduled: false };
    expect(await handleJob(job, { domain: { db: {} as never }, twilio: { releasePhoneNumber } as never })).toMatchObject({ status: "completed" });
    return releasePhoneNumber;
  };

  it("refreshes the receptionist's snapshot and the starter contact answer once the number is released", async () => {
    const businessId = randomUUID();
    const releasePhoneNumber = await release(businessId);
    expect(releasePhoneNumber).toHaveBeenCalledWith({ providerPhoneId: "PN123" });
    expect(vi.mocked(enqueueOutbox)).toHaveBeenCalledWith(expect.anything(), { topic: "snapshot.refresh", businessId, aggregateType: "phone_number", aggregateId: mocks.numberId, dedupeKey: `phone-number:${mocks.numberId}:snapshot:released`, payload: { businessId, reason: "phone_number_released" } });
    expect(vi.mocked(queueStarterFactsRefreshInTransaction)).toHaveBeenCalledWith(expect.anything(), businessId);
    expect(reportWarning).not.toHaveBeenCalled();
  });

  it("takes the number away from WhatsApp too, and tells the operator that Twilio still has it there", async () => {
    vi.mocked(unlinkReleasedWhatsAppNumberInTransaction).mockResolvedValueOnce(true);
    const businessId = randomUUID();
    await release(businessId);
    expect(unlinkReleasedWhatsAppNumberInTransaction).toHaveBeenCalledWith(expect.anything(), { businessId, number: "+16045550100" });
    expect(reportWarning).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("WhatsApp sender") }), { operation: "job.phoneNumber.reclaim", businessId });
  });
});
