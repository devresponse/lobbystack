import { afterEach, describe, expect, it, vi } from "vitest";

import { jobQueues, type JobEnvelope, type JobQueue } from "@lobbystack/jobs";

// BullMQ's Worker without Redis: each one remembers its queue, its options
// and its listeners, so the test sees what startQueueWorkers asked for.
const mocks = vi.hoisted(() => ({
  workers: [] as Array<{ name: string; concurrency: number; prefix: string; listeners: Map<string, (...args: unknown[]) => void> }>,
  failedCounts: [] as Array<Record<string, unknown>>,
}));

vi.mock("bullmq", async (importOriginal) => ({
  ...(await importOriginal<typeof import("bullmq")>()),
  Worker: class {
    readonly listeners = new Map<string, (...args: unknown[]) => void>();
    constructor(name: string, _processor: unknown, options: { concurrency: number; prefix: string; connection: { disconnect: () => void } }) {
      // No Redis is touched: the options' connection is made lazily, and this closes it at once.
      options.connection.disconnect();
      mocks.workers.push({ name, concurrency: options.concurrency, prefix: options.prefix, listeners: this.listeners });
    }
    on(event: string, listener: (...args: unknown[]) => void) {
      this.listeners.set(event, listener);
      return this;
    }
  },
}));

vi.mock("@lobbystack/telemetry/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lobbystack/telemetry/node")>()),
  getMeter: () => ({ createCounter: () => ({ add: (_value: number, attributes: Record<string, unknown>) => mocks.failedCounts.push(attributes) }) }),
}));

import { queueConcurrency, startQueueWorkers } from "./queueWorkers";

afterEach(() => {
  mocks.workers.length = 0;
  mocks.failedCounts.length = 0;
  vi.restoreAllMocks();
});

describe("each queue's slots on a copy of the worker", () => {
  const expected: Record<JobQueue, number> = { critical: 8, default: 8, bulk: 2, maintenance: 8, webhooks: 8, "text-replies": 8, translations: 8 };

  it("gives the replies to texts AI_TEXT_REPLIES_CONCURRENCY slots, 8 unless set, and every other queue its own number", () => {
    for (const queue of jobQueues) expect(queueConcurrency(queue, {})).toBe(expected[queue]);
    const env = { AI_TEXT_REPLIES_CONCURRENCY: "20" };
    expect(queueConcurrency("text-replies", env)).toBe(20);
    // The setting is the replies' alone: the default queue keeps its 8, whatever it says.
    for (const queue of jobQueues.filter((name) => name !== "text-replies")) expect(queueConcurrency(queue, env)).toBe(expected[queue]);
  });

  it("gives the translations AI_TRANSLATION_CONCURRENCY slots, 8 unless set, which no other queue reads", () => {
    const env = { AI_TRANSLATION_CONCURRENCY: "3" };
    expect(queueConcurrency("translations", env)).toBe(3);
    for (const queue of jobQueues.filter((name) => name !== "translations")) expect(queueConcurrency(queue, env)).toBe(expected[queue]);
    // Each of the two settings moves its own queue only.
    expect(queueConcurrency("translations", { AI_TEXT_REPLIES_CONCURRENCY: "20" })).toBe(8);
  });

  it("refuses an AI_TRANSLATION_CONCURRENCY it can't read, which the worker checks before it takes any job", () => {
    expect(() => queueConcurrency("translations", { AI_TRANSLATION_CONCURRENCY: "many" })).toThrow("AI_TRANSLATION_CONCURRENCY must be a whole number from 1 to 50");
    expect(queueConcurrency("default", { AI_TRANSLATION_CONCURRENCY: "many" })).toBe(8);
  });

  it("refuses an AI_TEXT_REPLIES_CONCURRENCY it can't read, which the worker checks before it takes any job", () => {
    expect(() => queueConcurrency("text-replies", { AI_TEXT_REPLIES_CONCURRENCY: "lots" })).toThrow("AI_TEXT_REPLIES_CONCURRENCY must be a whole number from 1 to 50");
    expect(queueConcurrency("default", { AI_TEXT_REPLIES_CONCURRENCY: "lots" })).toBe(8);
  });
});

describe("startQueueWorkers", () => {
  it("starts one worker for every queue, the replies to texts and the translations included, each with its slots", () => {
    const processors: JobQueue[] = [];
    startQueueWorkers((queue) => {
      processors.push(queue);
      return async () => ({ status: "completed" });
    }, { prefix: "test-prefix", env: { AI_TEXT_REPLIES_CONCURRENCY: "12", AI_TRANSLATION_CONCURRENCY: "5" } });
    expect(processors).toEqual([...jobQueues]);
    expect(mocks.workers.map(({ name, concurrency, prefix }) => [name, concurrency, prefix])).toEqual([
      ["critical", 8, "test-prefix"],
      ["default", 8, "test-prefix"],
      ["bulk", 2, "test-prefix"],
      ["maintenance", 8, "test-prefix"],
      ["webhooks", 8, "test-prefix"],
      ["text-replies", 12, "test-prefix"],
      ["translations", 5, "test-prefix"],
    ]);
    // Without an error listener Node would end the process on a lost Redis connection.
    for (const worker of mocks.workers) expect([...worker.listeners.keys()].sort()).toEqual(["error", "failed"]);
  });

  it("logs and counts a reply's failed try under its own queue", () => {
    startQueueWorkers(() => async () => ({ status: "completed" }), { prefix: "test-prefix", env: {} });
    const replies = mocks.workers.find((worker) => worker.name === "text-replies")!;
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const data = { jobId: "0c9d8e7f-6a5b-4c3d-8e1f-2a3b4c5d6e7f", type: "sms.answer", queue: "text-replies", businessId: "3f0f8c3e-1f3a-4a9a-8f3e-1f3a4a9a8f3e", payload: { messageId: "3f0f8c3e-1f3a-4a9a-8f3e-1f3a4a9a8f40" }, trace: {}, idempotencyKey: "message:3f0f8c3e-1f3a-4a9a-8f3e-1f3a4a9a8f40:answer", scheduled: false } satisfies JobEnvelope;
    replies.listeners.get("failed")!({ id: "job-1", data, attemptsMade: 1, opts: { attempts: 5 } }, new Error("model unavailable"));
    expect(mocks.failedCounts).toEqual([{ "messaging.destination.name": "text-replies", "lobbystack.job_type": "sms.answer" }]);
    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toMatchObject({ event: "job.failed", queue: "text-replies", type: "sms.answer", attempt: 1, willRetry: true });
  });
});
