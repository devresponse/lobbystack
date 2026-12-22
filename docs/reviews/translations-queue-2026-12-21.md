# Validate the translations' queue with one and two copies of the worker

On 2026-12-21 the validation of the text replies' queue named what limits the worker next: the translations, which shared the `default` queue ([what limits it next](text-replies-two-workers-2026-12-21.md#know-what-limits-it-next)). The same day the maintainer asked for that limit to be explained and improved the way the replies' was, with a queue of its own if need be, a full test that translation interferes with nothing else, and a check that two copies of the worker don't step on each other's translations. This page keeps what was found, what fork PR #374 changed on `develop/r3.2`, how it was measured and the numbers. How the queues work is in [the worker queues](../architecture/overview.md#know-the-worker-queues), and the translations' side of it in [translations](../features/translations.md#know-how-translations-keep-out-of-each-others-way).

## Know the answer

Two things were wrong, and both are fixed. In 23 runs and 6,360 texts, against one or two processes of the production worker build, every message was translated in every run but the rollback drill, where 2 of 320 waited, as that drill expects. No translation job failed, and the replies to texts took the same time before and after.

- **Translations held up everything else on `default`.** With two copies at 8 texts a second, a live update waited 9.9 s in the middle on `releases/r3.1`, and 1 ms with the translations on a queue of their own. With one copy at 4 a second, 7.8 s and 1 ms.
- **Translations stepped on each other.** Each translation job translates all its conversation has waiting, so two jobs of one conversation that ran side by side sent the same messages to the model. With 3 texts in a row from each of 40 customers, 84 of the 160 messages went to the model more than once on two copies, and 93 on one, some three times. Nothing was lost: the second translation replaced the first. With a lock for each conversation, shared by the copies, none went twice.
- **The translations themselves are as fast as before.** They kept their 8 slots a copy, which are now theirs alone and have a setting, `AI_TRANSLATION_CONCURRENCY`. With 16 a copy, the two copies kept up with 8 texts a second: a text was translated 1.4 s after it came in, not 5.4 s.
- **Two copies translate twice what one does:** 388 messages a minute on one and 762 on two, at 1.2 s a translation.
- **A copy that stops, or dies, leaves nothing untranslated.** Stopped as a deploy stops it, a copy finished its translations and left in 1.9 s. Killed outright, its 8 translations were run again by the other copy.

## Know why the translations were the limit

- **Every message is a request to the model.** A business translates its conversations into English unless it chose another language or switched that off, so each message saved in a chat or a text conversation queues a `conversation.translate` job. A text the receptionist answers queues two, the customer's and the reply.
- **A job holds its slot while the model answers,** a second or two as a rule and a minute at most. On `default` that slot was one of the 8 a copy has for live dashboard updates, the team's alerts, emails and call summaries too.
- **So the texts a copy could take were its slots divided by the seconds of translation a text needs:** 8 divided by 2.4 s, or about 3 texts a second for one copy and 6 for two. Past that the translations queued, and every live update and alert queued behind them, though each of those takes milliseconds.
- **And each job read all that was waiting.** A job translates every message of its conversation that still waits, so that one that failed goes with the next. Two jobs of one conversation running at once, on one copy or on two, both read the same waiting messages, both asked the model, and both saved.

## Know what changed

- **A queue.** `conversation.translate` runs on `translations`, which no other job shares, with `AI_TRANSLATION_CONCURRENCY` slots on each copy: 8 unless set, from 1 to 50, and the worker refuses to start on anything else ([variables](../deployment/guide/appendix-a-variables.md)).
- **A lock for each call or conversation,** a key in Redis that every copy sees. A job takes it before it reads and gives it back when it has saved or failed. One that finds it taken goes back to the queue for a second, without spending a try. The lock lasts 30 s and its job renews it every 10 s, for 10 minutes at most, so a dead copy's locks run out on their own. If Redis can't be asked, the job translates anyway.
- **A guard on the save.** A message's translation is saved only while the message still waits for one in that language, so a second job never replaces what the team may have read.
- **Nothing else.** No migration, no new service and no change to the admin: each worker's dispatcher picks the queue. A call's first translation still runs beside its summary, on `default`.

## Know how it was measured

