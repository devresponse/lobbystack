import { createHash } from "node:crypto";

import { jobEnvelopeSchema, jobTypes, type JobEnvelope, type JobQueue, type JobType } from "@lobbystack/contracts";
import { Queue, type JobsOptions, type QueueOptions, type WorkerOptions } from "bullmq";
import Redis from "ioredis";

import { logRedisErrors } from "./redisErrors";

export { jobEnvelopeSchema, jobQueues, jobTypes, queueForJobType } from "@lobbystack/contracts";
export type { JobEnvelope, JobQueue, JobType } from "@lobbystack/contracts";

export type JobPayload = Record<string, unknown>;

export type EnqueueJobInput = {
  type: JobType;
  businessId?: string | undefined;
  payload: JobPayload;
  trace?: { traceparent?: string | undefined; tracestate?: string | undefined };
  idempotencyKey: string;
  delayMs?: number;
};

export type RedisClientOptions = {
  url?: string;
  prefix?: string;
};

const DEFAULT_REDIS_URL = "redis://127.0.0.1:6379";
function openRedisConnection(options: RedisClientOptions, purpose: string): Redis {
  const connectionName = `${options.prefix ?? process.env.REDIS_PREFIX ?? "lobbystack"}:${purpose}`;
  return logRedisErrors(new Redis(options.url ?? process.env.REDIS_URL ?? DEFAULT_REDIS_URL, {
    // ioredis 6 defaults to RESP3. BullMQ 6 still runs its own tests on
    // ioredis 5 over RESP2, so keep the protocol production already uses.
    protocol: 2,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
    connectionName,
  }), connectionName);
}

export function createRedisConnection(options: RedisClientOptions = {}): Redis {
  return openRedisConnection(options, "client");
}

/**
 * The one Redis connection that every queue and every queue's worker of a
 * copy share (docs/architecture/overview.md#know-the-worker-queues), named
 * `<prefix>:queues` so a list of Redis clients tells it from the others. Hand
 * it to createQueue and createWorkerOptions as `connection`: BullMQ sends all
 * their commands through it and opens one more only for each worker's
 * blocking wait for jobs, so a queue costs a copy one connection and not
 * three. BullMQ never closes a connection it was handed: whoever made it
 * quits it, once its queues and workers are closed.
 */
export function createQueueConnection(options: RedisClientOptions = {}): Redis {
  return openRedisConnection(options, "queues");
}

/**
 * A handle on a queue. It talks to Redis through `connection` when it is
 * handed one (createQueueConnection), and opens a connection of its own
 * otherwise, as a script with a single queue does.
 */
export function createQueue(
  queue: JobQueue,
  options: RedisClientOptions & Partial<QueueOptions> = {},
): Queue<JobEnvelope> {
  const { url, prefix, connection, ...queueOptions } = options;
  return new Queue<JobEnvelope>(queue, {
    ...queueOptions,
    prefix: prefix ?? process.env.REDIS_PREFIX ?? "lobbystack",
    connection: connection ?? createRedisConnection({ ...(url !== undefined ? { url } : {}), ...(prefix !== undefined ? { prefix } : {}) }),
    defaultJobOptions: {
      removeOnComplete: { age: 86_400, count: 1000 },
      removeOnFail: { age: 604_800, count: 5000 },
      attempts: 5,
      backoff: { type: "exponential", delay: 1000 },
      ...(queueOptions.defaultJobOptions ?? {}),
    },
  });
}

const longRetryJobTypes: ReadonlySet<JobType> = new Set<JobType>(["billing.syncUsage", "billing.reconcile", "notification.dispatch", "billing.endPromoPlan", "billing.expirePacks", "conversation.finalizeSession", "conversation.translate", "survey.fill", "survey.sortCohorts", "package.send", "sms.answer", "billing.revokeSubscription", "billing.endPlanForPack", "billing.closePackCheckout", "billing.ensureOverage", "billing.changeSubscription", "phoneNumber.releaseDeleted", "privacy.deleteStoredObjects", "sms.deleteMedia", "calendar.syncAppointment"]);

