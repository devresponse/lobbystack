import { randomUUID } from "node:crypto";

import type { ConversationTranslator } from "@lobbystack/agent-core";
import { loadConversationTranslationInput, saveMessageTranslations } from "@lobbystack/domain";
import { createQueue, createRedisConnection, enqueueJob, queueForJobType, type JobEnvelope } from "@lobbystack/jobs";
import type { Queue, Worker } from "bullmq";
import type Redis from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The database's part, kept in memory: what a conversation still has waiting,
// and each translation saved. Everything else is the worker's own: its job
// (handlers.ts, conversationTranslations.ts), its processor, its queues and
// its locks, in a real Redis.
vi.mock("@lobbystack/domain", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lobbystack/domain")>()),
  loadConversationTranslationInput: vi.fn(),
  saveMessageTranslations: vi.fn(),
  recordAiGenerationEvent: vi.fn(async () => null),
}));

import { createJobProcessor } from "./jobProcessor";
import { startQueueWorkers } from "./queueWorkers";
import { createTranslationLocks } from "./translationLocks";

// The conversation.translate job on two copies of the worker, as CI's database
// job runs it (REDIS_TEST_URL). Every job translates all its conversation has
// waiting, so two jobs of one conversation side by side sent the same message
// to the model twice. With the locks, a message goes to the model once,
// whichever copy takes which job, and one that arrives meanwhile isn't missed.
const testUrl = process.env.REDIS_TEST_URL;
const prefix = `lobbystack:translation-queue-test:${randomUUID()}`;
const businessId = "3f0f8c3e-1f3a-4a9a-8f3e-1f3a4a9a8f3e";

