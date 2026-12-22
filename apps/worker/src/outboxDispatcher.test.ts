import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@lobbystack/db";

const mocks = vi.hoisted(() => ({
  claimOutboxBatch: vi.fn(),
  markOutboxPublished: vi.fn(),
  markOutboxFailed: vi.fn(),
  prunePublishedOutbox: vi.fn(),
  enqueueJob: vi.fn(),
  histogramRecords: [] as Array<{ name: string; attributes: Record<string, unknown> }>,
  counterAdds: [] as Array<{ name: string; attributes: Record<string, unknown> }>,
  logEvent: vi.fn(),
  reportError: vi.fn(),
  callContexts: [] as unknown[],
}));

vi.mock("@lobbystack/telemetry/node", () => ({
  getMeter: () => ({
    createCounter: (name: string) => ({ add: (_value: number, attributes: Record<string, unknown>) => mocks.counterAdds.push({ name, attributes }) }),
    createHistogram: (name: string) => ({ record: (_value: number, attributes: Record<string, unknown>) => mocks.histogramRecords.push({ name, attributes }) }),
  }),
  redactOtelExceptionText: (value: string) => value,
  logEvent: mocks.logEvent,
  reportError: mocks.reportError,
  withCallContext: (ids: unknown, callback: () => unknown) => {
    mocks.callContexts.push(ids);
    return callback();
  },
}));

vi.mock("@lobbystack/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lobbystack/db")>()),
  claimOutboxBatch: mocks.claimOutboxBatch,
  markOutboxPublished: mocks.markOutboxPublished,
  markOutboxFailed: mocks.markOutboxFailed,
  prunePublishedOutbox: mocks.prunePublishedOutbox,
}));

vi.mock("@lobbystack/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lobbystack/jobs")>()),
  enqueueJob: mocks.enqueueJob,
}));

import { OutboxDispatcher } from "./outboxDispatcher";

