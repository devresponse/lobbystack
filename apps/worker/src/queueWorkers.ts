import { createWorkerOptions, DEFAULT_QUEUE_CONCURRENCY, jobQueues, type JobEnvelope, type JobQueue, type RedisClientOptions } from "@lobbystack/jobs";
import { textRepliesConcurrency, translationConcurrency } from "@lobbystack/shared";
import { getMeter, redactOtelExceptionText } from "@lobbystack/telemetry/node";
import { Worker, type Processor } from "bullmq";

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

type Environment = Readonly<Record<string, string | undefined>>;

/** What turns a queue's jobs into work: the worker's createJobProcessor, or a stand-in in tests. */
export type QueueProcessor = Processor<JobEnvelope>;

/**
 * How many jobs of a queue one copy of the worker runs at once:
 * AI_TEXT_REPLIES_CONCURRENCY for the replies to texts and
 * AI_TRANSLATION_CONCURRENCY for the translations, 8 each unless set, and the
 * queue's own number for every other (DEFAULT_QUEUE_CONCURRENCY). Throws on a
 * setting it can't read, which the worker checks as it starts.
 */
export function queueConcurrency(queue: JobQueue, env: Environment = process.env): number {
  if (queue === "text-replies") return textRepliesConcurrency(env);
  if (queue === "translations") return translationConcurrency(env);
  return DEFAULT_QUEUE_CONCURRENCY[queue];
}

/**
 * Starts one BullMQ worker for each queue, with the queue's slots, and logs
 * and counts each failed try. BullMQ reports a lost Redis connection as an
 * "error" event, which Node would treat as fatal without a listener.
 */
export function startQueueWorkers(processorFor: (queue: JobQueue) => QueueProcessor, options: RedisClientOptions & { env?: Environment } = {}): Worker<JobEnvelope>[] {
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
