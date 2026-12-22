import { afterEach, describe, expect, it, vi } from "vitest";

import { jobQueues, type JobEnvelope, type JobQueue } from "@lobbystack/jobs";

// BullMQ's Worker and the copy's handles on its queues without Redis: each
// one remembers its queue, its options and its listeners, so the test sees
// what startQueueWorkers and openCopyQueues asked for.
const mocks = vi.hoisted(() => ({
  workers: [] as Array<{ name: string; concurrency: number; prefix: string; connection: unknown; listeners: Map<string, (...args: unknown[]) => void> }>,
  queues: [] as Array<{ name: string; prefix: string; connection: { status: string; options: { connectionName?: string } }; listeners: string[] }>,
  closed: [] as string[],
  failedCounts: [] as Array<Record<string, unknown>>,
}));

// A handle on a queue without Redis: the jobs package's createQueue would open BullMQ's Queue, which connects at once.
vi.mock("@lobbystack/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lobbystack/jobs")>()),
  createQueue: (name: string, options: { prefix: string; connection: { status: string; options: { connectionName?: string } } }) => {
    const entry: (typeof mocks.queues)[number] = { name, prefix: options.prefix, connection: options.connection, listeners: [] };
    mocks.queues.push(entry);
    return {
      on(event: string) {
        entry.listeners.push(event);
        return this;
      },
      async close() {
        // What the shared connection was doing when this handle closed: still there, for its last commands.
        mocks.closed.push(`${entry.name}:${entry.connection.status}`);
      },
    };
  },
}));

