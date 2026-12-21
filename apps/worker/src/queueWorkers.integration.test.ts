import { randomUUID } from "node:crypto";

import { createQueue, enqueueJob, jobQueues, queueForJobType, type JobEnvelope, type JobQueue, type JobType } from "@lobbystack/jobs";
import type { Job, Queue, Worker } from "bullmq";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { startQueueWorkers, type QueueProcessor } from "./queueWorkers";

// The worker's queues against a real Redis, as CI's database job runs it
// (REDIS_TEST_URL): the receptionist's replies to texts hold their slots
// while the model writes, and on a queue of their own they never hold up the
// live dashboard updates and alerts on the default queue. Two copies of the
// worker share that queue: each text is answered once, each copy has its own
// slots, and a copy that stops finishes the replies it holds. The
// translations of chats and texts have a queue of their own the same way
// (conversationTranslations.integration.test.ts runs their job on two copies).
const testUrl = process.env.REDIS_TEST_URL;
const prefix = `lobbystack:queue-test:${randomUUID()}`;
const businessId = "3f0f8c3e-1f3a-4a9a-8f3e-1f3a4a9a8f3e";

/** Waits until the check holds, trying every 20 ms, and fails after the time given. */
async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe.runIf(Boolean(testUrl))("the worker's queues in Redis", () => {
  let queues: Map<JobQueue, Queue<JobEnvelope>>;
  let workers: Worker<JobEnvelope>[] = [];

  beforeAll(() => {
    queues = new Map(jobQueues.map((name) => [name, createQueue(name, { url: testUrl!, prefix })]));
  });

  afterEach(async () => {
    await Promise.all(workers.map(async (worker) => await worker.close()));
    workers = [];
    await Promise.all([...queues.values()].map(async (queue) => await queue.obliterate({ force: true })));
  });

  afterAll(async () => {
    await Promise.all([...queues.values()].map(async (queue) => await queue.close()));
  });

  /** Queues a job where the outbox dispatcher would put it: the queue its type belongs to. */
  const enqueue = async (type: JobType, key: string) => {
    const queue = queues.get(queueForJobType[type])!;
    return await enqueueJob(queue, { type, businessId, payload: { messageId: randomUUID() }, idempotencyKey: `${key}:${randomUUID()}` });
  };

  it("runs a live update at once while every reply slot is held by a model that is still writing", async () => {
    // Each reply "writes" until the test lets it finish, as a slow model would.
    let finishWriting!: () => void;
    const writing = new Promise<void>((resolve) => { finishWriting = resolve; });
    const repliesStarted: string[] = [];
    const othersFinished: JobType[] = [];
    const processorFor = (): QueueProcessor => async (job: Job<JobEnvelope>) => {
      if (job.data.type === "sms.answer") {
        repliesStarted.push(job.data.jobId);
        await writing;
      } else {
        othersFinished.push(job.data.type);
      }
      return { status: "completed" };
    };
    workers = startQueueWorkers(processorFor, { url: testUrl!, prefix, env: { AI_TEXT_REPLIES_CONCURRENCY: "3" } });
    // Ten texts from ten people at once, more than the default queue's 8 slots: on that queue
    // they would hold every slot and the live update below would wait for a reply to finish.
    const texts = 10;
    try {
      for (let index = 0; index < texts; index += 1) await enqueue("sms.answer", "message:answer");
      await until(() => repliesStarted.length === 3, "three replies to start");

      const started = Date.now();
      await enqueue("realtime.publish", "conversation:updated");
      await enqueue("notification.dispatch", "notification:dispatch");
      await until(() => othersFinished.length === 2, "the live update and the alert to run");
      // Both ran while every reply slot was still held, without waiting for a reply to finish.
      expect(othersFinished.sort()).toEqual(["notification.dispatch", "realtime.publish"]);
      expect(Date.now() - started).toBeLessThan(5_000);
      // Three replies write and the rest wait for a slot of their own queue.
      expect(repliesStarted).toHaveLength(3);
      expect(await queues.get("text-replies")!.getJobCounts("active", "waiting")).toEqual({ active: 3, waiting: texts - 3 });
      expect(await queues.get("default")!.getJobCounts("active", "waiting")).toEqual({ active: 0, waiting: 0 });
    } finally {
      finishWriting();
    }
    // Once the model is done, the waiting texts get their replies too.
    await until(async () => (await queues.get("text-replies")!.getJobCounts("completed")).completed === texts, "every reply to finish");
    expect(repliesStarted).toHaveLength(texts);
  });

  it("answers as many texts at once as AI_TEXT_REPLIES_CONCURRENCY allows on each copy, and no more", async () => {
    let writing = 0;
    let most = 0;
    const processorFor = (): QueueProcessor => async (job: Job<JobEnvelope>) => {
      if (job.data.type === "sms.answer") {
        writing += 1;
        most = Math.max(most, writing);
        await new Promise((resolve) => setTimeout(resolve, 150));
        writing -= 1;
      }
      return { status: "completed" };
    };
    workers = startQueueWorkers(processorFor, { url: testUrl!, prefix, env: { AI_TEXT_REPLIES_CONCURRENCY: "4" } });
    for (let index = 0; index < 10; index += 1) await enqueue("sms.answer", "message:answer");
    await until(async () => (await queues.get("text-replies")!.getJobCounts("completed")).completed === 10, "every reply to finish");
    expect(most).toBe(4);
  });

  it("shares the replies between two copies of the worker: each text is answered once, and a copy that stops finishes what it holds", async () => {
    // Two copies side by side, as two worker replicas run: each starts its own BullMQ workers, with its own slots.
    // Each reply "writes" until the test lets it finish, as in the first test.
    let finishWriting!: () => void;
    const writing = new Promise<void>((resolve) => { finishWriting = resolve; });
    const startedBy = new Map<string, string[]>();
    const finishedBy: string[] = [];
    const startCopy = (name: string) => startQueueWorkers((): QueueProcessor => async (job: Job<JobEnvelope>) => {
      if (job.data.type !== "sms.answer") return { status: "completed" };
      startedBy.set(job.data.jobId, [...(startedBy.get(job.data.jobId) ?? []), name]);
      await writing;
      finishedBy.push(name);
      return { status: "completed" };
    }, { url: testUrl!, prefix, env: { AI_TEXT_REPLIES_CONCURRENCY: "3" } });
    const first = startCopy("first");
    const second = startCopy("second");
    workers = [...first, ...second];
    const textsOf = (name: string) => [...startedBy.values()].filter((names) => names.includes(name)).length;
    const replies = queues.get("text-replies")!;

    const texts = 24;
    try {
      for (let index = 0; index < texts; index += 1) await enqueue("sms.answer", "message:answer");
      // Each copy fills its own three slots, six replies together, and the other texts wait for either copy.
      await until(() => startedBy.size === 6, "both copies to fill their slots");
      expect(textsOf("first")).toBe(3);
      expect(textsOf("second")).toBe(3);
      expect(await replies.getJobCounts("active", "waiting")).toEqual({ active: 6, waiting: texts - 6 });

      // One copy stops as a deploy stops it, while the model still writes its three replies:
      // it takes no more texts, and it leaves only once those three are finished.
      let left = false;
      const stopped = Promise.all(first.map(async (worker) => await worker.close())).then(() => { left = true; });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(left).toBe(false);
      expect(finishedBy).toEqual([]);
      finishWriting();
      await stopped;
      expect(finishedBy.filter((name) => name === "first")).toHaveLength(3);

      // The copy that is left answers the rest.
      await until(async () => (await replies.getJobCounts("completed")).completed === texts, "every reply to finish");
      // Each text was answered once, by one copy: the three the stopped copy held, and the others by the copy that stayed.
      expect(startedBy.size).toBe(texts);
      expect([...startedBy.values()].filter((names) => names.length !== 1)).toEqual([]);
      expect(textsOf("first")).toBe(3);
      expect(textsOf("second")).toBe(texts - 3);
      expect(await replies.getJobCounts("waiting", "active", "failed")).toEqual({ waiting: 0, active: 0, failed: 0 });
    } finally {
      finishWriting();
    }
  });

  it("runs a live update, an alert, a reply and a send at once while every translation slot is held by a model that is still answering", async () => {
    // Each translation waits on the model until the test lets it finish, as a slow model would.
    let modelAnswers!: () => void;
    const answering = new Promise<void>((resolve) => { modelAnswers = resolve; });
    const translationsStarted: string[] = [];
    const othersFinished: JobType[] = [];
    const processorFor = (): QueueProcessor => async (job: Job<JobEnvelope>) => {
      if (job.data.type === "conversation.translate") {
        translationsStarted.push(job.data.jobId);
        await answering;
      } else {
        othersFinished.push(job.data.type);
      }
      return { status: "completed" };
    };
    workers = startQueueWorkers(processorFor, { url: testUrl!, prefix, env: { AI_TRANSLATION_CONCURRENCY: "3" } });
    // Five answered texts queue ten translations, more than the default queue's 8 slots: on that
    // queue they held every slot, and the live update below waited for a translation to finish.
    const translations = 10;
    try {
      for (let index = 0; index < translations; index += 1) await enqueue("conversation.translate", "conversation:translate");
      await until(() => translationsStarted.length === 3, "three translations to start");

      const started = Date.now();
      await enqueue("realtime.publish", "conversation:updated");
      await enqueue("notification.dispatch", "notification:dispatch");
      await enqueue("sms.answer", "message:answer");
      await enqueue("sms.send", "message:send");
      await until(() => othersFinished.length === 4, "the live update, the alert, the reply and the send to run");
      // All four ran while every translation slot was still held, without waiting for a translation to finish.
      expect(othersFinished.sort()).toEqual(["notification.dispatch", "realtime.publish", "sms.answer", "sms.send"]);
      expect(Date.now() - started).toBeLessThan(5_000);
      // Three translations wait on the model and the rest wait for a slot of their own queue, nowhere else.
      expect(translationsStarted).toHaveLength(3);
      expect(await queues.get("translations")!.getJobCounts("active", "waiting")).toEqual({ active: 3, waiting: translations - 3 });
      for (const name of ["default", "text-replies", "critical"] as const) expect(await queues.get(name)!.getJobCounts("active", "waiting"), name).toEqual({ active: 0, waiting: 0 });
    } finally {
      modelAnswers();
    }
    // Once the model has answered, the waiting translations run too.
    await until(async () => (await queues.get("translations")!.getJobCounts("completed")).completed === translations, "every translation to finish");
    expect(translationsStarted).toHaveLength(translations);
  });

  it("runs as many translations at once as AI_TRANSLATION_CONCURRENCY allows on each copy, and no more", async () => {
    let answering = 0;
    let most = 0;
    const processorFor = (): QueueProcessor => async (job: Job<JobEnvelope>) => {
      if (job.data.type === "conversation.translate") {
        answering += 1;
        most = Math.max(most, answering);
        await new Promise((resolve) => setTimeout(resolve, 150));
        answering -= 1;
      }
      return { status: "completed" };
    };
    // The replies' setting is theirs alone: the translations keep to their own number.
    workers = startQueueWorkers(processorFor, { url: testUrl!, prefix, env: { AI_TRANSLATION_CONCURRENCY: "2", AI_TEXT_REPLIES_CONCURRENCY: "6" } });
    for (let index = 0; index < 8; index += 1) await enqueue("conversation.translate", "conversation:translate");
    await until(async () => (await queues.get("translations")!.getJobCounts("completed")).completed === 8, "every translation to finish");
    expect(most).toBe(2);
  });
});
