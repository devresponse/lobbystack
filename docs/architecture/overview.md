# Understand the platform architecture

LobbyStack is a TypeScript monorepo with three application runtimes:

- `apps/admin/` serves the Next.js dashboard, authentication, and HTTP API. It also starts GPT-Live calls.
- `apps/worker/` processes queued work, dispatches the transactional outbox, and runs each GPT-Live call.
- `apps/landing/` serves the public marketing site.

PostgreSQL is the durable source of truth. `packages/db` owns schema, migrations, role-specific clients, and row-level security. `packages/domain` owns business operations shared by admin and worker runtimes. `packages/agent-core` holds the receptionist agent that website chat and calls share. Redis provides queues, rate limiting, and realtime coordination. S3-compatible storage holds recordings and uploaded documents.

## Follow the voice data flow

OpenAI hosts call audio, so LobbyStack's runtimes only handle call setup and the agent's work:

1. The admin and worker compile structured facts and indexed knowledge into a business context snapshot. Since fork PR #317, on `develop/locations`, each refresh also stores each active receptionist's view of it, and its default's, in `receptionist_context_snapshots`, so a business with many receptionists doesn't load every receptionist for one call ([its own snapshot](../features/receptionists.md#each-receptionist-reads-its-own-snapshot)).
2. The admin loads the answering receptionist's view once when a call starts, records the call, and gives GPT-Live the business's instructions.
3. The worker connects to the session and answers GPT-Live's delegated requests with the agent core.
4. Booking, message capture, and call state go through `packages/domain` against PostgreSQL.
5. Durable side effects enter the PostgreSQL outbox, and the worker dispatches them.

See [the voice runtime](../voice/runtime.md) for the phone and browser call flows.

## Know the worker queues

Background work starts as a row in the PostgreSQL outbox, written in the same transaction as the change it follows (`enqueueOutbox` in `packages/db`). The worker's dispatcher moves each row to a BullMQ queue on Redis, the one `queueForJobType` names for its job type (`packages/contracts`), and every copy of the worker runs one BullMQ worker for each queue (`apps/worker/src/queueWorkers.ts`). Each queue has slots of its own on each copy: the jobs of that queue the copy runs at once. A job that waits on a slow outside service holds its slot while it waits, so a burst of such jobs fills only its own queue's slots.

| Queue | Its jobs | Slots on each copy |
| --- | --- | --- |
| `critical` | Texts and codes people wait for, checkouts and plan changes, buying a number, price and usage lookups: 16 job types | 8 |
| `default` | Live dashboard updates (`realtime.publish`), alerts (`notification.dispatch`), emails, call summaries and translations, snapshot refreshes, survey answers, info packages, calendar syncs: 20 job types | 8 |
| `bulk` | Reading documents and websites into knowledge, and the business's summary and hours: 7 job types | 2 |
| `maintenance` | Scheduled upkeep: retention and privacy deletions, billing checks, the daily summary, releasing numbers: 19 job types | 8 |
| `webhooks` | Deliveries to a business's own webhook addresses (`webhook.deliver`), up to 10 s a try | 8 |
| `text-replies` | The receptionist's replies to texts (`sms.answer`), each up to 45 s while the model writes, since fork PR #370 on `develop/r3.2` | `AI_TEXT_REPLIES_CONCURRENCY`, 8 unless set, up to 50 ([variables](../deployment/guide/appendix-a-variables.md)) |

- **Why the replies have their own.** Until fork PR #370 they shared `default`, so eight texts answered at the same moment filled a copy's eight slots, and the live updates and alerts queued after them waited for a reply to finish ([the review before production](../reviews/develop-r3-production-2026-12-20.md#know-the-background-work)). Measured on a computer with a local Redis on 2026-12-21, with a stand-in for the model that takes 5 s a reply: behind 16 texts, a live update waited 10 s on the shared queue, and 1 ms with the replies on their own. The replies took the same 10 s either way. A test on Redis keeps it so: ten replies held in the model fill their slots while a live update and an alert queued after them finish at once (`queueWorkers.integration.test.ts`, which CI's `database` job runs). The same day, two copies of the production worker build took 4 texts a second each way: with the replies on `default`, live updates waited up to 10.1 s and a reply took 16.0 s; with their own queue, 1 ms and 10.8 s ([the validation with two copies](../reviews/text-replies-two-workers-2026-12-21.md#know-what-the-queue-of-its-own-buys)).
- **Where a job runs.** The dispatcher picks the queue when it moves the row, and the worker runs a job by its type, whatever queue it came from. So during a deploy, a reply that an older copy put on `default` still runs. A release without the queue doesn't read it, though: rolling back to one leaves the replies waiting there unread, so switch `AI_TEXT_REPLIES_ENABLED` off a minute before ([guide 7.5](../deployment/guide/part-7-operations.md#75-roll-back-a-bad-release)).
- **What a slot costs.** A reply's slot mostly waits on the AI provider, so it costs the copy's processor little. It holds the reply's memory, about 35 MB at worst with pictures, and its queries take a connection from the worker's pool (`LOBBYSTACK_WORKER_POOL_MAX`) only while they run. Each queue's BullMQ worker keeps two Redis connections on each copy, and the copy's handle on the queue, which the dispatcher adds jobs through, one more: the queue added three a copy, measured the same day.
- **With two copies.** Each copy has its own slots, and a text is answered once, by whichever copy takes its job: the job has one id in Redis and the text one run in the database. Measured with 2.5 s a reply, one copy answered 188 texts a minute and two answered 378, each taking half. A copy that stops for a deploy finishes the replies it is writing. One that dies leaves them to the other copy, which records each as interrupted 30 to 60 s later, without running the model again, and the team gets the alert and the conversation ([the validation with two copies](../reviews/text-replies-two-workers-2026-12-21.md)). A test on Redis keeps two copies sharing the queue (`queueWorkers.integration.test.ts`).
- **What still shares `default`.** Each answered text queues two translations there, the customer's text and the reply, each a request to the model, unless the business switched translation off. At 1.2 s a translation, as in the validation, they fill `default`'s slots past about 3 texts a second for each copy, and live updates and alerts wait behind them ([what limits it next](../reviews/text-replies-two-workers-2026-12-21.md#know-what-limits-it-next)).
- **How many replies a copy keeps up with:** its slots times 60, divided by the seconds a reply takes. With 8 slots, that is about 190 texts a minute at 2.5 s a reply, 96 at 5 s and 10 at 45 s. A text still waiting 10 minutes after it came in goes to the team, with a `text_reply.quiet` line whose reason is `stale`. When the queue's wait climbs, raise the slots or add a copy of the worker ([guide 7.24](../deployment/guide/part-7-operations.md#724-scale-up)).
- **Watching them.** The fleet status address and the control panel count each queue's jobs, waiting, running, delayed and failed, and the control panel warns at 100 waiting in one queue. With the OTLP variables set, `lobbystack.queue.jobs` charts them by queue, and `lobbystack.worker.job_wait_ms` how long each job waited for a slot once it was due, by `queue` and `type` ([observability](../features/observability.md#chart-the-copies-load)).
