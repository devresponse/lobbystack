# Validate the text replies' queue with two copies of the worker

On 2026-12-21 the maintainer asked for a validation of the design and the code that give the receptionist's replies to texts a worker queue of their own (fork PR #370, on `develop/r3.2`): what load the system takes, whether two copies of the worker running side by side each answer texts on their own, and what the second copy does to scalability, before the change goes to production. This page keeps how it was measured, the numbers and the verdict. How the queues work is in [the worker queues](../architecture/overview.md#know-the-worker-queues).

## Know the answer

Good to deploy. In 18 runs and 4,114 texts, against one or two processes of the production worker build, every text got exactly one outcome: no text was answered twice, none was lost, and the model never wrote two replies of one conversation at once. No defect was found, so nothing in the worker changed. A test came with the validation, and CI's `database` job runs it against Redis: two copies share the queue, each text is answered once, each copy has its own slots, and a copy that stops finishes what it holds (`apps/worker/src/queueWorkers.integration.test.ts`).

- **Two copies answer twice what one does.** With the model taking 2.5 s a reply, one copy answered 188 texts a minute and two answered 378. Each copy took half the texts.
- **The queue of its own does what it was built for.** At 4 texts a second, two copies of the release before it, where replies shared the `default` queue, answered in 16.0 s and held live updates up for as long as 10.1 s. With the queue, the same two copies answered in 10.8 s, of which 8 s are the wait that lets a customer finish typing, and live updates waited 1 ms.
- **A copy that stops, or dies, loses nothing.** Stopped as a deploy stops it, a copy finished the 8 replies it was writing and left in 1.8 s. Killed outright, its 8 replies were recorded as interrupted 46 s later by the other copy, the team was alerted and got those conversations, and the other copy answered the rest.
- **What limits it next is not the replies.** Each answered text also queues two translations on `default`, the customer's text and the reply, and each is a request to the model. With a translation that takes 1.2 s, as the stand-in's did, those fill `default`'s slots past about 6 texts a second on two copies, and live updates and alerts wait behind them ([what limits it next](#know-what-limits-it-next)).

For scale: a deployment answers at most 2,000 texts a day unless `AI_TEXT_REPLIES_PER_DAY` says otherwise, and one business 300. One copy answers that many in 11 minutes.

## Know how it was measured

- **The worker:** the bundle the worker's image runs (`apps/worker/dist/runtime/index.js`, built as `Dockerfile.worker` builds it), one process for each copy, in production mode with production's pools: 10 database connections a copy for jobs and 2 for the dispatcher. Its health server listened on IPv4, because the computer had no IPv6; nothing else differed.
- **The services:** one PostgreSQL 16 with `max_connections=200`, migrated from empty to `0193`, and one Redis, on the same computer as the workers: 4 processor cores and 15 GB of memory.
- **The texts:** written by the webhook's own step (`receiveInboundSms`) on a pool of 12 connections, as an admin copy has, each from its own phone number unless the run says otherwise, to 20 to 60 businesses that answer every text.
- **The model:** a stand-in that speaks the chat completions protocol over HTTP, at `AI_CHAT_BASE_URL`. A reply took 2.5 s give or take 0.5 s, as the first reply in production did that day (2.4 s), and half the replies looked something up first, with a tool, in two requests. A translation took 1.2 s give or take 0.3 s. The stand-in counted the requests under way, in all and for each conversation.
- **The team's alerts:** emails to a sink that accepts everything.
- **Not there:** Twilio, so each reply's `sms.send` job ended at once without sending, and the AI provider's rate limits.

For each run, the database gave each text's outcome and times, Redis each job's wait, and the copies' logs which copy answered. Every 250 ms a sampler read the queues' counts, how long the next job of each queue had waited, the database's connections and each copy's processor time and memory.

## Know what one copy and two copies keep up with

Each copy wrote 8 replies at once, the default.

| Run | Copies | Replies a minute | Text to reply: middle, 95th percentile, slowest | Longest wait on `default` |
| --- | --- | --- | --- | --- |
| 240 texts at once | 1 | 188 | 46.5 s, 81.1 s, 84.7 s | 33.5 s |
| 240 texts at once | 2 | 378 | 27.8 s, 44.4 s, 45.9 s | 15.6 s |
| 4 texts a second for a minute | 1 | 186, its most | 18.7 s, 26.9 s, 28.3 s | 4.4 s |
| 4 texts a second for a minute | 2 | 239, all that came | 10.8 s, 11.2 s, 11.4 s | 1 ms |