/** Waits until the check holds, trying every 20 ms, and fails after the time given. */
async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe.runIf(Boolean(testUrl))("conversation.translate on two copies of the worker", () => {
  let queue: Queue<JobEnvelope>;
  let workers: Worker<JobEnvelope>[] = [];
  let connections: Redis[] = [];
  /** Each conversation's messages, in order, with the translation each has once saved. */
  const conversations = new Map<string, Map<string, { text: string; translation?: string }>>();
  /** How many times each message went to the model, and by which copy. */
  const sent = new Map<string, string[]>();
  const requests: Array<{ copy: string; conversationId: string; messages: string[] }> = [];
  const savedTimes = new Map<string, number>();
  let inFlight = new Map<string, number>();
  let mostAtOnceInOneConversation = 0;
  /** What the model waits for before it answers; a test replaces it to hold a request open. */
  let modelAnswers: (request: { conversationId: string; messages: string[] }) => Promise<void>;

  beforeAll(() => {
    queue = createQueue("translations", { url: testUrl!, prefix });
  });

  beforeEach(() => {
    conversations.clear();
    sent.clear();
    requests.length = 0;
    savedTimes.clear();
    inFlight = new Map();
    mostAtOnceInOneConversation = 0;
    modelAnswers = async () => await new Promise((resolve) => setTimeout(resolve, 60));
    vi.mocked(loadConversationTranslationInput).mockImplementation(async (_context, input) => {
      const waiting = [...(conversations.get(input.conversationId) ?? [])].filter(([, message]) => message.translation === undefined);
      if (!waiting.length) return undefined;
      return { conversationId: input.conversationId, targetLocale: "en", turns: waiting.map(([id, message]) => ({ id, speaker: "customer" as const, text: message.text })), context: [] };
    });
    vi.mocked(saveMessageTranslations).mockImplementation(async (_context, input) => {
      for (const turn of input.turns) {
        const message = conversations.get(input.conversationId)?.get(turn.id);
        if (!message) continue;
        message.translation = turn.translation ?? "";
        savedTimes.set(turn.id, (savedTimes.get(turn.id) ?? 0) + 1);
      }
      return input.turns.length;
    });
  });

  afterEach(async () => {
    await Promise.all(workers.map(async (worker) => await worker.close()));
    workers = [];
    for (const connection of connections) connection.disconnect();
    connections = [];
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await queue.close();
  });

  /** The model's stand-in for one copy: it notes each message it is sent, and how many requests a conversation has in flight. */
  const translatorOf = (copy: string): ConversationTranslator => ({
    modelId: { provider: "test", model: "stand-in" },
    translate: async (input) => {
      const messages = input.turns.map((turn) => turn.id);
      const conversationId = [...conversations].find(([, all]) => all.has(messages[0] ?? ""))?.[0] ?? "unknown";
      for (const id of messages) sent.set(id, [...(sent.get(id) ?? []), copy]);
      requests.push({ copy, conversationId, messages });
      inFlight.set(conversationId, (inFlight.get(conversationId) ?? 0) + 1);
      mostAtOnceInOneConversation = Math.max(mostAtOnceInOneConversation, inFlight.get(conversationId) ?? 0);
      await modelAnswers({ conversationId, messages });
      inFlight.set(conversationId, (inFlight.get(conversationId) ?? 1) - 1);
      return { turns: input.turns.map((turn) => ({ id: turn.id, language: "es", translation: `${turn.text} (in English)` })), usage: [] };
    },
  });

  /** One copy of the worker: its own BullMQ workers, Redis connection, locks and model stand-in. With locks false, as the job ran before them. */
  const startCopy = (name: string, options: { locks?: boolean; slots?: string } = {}) => {
    const connection = createRedisConnection({ url: testUrl!, prefix });
    connections.push(connection);
    const dependencies = { domain: { db: undefined as never }, conversationTranslator: translatorOf(name), ...(options.locks === false ? {} : { translationLocks: createTranslationLocks(connection, { prefix }) }) };
    const state = { activeJobs: 0 };
    const started = startQueueWorkers((queueName) => createJobProcessor(queueName, dependencies, state), { url: testUrl!, prefix, env: { AI_TRANSLATION_CONCURRENCY: options.slots ?? "4" } });
    workers.push(...started);
  };

  /** A new message of a conversation, saved with its translation job as the webhook saves a text. */
  const receive = async (conversationId: string, text: string): Promise<string> => {
    const messageId = randomUUID();
    const messages = conversations.get(conversationId) ?? new Map<string, { text: string; translation?: string }>();
    conversations.set(conversationId, messages);
    messages.set(messageId, { text });
    expect(queueForJobType["conversation.translate"]).toBe("translations");
    await enqueueJob(queue, { type: "conversation.translate", businessId, payload: { conversationId }, idempotencyKey: `conversation:${conversationId}:translate:message:${messageId}` });
    return messageId;
  };

  const allTranslated = () => [...conversations.values()].every((messages) => [...messages.values()].every((message) => message.translation !== undefined));
  const settled = async (jobs: number) => {
    const counts = await queue.getJobCounts("completed", "waiting", "active", "delayed", "failed");
    return counts.completed === jobs && (counts.waiting ?? 0) + (counts.active ?? 0) + (counts.delayed ?? 0) + (counts.failed ?? 0) === 0;
  };

  it("sends each message to the model once when customers send several texts back to back", async () => {
    startCopy("first");
    startCopy("second");
    // Six conversations, four texts each at the same moment: 24 jobs for 8 slots on two copies.
    const ids = Array.from({ length: 6 }, () => randomUUID());
    const messages: string[] = [];
    await Promise.all(ids.map(async (conversationId) => {
      for (let index = 1; index <= 4; index += 1) messages.push(await receive(conversationId, `Mensaje ${index}`));
    }));

    await until(async () => allTranslated() && await settled(24), "every message to be translated and every job to end");

    // Each message went to the model once and was saved once.
    expect(messages.filter((id) => sent.get(id)?.length !== 1)).toEqual([]);
    expect(messages.filter((id) => savedTimes.get(id) !== 1)).toEqual([]);
    // A conversation never had two requests in flight, on one copy or across the two.
    expect(mostAtOnceInOneConversation).toBe(1);
    // Both copies took their share of the requests.
    expect(new Set(requests.map((request) => request.copy))).toEqual(new Set(["first", "second"]));
    expect(await queue.getJobCounts("failed")).toEqual({ failed: 0 });
  });

  it("translates a message that arrives while its conversation is being translated, in a request of its own", async () => {
    startCopy("first");
    startCopy("second");
    const conversationId = randomUUID();
    // The model holds the first request open until the test lets it answer.
    let answerFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => { answerFirst = resolve; });
    let held = false;
    modelAnswers = async () => {
      if (held) return;
      held = true;
      await firstHeld;
    };
    let one: string;
    let two: string;
    try {
      one = await receive(conversationId, "¿Abren el sábado?");
      await until(() => requests.length === 1, "the first text to reach the model");
      // A second text arrives while the model still works on the first: its job waits, on either copy.
      two = await receive(conversationId, "¿Y el domingo?");
      await until(async () => (await queue.getJobCounts("delayed")).delayed === 1, "the second text's job to wait for the first");
      expect(requests).toHaveLength(1);
    } finally {
      answerFirst();
    }

    await until(async () => allTranslated() && await settled(2), "both texts to be translated");
    expect(requests.map((request) => request.messages)).toEqual([[one], [two]]);
    expect(mostAtOnceInOneConversation).toBe(1);
    expect([savedTimes.get(one), savedTimes.get(two)]).toEqual([1, 1]);
  });

  it("shows what the locks prevent: without them, two jobs of a conversation send the same text to the model", async () => {
    startCopy("first", { locks: false });
    startCopy("second", { locks: false });
    const conversationId = randomUUID();
    // Both requests stay open until two are in flight, as with a model that takes a second or two.
    let release!: () => void;
    const both = new Promise<void>((resolve) => { release = resolve; });
    modelAnswers = async () => {
      if (requests.length >= 2) release();
      await both;
    };
    let one: string;
    try {
      one = await receive(conversationId, "¿Abren el sábado?");
      await until(() => requests.length === 1, "the first text to reach the model");
      await receive(conversationId, "¿Y el domingo?");
      await until(() => requests.length === 2, "the second job to reach the model beside the first");
    } finally {
      release();
    }
    await until(async () => allTranslated() && await settled(2), "both jobs to end");
    // The first text went to the model twice, and two requests of the conversation were in flight together.
    expect(sent.get(one)).toHaveLength(2);
    expect(mostAtOnceInOneConversation).toBe(2);
  });
});