As [the text replies' queue was](text-replies-two-workers-2026-12-21.md#know-how-it-was-measured): the bundle the worker's image runs, one process for each copy, one PostgreSQL 16 and one Redis on the same computer with 4 processor cores, texts written by the webhook's own step to 20 or 40 businesses that translate into English and, unless the run says otherwise, answer every text, and a stand-in for the model. A reply took 2.5 s give or take 0.5 s and a translation 1.2 s give or take 0.3 s, unless the run says otherwise.

- **Before and after:** the worker of `releases/r3.1` at `3f678277`, where translations ran on `default`, and the worker of this change.
- **What the stand-in counted:** for each message, how often it was sent for translation, and how many translation requests of one conversation were under way at once.
- **A live update's wait** is the time from when its job was queued until a slot took it, for the `realtime.publish` jobs Redis still kept when the run ended.
- **Not there:** Twilio, and the AI provider's rate limits.

## Know what the queue of its own buys

Each copy had 8 slots a queue, and 16 for replies in the first two rows so that the replies kept up.

| Load | Copies | A live update's wait before: middle and 95th percentile | After | Longest wait on `default` before | After |
| --- | --- | --- | --- | --- | --- |
| 8 texts a second for a minute | 2 | 9.9 s and 11.5 s | 1 ms and 2 ms | 11.7 s, and over 1 s for 59 s | 4 ms |
| 4 texts a second for a minute | 1 | 7.8 s and 10.8 s | 1 ms and 2 ms | 11.4 s, and over 1 s for 60 s | 3 ms |
| 240 texts at once | 2 | 2 ms and 6.4 s | 1 ms and 2 ms | 14.8 s | 20 ms |
| 240 texts at once | 1 | 7.0 s and 20.8 s | 1 ms and 2 ms | 30.7 s | 15 ms |
| 3 texts a second, 6 s a translation | 2 | 24.8 s and 28.0 s | 1 ms and 1 ms | 28.6 s, and over 1 s for 82 s | 3 ms |
| 480 texts at once that nobody answers: a translation and an alert each | 2 | 20.0 s and 28.5 s | 1 ms and 3 ms | 28.5 s | 23 ms |

- **The replies didn't change.** At 8 texts a second a reply came 10.8 s after its text before and after, of which 8 s are the wait that lets a customer finish typing. In the bursts of 240, 27.3 s on two copies both times, and 46.2 s and 46.7 s on one.
- **The team's alerts went out as before:** each pair of runs sent the same number of emails before and after, 480 and 480 at 8 texts a second.
- **The translations took as long as before,** since they have the same slots. At 8 texts a second two copies need 19 translation slots and have 16, so a text was translated 5.8 s after it came in before and 5.4 s after, and the wait showed on the `translations` queue alone: 10.6 s at its longest. With `AI_TRANSLATION_CONCURRENCY=16` the same load was translated in 1.4 s in the middle and 1.8 s at the 95th percentile, and its queue's longest wait was 2 ms.
- **What one copy and two keep up with:** 480 messages at once took one copy 74 s to translate, 388 a minute, and two copies 38 s, 762 a minute. The rule is the replies': slots times 60, divided by the seconds a translation takes.

## Know that two jobs no longer translate the same message

Forty customers each sent 3 texts 0.4 s apart, and the receptionist answered each customer once: 120 texts and 40 replies, 160 messages to translate.

| Worker | Copies | Requests to the model | Messages in them | Messages sent more than once | Requests of one conversation at once |
| --- | --- | --- | --- | --- | --- |
| Before | 2 | 160 | 281 | 84, some three times | 3 |
| After | 2 | 121 | 160 | 0 | 1 |
| Before | 1 | 156 | 292 | 93, some three times | 3 |
| After | 1 | 120 | 160 | 0 | 1 |

- **The cost before** was the model's: 121 translations in 281 were of a message already being translated. The second save replaced the first with another translation of the same words, so the team could see a translation change a moment after reading it.
- **The wait the lock adds:** a text that comes in while its conversation is being translated waits for that job. On two copies a text was translated 1.4 s after it came in before, in the middle, and 1.9 s at the slowest; after, 1.6 s and 3.1 s. On one copy, 1.6 s and 3.1 s before, 1.7 s and 2.9 s after.
- **Fewer refreshes:** the open thread on **Messages** was told of new translations 121 times instead of 160.
- **Each message still gets its turn.** A job that waited runs after the one it waited for, and translates whatever came in too late for it. A test holds the model open while a new message arrives, and the message gets its own request.
- **A slow model made it worse before:** at 3 texts a second and 6 s a translation, from customers who each sent one text, 24 of 360 messages went twice, each a text whose translation was still running when its reply was saved. After, none.

## Know what happens when a copy stops or dies

Two copies of this change, 80 customers sending 3 texts in a row over 20 s, and at 15 s one copy:

| What happened to the copy | Translated | What it held | Sent to the model twice |
| --- | --- | --- | --- |
| Stopped as a deploy or a scale-down stops it (`SIGTERM`) | 320 of 320 messages, the slowest 4.6 s after it came in | Finished, and the copy left in 1.9 s with code 0 | None |
| Killed outright (`SIGKILL`) | 316 of 316, the slowest 30.9 s after it came in | Its 8 translation jobs were taken for stalled by BullMQ and run again by the other copy, and its locks ran out within 30 s | 10 messages, the ones it was translating when it died |

- **Meanwhile nothing else waited:** in both runs a live update waited 1 ms in the middle and 9 ms at most.
- **The replies** behaved as [their validation](text-replies-two-workers-2026-12-21.md#know-what-happens-when-a-copy-stops-or-dies) says: the killed copy's 4 replies were recorded as interrupted and went to the team, which is why 316 messages, not 320, were there to translate.
- **While a dead copy's lock lasts,** other jobs of that conversation wait and log `conversation.translation_waiting` once a second: 410 lines on the other copy in that run.

## Know what happens during a deploy and a rollback

The same 240 texts in 20 s, with two versions of the worker.

- **Deploying it:** the worker of `releases/r3.1` ran first, a copy of this change joined at 12 s and the old one was stopped at 18 s. All 320 messages were translated: 184 by jobs from `default`, where the old dispatcher had put them, and 136 from `translations`. No job failed. While the old copy ran, its jobs translated as they always had, without the lock, so 133 messages went to the model more than once, as on the release alone. The lock holds once every copy has it.
- **Rolling it back:** with the copies in the other order, 3 translation jobs were waiting in `translations` when the last copy of this change stopped, and the older worker never read them. 2 of the 320 messages stayed untranslated, both replies that were the last message of their conversation; the other waiting messages were translated by the conversation's later jobs on `default`. No message, reply or alert was lost. In a third run a copy of this change came back a minute later and ran the jobs left: 320 of 320. Until then, **Translate** on the thread does it ([guide 7.5](../deployment/guide/part-7-operations.md#75-roll-back-a-bad-release)).

## Know what it costs

- **Redis:** 3 more connections a copy for the queue, 24 in all. The locks use a connection the worker already has: one write to take a lock, one to give it back, and one every 10 s while a translation runs.
- **Database:** no new query. The copies' pools of 10 were enough in every run, and no job waited the 5 s after which the pool gives up.
- **Memory and processor:** 360 to 483 MB a copy, and 94 to 111 ms of one core for each answered text with everything it queues, as before (92 to 113 ms).
- **More requests to the model at once.** On `default` the translations shared 8 slots with everything else. Now a copy can have 8 translations under way beside whatever `default` runs, so a burst reaches the AI provider's limits sooner than it did.

## Know what limits it next

1. **The translation slots.** Past 388 messages a minute for each copy, at 1.2 s a translation, translations arrive late: 71 s for the last of 480 at once on one copy. Nothing else waits with them. `AI_TRANSLATION_CONCURRENCY` or another copy raises it.
2. **The AI provider's rate limits.** These runs had none. Translations run on the summary's model, so they count against its requests and tokens a minute; a request the provider refuses is a failed translation, which the conversation's next message or **Translate** tries again.
3. **Call summaries and survey answers on `default`.** `conversation.finalizeSession`, which translates a call beside its summary for up to 20 s, and `survey.fill` waited on the model there, one job for each call, until fork PR #376 gave each a queue of its own the same day ([its measurements](call-summaries-survey-answers-queues-2026-12-21.md)).

## Know what keeps it so

- `apps/worker/src/queueWorkers.integration.test.ts`, on Redis: with every translation slot held in the model, a live update, an alert, a reply and a send queued after them finish at once, and a copy runs as many translations at once as its setting allows.
- `apps/worker/src/translationLocks.integration.test.ts`, on Redis: one job at a time holds a conversation, whichever copy asks; its lock lasts while the job works, runs out when the job died with its copy, and is never freed or extended by a job that lost it.
- `apps/worker/src/conversationTranslations.integration.test.ts`, on Redis: two copies translating 6 conversations of 4 texts in a row send each message once, and a message that arrives during a translation gets its own. A third test switches the locks off and shows the same messages going twice.
- `packages/domain/src/server/conversationTranslations.integration.test.ts`, on PostgreSQL: a second job's translation doesn't replace the first, and the open thread hears only of what changed.
- `apps/worker/src/handlers.translation.test.ts`: the job waits while the lock is taken, gives it back when it fails, and translates anyway when Redis can't be asked.

CI's `database` job runs the three Redis files by name.

## Know what's left

- **A real model.** The stand-in tells nothing about the provider's limits, or about how long real translations take. A first week in production tells more: watch `lobbystack.worker.job_wait_ms` for `translations` and `default`, and the queues on the fleet status address ([observability](../features/observability.md#chart-the-copies-load)).
- **Calls under load.** A call's follow-up translation takes the same queue and the same lock, and the tests cover it, but these runs sent texts only.
- **A queue for call summaries and survey answers,** the third limit above: done by fork PR #376 ([its measurements](call-summaries-survey-answers-queues-2026-12-21.md)).