- **The rule holds:** a copy answers its slots times 60, divided by the seconds a reply takes. That is 189 a minute for 8 slots at 2.54 s, and the runs gave 188 and 186.
- **Before the model runs,** a reply's reads and its hold on the allowance took 18 to 29 ms in the middle and 36 to 62 ms at the 95th percentile.
- **The dispatcher** moved a reply's job to its queue 0.2 to 0.4 s after it was due, and 0.6 s at the slowest. With two copies, two dispatchers share the rows, and none was queued twice.
- **The webhook's step** took 20 ms for a text at 4 a second, and 0.1 to 0.2 s in the bursts.
- **The processor:** 81 to 109 ms of one core for each answered text, with everything it queues: the reply, two translations, the alert, the live updates and the send. At 3 replies a second a copy used a quarter of a core.

## Know what the queue of its own buys

The same two loads on two copies of `releases/r3.1` at `f6409392`, where `sms.answer` ran on `default` beside the translations, the alerts and the live updates:

| Run on two copies | Replies on `default` (before) | Replies on `text-replies` |
| --- | --- | --- |
| 4 texts a second: text to reply, middle and slowest | 16.0 s and 21.3 s | 10.8 s and 11.4 s |
| 4 texts a second: longest wait on `default` | 10.1 s, and over 1 s for 63 s | 1 ms |
| 240 texts at once: text to reply, middle and slowest | 37.7 s and 56.2 s | 27.8 s and 45.9 s |
| 240 texts at once: longest wait on `default` | 45.2 s | 15.6 s |

At 4 texts a second the replies need 10 slots and their translations 10 more. Sharing 16, they queue; with 16 each, both keep up.

## Know what the setting does

`AI_TEXT_REPLIES_CONCURRENCY` on both copies, texts all at once, 2.5 s a reply:

| Slots on each copy | Texts | Replies a minute | Failed jobs | Most of the two copies' 20 job connections busy at once |
| --- | --- | --- | --- | --- |
| 8 | 240 | 378 | 0 | 8 |
| 16 | 320 | 754 | 0 | 7 |
| 50 | 600 | 2,190 | 0 | 19 |

- **The pool of 10 a copy was enough at every setting.** A reply holds a connection only while a query runs, never while the model writes. At 50 slots, 10 or more of the 20 were busy in one sample of eight, and no job waited the 5 s after which the pool gives up.
- **Past 8 slots the replies outrun `default`.** At 50, the 600 replies were out in 27 s, while their 1,200 translations and 600 alerts still queued: `default`'s longest wait was 39 s and rising when the run ended. Raise the setting for a model that is slow, not to answer more texts a second than `default` carries.
- **A slow model:** with 40 s a reply, longer than the 30 s lock BullMQ holds on a running job, 32 of 32 texts were answered and no job was taken for stalled: the lock is renewed while the model writes. With replies past the 45 s limit, each of 32 was recorded as failed at 45 s with `generation_timeout`, the team got its two alerts for each, the held segment went back, and none was tried again.

## Know what happens when a copy stops or dies

Two copies, 80 texts at once, 5 s a reply, and at 12 s one copy holding 8 replies in the model:

| What happened to the copy | Answered | The 8 replies it held | The copy |
| --- | --- | --- | --- |
| Stopped as a deploy or a scale-down stops it (`SIGTERM`) | 80 of 80, 8 by the stopping copy | Finished and sent | Left in 1.8 s with code 0 |
| Killed outright (`SIGKILL`) | 72 of 80, all by the other copy | Recorded as failed, `interrupted`, 46 s after the kill, by the other copy, which never ran the model for them again: the team got the alert that says the receptionist stopped while it wrote and may have acted, and the 8 conversations went to the team | Gone at once |

