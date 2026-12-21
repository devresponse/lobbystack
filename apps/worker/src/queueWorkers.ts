import { createQueue, createQueueConnection, createWorkerOptions, DEFAULT_QUEUE_CONCURRENCY, jobQueues, type JobEnvelope, type JobQueue, type RedisClientOptions } from "@lobbystack/jobs";
import { callSummariesConcurrency, surveyAnswersConcurrency, textRepliesConcurrency, translationConcurrency } from "@lobbystack/shared";
import { getMeter, redactOtelExceptionText } from "@lobbystack/telemetry/node";
import { Worker, type Processor, type Queue } from "bullmq";
import type Redis from "ioredis";

import { jobFailureLogLine } from "./jobFailureLog";

// The worker's queues (docs/architecture/overview.md#know-the-worker-queues):
// each copy of the worker runs one BullMQ worker for every queue, and each has
// slots of its own, so jobs that wait on a slow outside service hold only
// their own queue's slots. A customer's endpoint has the webhooks queue, and
// since develop/r3.2 the receptionist's replies to texts have text-replies:
// each holds its slot while the model writes, up to 45 s, and on the default
// queue a burst of texts held up the live dashboard updates and alerts
// waiting behind it. The translations of chats and texts have translations
// for the same reason: every answered text queues two, each a model request.
// And every call that ends queues its summary, and a survey call the reading
// of its answers, each a wait on the model too: they have call-summaries and
// survey-answers, one each, so calls ending in the same seconds hold up
// neither the default queue nor each other.
//
// A queue must not cost Redis connections the way it once did, three for
// each on every copy: a copy's handles on its queues and its workers all talk
// to Redis through one connection (openCopyQueues), and BullMQ opens one more
// for each worker's blocking wait for jobs. Nine queues are 10 connections a
// copy, where they would have been 27.

type Environment = Readonly<Record<string, string | undefined>>;

/** What turns a queue's jobs into work: the worker's createJobProcessor, or a stand-in in tests. */
export type QueueProcessor = Processor<JobEnvelope>;

/**
 * How many jobs of a queue one copy of the worker runs at once:
 * AI_TEXT_REPLIES_CONCURRENCY for the replies to texts,
 * AI_TRANSLATION_CONCURRENCY for the translations,
 * AI_CALL_SUMMARIES_CONCURRENCY for the call summaries and
 * AI_SURVEY_ANSWERS_CONCURRENCY for the survey answers, 8 each unless set, and
 * the queue's own number for every other (DEFAULT_QUEUE_CONCURRENCY). Throws
 * on a setting it can't read, which the worker checks as it starts.
 */
export function queueConcurrency(queue: JobQueue, env: Environment = process.env): number {
  if (queue === "text-replies") return textRepliesConcurrency(env);
  if (queue === "translations") return translationConcurrency(env);
  if (queue === "call-summaries") return callSummariesConcurrency(env);
  if (queue === "survey-answers") return surveyAnswersConcurrency(env);
  return DEFAULT_QUEUE_CONCURRENCY[queue];
}

/** Where a copy's queues live in Redis, and the connection they share when the copy made one (createQueueConnection). */
export type QueueRedisOptions = RedisClientOptions & { connection?: Redis };

/** A copy's queues: its handle on each, the start of their workers, and the closing of what it opened. */
export type CopyQueues = {
  /** The copy's handle on every queue: what the dispatcher adds jobs through and the health check counts. */
  queues: Map<JobQueue, Queue<JobEnvelope>>;
  /** Starts one worker for each queue (startQueueWorkers), on the connection the handles use. */
  startWorkers: (processorFor: (queue: JobQueue) => QueueProcessor, env?: Environment) => Worker<JobEnvelope>[];
  /** Closes the handles, then the connection. For after the workers have closed, since they finish their jobs through it. */
  close: () => Promise<void>;
};

/**
 * Opens a copy's handle on every queue, all on one Redis connection of the
 * copy's own, which its workers share once started. A handle that loses
 * Redis says so in the log, which Node would otherwise treat as fatal.
 */
export function openCopyQueues(options: RedisClientOptions = {}): CopyQueues {
  const connection = createQueueConnection(options);
  const queues = new Map<JobQueue, Queue<JobEnvelope>>();
  for (const queueName of jobQueues) {
    const queue = createQueue(queueName, { ...options, connection });
    queue.on("error", (error) => console.error(JSON.stringify({ event: "queue.error", queue: queueName, message: redactOtelExceptionText(error.message) })));
    queues.set(queueName, queue);
  }
  return {
    queues,
    startWorkers: (processorFor, env) => startQueueWorkers(processorFor, { ...options, connection, ...(env ? { env } : {}) }),
    close: async () => {
      await Promise.allSettled([...queues.values()].map(async (queue) => await queue.close()));
      // BullMQ leaves a connection it was handed open, so the copy closes it. One that never reached
      // Redis, or lost it, is dropped at once: a goodbye would wait for Redis to come back.
      if (connection.status === "ready") await connection.quit().catch(() => connection.disconnect());
      else connection.disconnect();
    },
  };
}

/**
 * Starts one BullMQ worker for each queue, with the queue's slots, and logs
 * and counts each failed try. BullMQ reports a lost Redis connection as an
 * "error" event, which Node would treat as fatal without a listener. Handed
 * the copy's shared connection, every worker sends its commands through it
 * and keeps only its blocking wait for jobs to itself.
 */
export function startQueueWorkers(processorFor: (queue: JobQueue) => QueueProcessor, options: QueueRedisOptions & { env?: Environment } = {}): Worker<JobEnvelope>[] {
  const { env = process.env, ...redis } = options;
  const failedJobs = getMeter("lobbystack-worker").createCounter("lobbystack.worker.jobs.failed");
  return jobQueues.map((queueName) => {
    const worker = new Worker<JobEnvelope>(queueName, processorFor(queueName), createWorkerOptions(queueName, { ...redis, concurrency: queueConcurrency(queueName, env) }));
    worker.on("error", (error) => console.error(JSON.stringify({ event: "worker.error", queue: queueName, message: redactOtelExceptionText(error.message) })));
    worker.on("failed", (job, error) => {
      failedJobs.add(1, {
        "messaging.destination.name": queueName,
        ...(job?.data.type ? { "lobbystack.job_type": job.data.type } : {}),
      });
      console.error(jobFailureLogLine(queueName, job, error));
    });
    return worker;
  });
}