vi.mock("bullmq", async (importOriginal) => ({
  ...(await importOriginal<typeof import("bullmq")>()),
  Worker: class {
    readonly listeners = new Map<string, (...args: unknown[]) => void>();
    constructor(name: string, _processor: unknown, options: { concurrency: number; prefix: string; connection: { disconnect: () => void } }) {
      // No Redis is touched: the options' connection is made lazily, and this closes it at once.
      options.connection.disconnect();
      mocks.workers.push({ name, concurrency: options.concurrency, prefix: options.prefix, connection: options.connection, listeners: this.listeners });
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

import { openCopyQueues, queueConcurrency, startQueueWorkers } from "./queueWorkers";

afterEach(() => {
  mocks.workers.length = 0;
  mocks.queues.length = 0;
  mocks.closed.length = 0;
  mocks.failedCounts.length = 0;
  vi.restoreAllMocks();
});

describe("each queue's slots on a copy of the worker", () => {
  const expected: Record<JobQueue, number> = { critical: 8, default: 8, bulk: 2, maintenance: 8, webhooks: 8, "text-replies": 8, translations: 8, "call-summaries": 8, "survey-answers": 8 };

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

  it("gives the call summaries AI_CALL_SUMMARIES_CONCURRENCY slots and the survey answers AI_SURVEY_ANSWERS_CONCURRENCY, 8 each unless set, which no other queue reads", () => {
    const env = { AI_CALL_SUMMARIES_CONCURRENCY: "12", AI_SURVEY_ANSWERS_CONCURRENCY: "2" };
    expect(queueConcurrency("call-summaries", env)).toBe(12);
    expect(queueConcurrency("survey-answers", env)).toBe(2);
    for (const queue of jobQueues.filter((name) => name !== "call-summaries" && name !== "survey-answers")) expect(queueConcurrency(queue, env)).toBe(expected[queue]);
    // Each of the two settings moves its own queue only: slow readings never take a summary's slot.
    expect(queueConcurrency("call-summaries", { AI_SURVEY_ANSWERS_CONCURRENCY: "2" })).toBe(8);
    expect(queueConcurrency("survey-answers", { AI_CALL_SUMMARIES_CONCURRENCY: "12" })).toBe(8);
  });

  it("refuses an AI_CALL_SUMMARIES_CONCURRENCY or an AI_SURVEY_ANSWERS_CONCURRENCY it can't read, which the worker checks before it takes any job", () => {
    expect(() => queueConcurrency("call-summaries", { AI_CALL_SUMMARIES_CONCURRENCY: "all" })).toThrow("AI_CALL_SUMMARIES_CONCURRENCY must be a whole number from 1 to 50");
    expect(() => queueConcurrency("survey-answers", { AI_SURVEY_ANSWERS_CONCURRENCY: "0" })).toThrow("AI_SURVEY_ANSWERS_CONCURRENCY must be a whole number from 1 to 50");
    expect(queueConcurrency("default", { AI_CALL_SUMMARIES_CONCURRENCY: "all", AI_SURVEY_ANSWERS_CONCURRENCY: "0" })).toBe(8);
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
  it("starts one worker for every queue, each with its slots: the replies to texts, the translations, the call summaries and the survey answers by their settings", () => {
    const processors: JobQueue[] = [];
    startQueueWorkers((queue) => {
      processors.push(queue);
      return async () => ({ status: "completed" });
    }, { prefix: "test-prefix", env: { AI_TEXT_REPLIES_CONCURRENCY: "12", AI_TRANSLATION_CONCURRENCY: "5", AI_CALL_SUMMARIES_CONCURRENCY: "16", AI_SURVEY_ANSWERS_CONCURRENCY: "4" } });
    expect(processors).toEqual([...jobQueues]);
    expect(mocks.workers.map(({ name, concurrency, prefix }) => [name, concurrency, prefix])).toEqual([
      ["critical", 8, "test-prefix"],
      ["default", 8, "test-prefix"],
      ["bulk", 2, "test-prefix"],
      ["maintenance", 8, "test-prefix"],
      ["webhooks", 8, "test-prefix"],
      ["text-replies", 12, "test-prefix"],
      ["translations", 5, "test-prefix"],
      ["call-summaries", 16, "test-prefix"],
      ["survey-answers", 4, "test-prefix"],
    ]);
    // Without an error listener Node would end the process on a lost Redis connection.
    for (const worker of mocks.workers) expect([...worker.listeners.keys()].sort()).toEqual(["error", "failed"]);
  });

  it("hands every queue's worker the one Redis connection it is given, instead of opening one for each", () => {
    const shared = { disconnect: () => undefined };
    startQueueWorkers(() => async () => ({ status: "completed" }), { prefix: "test-prefix", env: {}, connection: shared as never });
    expect(mocks.workers).toHaveLength(jobQueues.length);
    for (const worker of mocks.workers) expect(worker.connection, worker.name).toBe(shared);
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

// A copy's queues (docs/architecture/overview.md#know-the-worker-queues): its
// handle on every queue and every queue's worker talk to Redis through one
// connection, so a queue more costs the copy one connection, the worker's
// blocking wait, and not three.
describe("openCopyQueues", () => {
  it("opens a handle on every queue and starts every queue's worker on one connection of the copy's own", () => {
    const copy = openCopyQueues({ prefix: "test-prefix" });
    expect([...copy.queues.keys()]).toEqual([...jobQueues]);
    expect(mocks.queues.map((queue) => [queue.name, queue.prefix])).toEqual(jobQueues.map((name) => [name, "test-prefix"]));
    const shared = mocks.queues[0]!.connection;
    expect(shared.options.connectionName).toBe("test-prefix:queues");
    for (const queue of mocks.queues) expect(queue.connection, queue.name).toBe(shared);
    // A handle that loses Redis says so in the log instead of ending the process.
    for (const queue of mocks.queues) expect(queue.listeners, queue.name).toEqual(["error"]);

    const workers = copy.startWorkers(() => async () => ({ status: "completed" }), { AI_CALL_SUMMARIES_CONCURRENCY: "3" });
    expect(workers).toHaveLength(jobQueues.length);
    expect(mocks.workers.map(({ name, prefix }) => [name, prefix])).toEqual(jobQueues.map((name) => [name, "test-prefix"]));
    for (const worker of mocks.workers) expect(worker.connection, worker.name).toBe(shared);
    expect(mocks.workers.find((worker) => worker.name === "call-summaries")?.concurrency).toBe(3);
  });

  it("closes every handle first and the shared connection last, without waiting on a Redis it never reached", async () => {
    const copy = openCopyQueues({ prefix: "test-prefix" });
    const shared = mocks.queues[0]!.connection;
    // Lazy: nothing connected in this test, as when Redis is away while the copy stops.
    expect(shared.status).toBe("wait");
    await copy.close();
    // Each handle closed while the connection was still there, and only then was the connection let go.
    expect(mocks.closed).toEqual(jobQueues.map((name) => `${name}:wait`));
    expect(shared.status).toBe("end");
  });
});