export async function enqueueJob(
  queue: Queue<JobEnvelope>,
  input: EnqueueJobInput,
): Promise<string> {
  const digest = createHash("sha256").update(`${input.type}:${input.idempotencyKey}`).digest("hex");
  const jobId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-${(parseInt(digest.slice(16, 18), 16) & 0x3f | 0x80).toString(16).padStart(2, "0")}${digest.slice(18, 20)}-${digest.slice(20, 32)}`;
  const envelope = jobEnvelopeSchema.parse({
    jobId,
    type: input.type,
    queue: queue.name,
    businessId: input.businessId ?? null,
    payload: input.payload,
    trace: input.trace ?? {},
    idempotencyKey: input.idempotencyKey,
    scheduled: (input.delayMs ?? 0) > 0,
  });
  // Attempts and backoff come from the queue's defaultJobOptions, which give up
  // after about 15 seconds. Usage billing, applying a Polar event, customer
  // notifications, a promo plan's ending or discount removal, a pack run that
  // a call's draw, a refund or a dispute queued, so the owners hear that day,
  // and a call's summary, the translation of a call or chat, the reading of a
  // survey call's answers, the sorting of a survey's responses into its
  // cohorts, an info package email someone asked for and the receptionist's
  // reply to a text ride out a provider or database outage, or Polar's
  // "a change is still pending", for about 3 hours instead; the billing sweep
  // queues billing work again after that, and the next daily run a pack's. So
  // do the jobs a deleted business leaves: ending its plan, and releasing its
  // numbers and files, which nothing queues again; and ending a subscription a
  // prepaid pack replaced, which the daily pack job queues again while the
  // account still shows it live. So do deleting Twilio's copy of a text's
  // pictures and passing an appointment's change on to its calendar or
  // scheduler, since nothing queues a failed one again.
  const options: JobsOptions = {
    jobId,
    ...(input.delayMs !== undefined ? { delay: input.delayMs } : {}),
    ...(longRetryJobTypes.has(input.type) ? { attempts: 12, backoff: { type: "exponential", delay: 5_000 } } : {}),
  };
  await queue.add(input.type, envelope, options);
  return jobId;
}

/**
 * How many jobs of each queue one copy of the worker runs at once, unless the
 * worker passes its own number: two documents or crawls at a time on `bulk`,
 * which read big files, and eight on every other queue. The replies to texts,
 * the translations, the call summaries and the survey answers start at eight
 * too, and the worker takes AI_TEXT_REPLIES_CONCURRENCY,
 * AI_TRANSLATION_CONCURRENCY, AI_CALL_SUMMARIES_CONCURRENCY and
 * AI_SURVEY_ANSWERS_CONCURRENCY for them where they are set
 * (apps/worker/src/queueWorkers.ts).
 */
export const DEFAULT_QUEUE_CONCURRENCY = {
  critical: 8,
  default: 8,
  bulk: 2,
  maintenance: 8,
  webhooks: 8,
  "text-replies": 8,
  translations: 8,
  "call-summaries": 8,
  "survey-answers": 8,
} as const satisfies Record<JobQueue, number>;

/**
 * A queue's worker options. The worker talks to Redis through `connection`
 * when it is handed one (createQueueConnection), so every queue's worker of a
 * copy shares it and BullMQ opens only the worker's blocking wait beside it.
 */
export function createWorkerOptions(
  queue: JobQueue,
  options: RedisClientOptions & Partial<WorkerOptions> = {},
): WorkerOptions {
  const { url, prefix, connection, ...workerOptions } = options;
  return {
    ...workerOptions,
    prefix: prefix ?? process.env.REDIS_PREFIX ?? "lobbystack",
    connection: connection ?? createRedisConnection({ ...(url !== undefined ? { url } : {}), ...(prefix !== undefined ? { prefix } : {}) }),
    concurrency: workerOptions.concurrency ?? DEFAULT_QUEUE_CONCURRENCY[queue],
  };
}

export function isKnownJobType(value: string): value is JobType {
  return (jobTypes as readonly string[]).includes(value);
}

export * from "./voicePresence";
export * from "./fleet";
export * from "./fixedWindow";
export * from "./callWebAddresses";
export { logRedisErrors } from "./redisErrors";