describe("OutboxDispatcher", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.histogramRecords.length = 0;
    mocks.counterAdds.length = 0;
    mocks.callContexts.length = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const row = { id: "00000000-0000-4000-8000-000000000001", topic: "notification.dispatch", businessId: null, aggregateType: "notification", aggregateId: null, dedupeKey: "stable-consumer-key", payload: {}, lockedBy: "dispatcher:claim-one", lockedAt: new Date(), createdAt: new Date(), attempts: 1 };

  it("passes the claim fence to completion while preserving the consumer idempotency key", async () => {
    mocks.claimOutboxBatch.mockResolvedValue([row]);
    mocks.markOutboxPublished.mockResolvedValue(true);
    const queues = new Map(["critical", "default", "bulk", "maintenance"].map((name) => [name, {} as never]));
    const db = {} as Database;
    await new OutboxDispatcher(db, queues).dispatchOnce();
    expect(mocks.enqueueJob).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ idempotencyKey: row.dedupeKey }));
    expect(mocks.markOutboxPublished).toHaveBeenCalledWith(db, row);
    expect(mocks.markOutboxFailed).not.toHaveBeenCalled();
  });

  it("passes the same claim fence on publish failure", async () => {
    mocks.claimOutboxBatch.mockResolvedValue([row]);
    const error = new Error("queue unavailable");
    mocks.enqueueJob.mockRejectedValue(error);
    const queues = new Map(["critical", "default", "bulk", "maintenance"].map((name) => [name, {} as never]));
    const db = {} as Database;
    await new OutboxDispatcher(db, queues).dispatchOnce();
    expect(mocks.markOutboxFailed).toHaveBeenCalledWith(db, row, error, expect.any(Date));
    expect(mocks.markOutboxPublished).not.toHaveBeenCalled();
  });

  it("logs a failed dispatch with the call it's about, and reports a dead letter", async () => {
    const recording = { ...row, topic: "call.saveRecording", businessId: "00000000-0000-4000-8000-000000000002", payload: { callId: "call_1", sessionId: "rtc_1" }, attempts: 10 };
    mocks.claimOutboxBatch.mockResolvedValue([recording]);
    const error = new Error("queue unavailable");
    mocks.enqueueJob.mockRejectedValue(error);
    mocks.markOutboxFailed.mockResolvedValue(true);
    const queues = new Map(["critical", "default", "bulk", "maintenance"].map((name) => [name, {} as never]));
    await new OutboxDispatcher({} as Database, queues).dispatchOnce();
    expect(mocks.callContexts).toEqual([{ businessId: "00000000-0000-4000-8000-000000000002", callId: "call_1", sessionId: "rtc_1" }]);
    expect(mocks.logEvent).toHaveBeenCalledWith("error", "outbox.dispatch_failed", { topic: "call.saveRecording", outboxId: row.id, attempt: 10, deadLettered: true, error });
    expect(mocks.reportError).toHaveBeenCalledWith(error, { operation: "outbox.dispatch", topic: "call.saveRecording", outboxId: row.id });
  });

  it("logs a failed dispatch that will be retried as a warning, without a report", async () => {
    mocks.claimOutboxBatch.mockResolvedValue([row]);
    mocks.enqueueJob.mockRejectedValue(new Error("queue unavailable"));
    mocks.markOutboxFailed.mockResolvedValue(false);
    const queues = new Map(["critical", "default", "bulk", "maintenance"].map((name) => [name, {} as never]));
    await new OutboxDispatcher({} as Database, queues).dispatchOnce();
    expect(mocks.callContexts).toEqual([{}]);
    expect(mocks.logEvent).toHaveBeenCalledWith("warn", "outbox.dispatch_failed", expect.objectContaining({ topic: "notification.dispatch", attempt: 1, deadLettered: false }));
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("queues the reply to a text on the text-replies queue, and an alert beside it on the default one", async () => {
    // Each reply holds its slot while the model writes, so it gets a queue of its own (docs/architecture/overview.md#know-the-worker-queues).
    const answer = { ...row, id: "00000000-0000-4000-8000-000000000003", topic: "sms.answer", businessId: "00000000-0000-4000-8000-000000000002", aggregateType: "message", aggregateId: "00000000-0000-4000-8000-000000000004", dedupeKey: "message:00000000-0000-4000-8000-000000000004:answer", payload: { messageId: "00000000-0000-4000-8000-000000000004", hasMedia: false, to: "+14375550100" } };
    mocks.claimOutboxBatch.mockResolvedValue([answer, row]);
    mocks.markOutboxPublished.mockResolvedValue(true);
    const { jobQueues } = await import("@lobbystack/jobs");
    const queues = new Map(jobQueues.map((name) => [name, { name } as never]));
    await new OutboxDispatcher({} as Database, queues).dispatchOnce();
    expect(mocks.enqueueJob.mock.calls.map(([queue, input]) => [(queue as { name: string }).name, input.type, input.idempotencyKey])).toEqual([
      ["text-replies", "sms.answer", answer.dedupeKey],
      ["default", "notification.dispatch", row.dedupeKey],
    ]);
    expect(mocks.markOutboxFailed).not.toHaveBeenCalled();
  });

  it("queues a conversation's translation on the translations queue, and the live update beside it on the default one", async () => {
    // Each translation holds its slot while the model answers, so they get a queue of their own (docs/architecture/overview.md#know-the-worker-queues).
    const conversationId = "00000000-0000-4000-8000-000000000005";
    const translation = { ...row, id: "00000000-0000-4000-8000-000000000006", topic: "conversation.translate", businessId: "00000000-0000-4000-8000-000000000002", aggregateType: "conversation", aggregateId: conversationId, dedupeKey: `conversation:${conversationId}:translate:message:00000000-0000-4000-8000-000000000004`, payload: { conversationId } };
    const update = { ...row, id: "00000000-0000-4000-8000-000000000007", topic: "realtime.publish", businessId: translation.businessId, aggregateType: "conversation", aggregateId: conversationId, dedupeKey: `conversation:${conversationId}:message:00000000-0000-4000-8000-000000000004`, payload: { type: "message.upserted", entityId: conversationId } };
    mocks.claimOutboxBatch.mockResolvedValue([translation, update]);
    mocks.markOutboxPublished.mockResolvedValue(true);
    const { jobQueues } = await import("@lobbystack/jobs");
    const queues = new Map(jobQueues.map((name) => [name, { name } as never]));
    await new OutboxDispatcher({} as Database, queues).dispatchOnce();
    expect(mocks.enqueueJob.mock.calls.map(([queue, input]) => [(queue as { name: string }).name, input.type, input.idempotencyKey])).toEqual([
      ["translations", "conversation.translate", translation.dedupeKey],
      ["default", "realtime.publish", update.dedupeKey],
    ]);
    expect(mocks.markOutboxFailed).not.toHaveBeenCalled();
  });

  it("queues an ended call's summary on the call-summaries queue and its survey's answers on the survey-answers queue, and the live update beside them on the default one", async () => {
    // Both wait on the model, one job for each call, so each has a queue of its own (docs/architecture/overview.md#know-the-worker-queues).
    const businessId = "00000000-0000-4000-8000-000000000002";
    const callId = "00000000-0000-4000-8000-000000000008";
    const responseId = "00000000-0000-4000-8000-000000000009";
    const summary = { ...row, id: "00000000-0000-4000-8000-00000000000a", topic: "conversation.finalizeSession", businessId, aggregateType: "call", aggregateId: callId, dedupeKey: `call:${callId}:finalize`, payload: { callId } };
    const answers = { ...row, id: "00000000-0000-4000-8000-00000000000b", topic: "survey.fill", businessId, aggregateType: "survey_response", aggregateId: responseId, dedupeKey: `survey-response:${responseId}:fill`, payload: { responseId, callId } };
    const update = { ...row, id: "00000000-0000-4000-8000-00000000000c", topic: "realtime.publish", businessId, aggregateType: "call", aggregateId: callId, dedupeKey: `call:${callId}:completed:3`, payload: { type: "call.completed", entityId: callId, revision: 3 } };
    mocks.claimOutboxBatch.mockResolvedValue([update, summary, answers]);
    mocks.markOutboxPublished.mockResolvedValue(true);
    const { jobQueues } = await import("@lobbystack/jobs");
    const queues = new Map(jobQueues.map((name) => [name, { name } as never]));
    await new OutboxDispatcher({} as Database, queues).dispatchOnce();
    expect(mocks.enqueueJob.mock.calls.map(([queue, input]) => [(queue as { name: string }).name, input.type, input.idempotencyKey])).toEqual([
      ["default", "realtime.publish", update.dedupeKey],
      ["call-summaries", "conversation.finalizeSession", summary.dedupeKey],
      ["survey-answers", "survey.fill", answers.dedupeKey],
    ]);
    expect(mocks.markOutboxFailed).not.toHaveBeenCalled();
  });

  it("does not report a fenced claim as published", async () => {
    mocks.claimOutboxBatch.mockResolvedValue([row]);
    mocks.markOutboxPublished.mockResolvedValue(false);
    const queues = new Map(["critical", "default", "bulk", "maintenance"].map((name) => [name, {} as never]));
    await new OutboxDispatcher({} as Database, queues).dispatchOnce();
    expect(mocks.markOutboxPublished).toHaveBeenCalledWith(expect.anything(), row);
    expect(mocks.counterAdds.some((entry) => entry.name === "lobbystack.outbox.published")).toBe(false);
    expect(mocks.histogramRecords).toContainEqual({ name: "lobbystack.outbox.publish_duration_ms", attributes: { topic: "notification.dispatch", outcome: "fenced" } });
  });

  describe("snapshot refreshes in one batch", () => {
    const clinic = "00000000-0000-4000-8000-0000000000c1";
    const studio = "00000000-0000-4000-8000-0000000000c2";
    let next = 10;
    const refresh = (businessId: string, reason: string) => ({ ...row, id: `00000000-0000-4000-8000-0000000000${next++}`, topic: "snapshot.refresh", businessId, aggregateType: "business", dedupeKey: `refresh:${reason}`, payload: { businessId, reason } });
    const queues = new Map(["critical", "default", "bulk", "maintenance"].map((name) => [name, {} as never]));

    it("queues one rebuild per business and marks the rest published without a job", async () => {
      // A text entry saved with its audience queues two, AI settings with a language three.
      const rows = [refresh(clinic, "snippet_created"), refresh(clinic, "knowledge_audience_changed"), refresh(studio, "business_updated"), { ...row, topic: "business.generateSummary", businessId: clinic, dedupeKey: "summary" }, refresh(clinic, "receptionist_updated")];
      mocks.claimOutboxBatch.mockResolvedValue(rows);
      mocks.markOutboxPublished.mockResolvedValue(true);
      const db = {} as Database;
      await expect(new OutboxDispatcher(db, queues).dispatchOnce()).resolves.toBe(5);
      expect(mocks.enqueueJob.mock.calls.map(([, input]) => [input.type, input.businessId, input.idempotencyKey])).toEqual([
        ["snapshot.refresh", clinic, "refresh:snippet_created"],
        ["snapshot.refresh", studio, "refresh:business_updated"],
        ["business.generateSummary", clinic, "summary"],
      ]);
      expect(mocks.markOutboxPublished.mock.calls.map(([, claimed]) => claimed)).toEqual(rows);
      expect(mocks.counterAdds.filter((entry) => entry.name === "lobbystack.outbox.coalesced")).toHaveLength(2);
      expect(mocks.counterAdds.filter((entry) => entry.name === "lobbystack.outbox.published")).toHaveLength(5);
      expect(mocks.histogramRecords.filter((entry) => entry.name === "lobbystack.outbox.publish_duration_ms").map((entry) => entry.attributes.outcome))
        .toEqual(["success", "coalesced", "success", "success", "coalesced"]);
    });

    it("queues the next refresh itself when the business's first one failed to queue", async () => {
      const rows = [refresh(clinic, "snippet_created"), refresh(clinic, "knowledge_audience_changed")];
      mocks.claimOutboxBatch.mockResolvedValue(rows);
      mocks.enqueueJob.mockRejectedValueOnce(new Error("queue unavailable"));
      mocks.markOutboxPublished.mockResolvedValue(true);
      mocks.markOutboxFailed.mockResolvedValue(false);
      const db = {} as Database;
      await new OutboxDispatcher(db, queues).dispatchOnce();
      expect(mocks.enqueueJob).toHaveBeenCalledTimes(2);
      expect(mocks.markOutboxFailed).toHaveBeenCalledWith(db, rows[0], expect.any(Error), expect.any(Date));
      expect(mocks.markOutboxPublished).toHaveBeenCalledWith(db, rows[1]);
      expect(mocks.counterAdds.some((entry) => entry.name === "lobbystack.outbox.coalesced")).toBe(false);
    });

    it("leaves a coalesced row unpublished when another dispatcher holds its claim", async () => {
      const rows = [refresh(clinic, "snippet_created"), refresh(clinic, "knowledge_audience_changed")];
      mocks.claimOutboxBatch.mockResolvedValue(rows);
      mocks.markOutboxPublished.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await new OutboxDispatcher({} as Database, queues).dispatchOnce();
      expect(mocks.enqueueJob).toHaveBeenCalledTimes(1);
      expect(mocks.counterAdds.some((entry) => entry.name === "lobbystack.outbox.coalesced")).toBe(false);
      expect(mocks.histogramRecords.filter((entry) => entry.name === "lobbystack.outbox.publish_duration_ms").map((entry) => entry.attributes.outcome)).toEqual(["success", "fenced"]);
    });
  });

  it("retries polling after a transient database failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const abort = new AbortController();
    mocks.claimOutboxBatch
      .mockRejectedValueOnce(new Error("database unavailable"))
      .mockImplementationOnce(async () => {
        abort.abort();
        return [];
      });

    const dispatcher = new OutboxDispatcher({} as Database, new Map());
    const run = dispatcher.run(abort.signal);
    await run;

    expect(mocks.claimOutboxBatch).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledWith("outbox dispatcher poll failed; retrying", "database unavailable");
  });

  it("prunes published rows older than two weeks in batches while idle, then waits an hour", async () => {
    vi.useFakeTimers({ now: new Date("2026-03-01T00:00:00Z"), toFake: ["Date"] });
    const abort = new AbortController();
    let polls = 0;
    mocks.claimOutboxBatch.mockImplementation(async () => {
      polls += 1;
      if (polls === 3) abort.abort();
      return [];
    });
    mocks.prunePublishedOutbox.mockResolvedValueOnce(5_000).mockResolvedValueOnce(12);
    const db = {} as Database;
    await new OutboxDispatcher(db, new Map()).run(abort.signal);
    expect(mocks.prunePublishedOutbox).toHaveBeenCalledTimes(2);
    expect(mocks.prunePublishedOutbox).toHaveBeenCalledWith(db, { publishedBefore: new Date("2026-02-15T00:00:00Z"), limit: 5_000 });
  });
});