- **The 46 s** is BullMQ noticing that the dead copy's lock ran out: 30 to 60 s. Meanwhile the other copy went on answering, its first reply 1 s after the kill.
- **Several texts in one conversation** on two copies: with 3 texts 4 s apart from each of 60 customers, each got one reply that answered all three, and the two older texts were recorded as `newer_text`. With 3 texts 12 s apart and 20 s a reply, a text's job waited 15 times, on one copy or the other, while an older reply of its conversation was still being written by either. In both runs the model never ran twice at once for a conversation.
- **One business's cap of 300 replies a day:** 340 texts at once on two copies gave 300 replies, and 40 texts went to the team with the cap's alert.

## Know what happens during a deploy and a rollback

- **Deploying it:** `releases/r3.1`'s worker ran first, a copy of this release joined at 12 s and the old one was stopped at 20 s, with 3 texts a second throughout. 150 of 150 were answered once, 22 from `default`, where the old dispatcher had put them, and 128 from `text-replies`. The slowest reply took 12.0 s.
- **Rolling it back without [the step in guide 7.5](../deployment/guide/part-7-operations.md#75-roll-back-a-bad-release):** with the copies in the other order, at 6 texts a second, 2 of 240 replies were waiting in `text-replies` when the last copy of this release stopped. The older worker never read them, and nobody was alerted, until a copy of this release came back a minute later and answered them, 73 s after their texts. Switching `AI_TEXT_REPLIES_ENABLED` off a minute before the rollback leaves none there.

## Know what happens past capacity

560 texts at once with 20 s a reply is more than two copies answer in 10 minutes, at 48 a minute. 484 were answered, the slowest 619 s after its text. The other 76 had waited longer than 10 minutes when their turn came: each was recorded as `stale` at once, without the model, and the team got the alert every text got before replies, "New message needs a reply". Every text had its outcome 625 s after the burst. No job failed or was tried twice.

## Know what limits it next

1. **Translations on `default`.** A business translates its conversations unless it switched that off, so each answered text queues two `conversation.translate` jobs there, each a request to the model, beside the alert and the live updates. With 8 slots a copy and 1.2 s a translation, `default` carries about 3 texts a second for each copy. Past that, live updates and alerts wait: 15.6 s at worst behind 240 texts at once on two copies, 33.5 s on one. The same holds for call summaries and survey answers, which wait on the model there too. A queue of their own for the jobs that wait on the model would end it ([open items](../project/open-items.md#build-these-when-theyre-needed)). The same day, fork PR #374 gave the translations of chats and texts theirs ([the validation of that queue](translations-queue-2026-12-21.md)).
2. **The AI provider's rate limits.** These runs had none. 16 replies at once is several requests a second, each with the business's whole context, so on a real account the provider's requests and tokens a minute may bind before the worker does. A request the provider keeps refusing is a failed reply, and it goes to the team with its alert.
3. **The processor.** About 100 ms of one core for each answered text puts one copy's ceiling near 600 texts a minute on this computer, three times what 8 slots answer at 2.5 s a reply.
4. **Twilio.** Not in these runs either. Twilio's help page on rate limits and message queues gives a local number about one segment a second to Canadian phones, as an estimate, and queues the rest *(from search results on 2026-12-21; the page itself was not opened)*, so many replies from one business's number leave one after another.

## Know what a second copy costs

- **Database:** up to 12 connections, 10 for jobs and 2 for the dispatcher, as [guide 7.24](../deployment/guide/part-7-operations.md#724-scale-up) counts them. With 8 slots, two copies had at most 8 of their 20 job connections busy at once.
- **Redis:** 21 connections a copy, 3 of them for the new queue.
- **Memory:** 340 to 520 MB a copy in these runs.
- **Nothing is done twice:** the dispatchers share the outbox by row locks, a job has one id in Redis however often it is queued, and a text has one run in the database, unique on the text.

## Know what's left

- **A real model and real sending.** The stand-in tells nothing about the provider's limits or Twilio's. A first week in production tells more: watch `text_reply.failed` lines, `lobbystack.worker.job_wait_ms` for `text-replies` and `default`, and the queues on the fleet status address ([observability](../features/observability.md#chart-the-copies-load)).
- **A queue for the other jobs that wait on the model,** the first limit above: done for translations by fork PR #374, and for call summaries and survey answers by fork PR #376 ([its measurements](call-summaries-survey-answers-queues-2026-12-21.md)).
