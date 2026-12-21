# Measure the queues for call summaries and survey answers, and the Redis connections a copy holds

On 2026-12-21 the validation of the translations' queue named what still shared the `default` queue: a call's summary and the reading of a survey call's answers, one job for each call, each waiting on the model ([what limits it next](translations-queue-2026-12-21.md#know-what-limits-it-next)). The same day the maintainer asked for that to be investigated and improved with the same architecture: a queue of its own for each job, with the reasons for one each, no risk of running out of Redis connections, and measurements before and after. This page keeps what was found, what fork PR #376 changed on `releases/r3.1`, how it was measured and the numbers. How the queues work is in [the worker queues](../architecture/overview.md#know-the-worker-queues).

## Know the answer

Calls that ended in the same seconds held everything else on `default` up, and they no longer do. In 37 runs and 4,500 calls against one or two processes of the production worker build, every call got its summary and its email and every one of the 2,549 survey calls its reading, each saved once, and no job failed for good: 10 runs on `releases/r3.1`, 17 with the change, 5 with a build made to compare a design, and 5 with both releases side by side. The model was asked twice for a call only where a copy was killed and where the model was made to fail.

- **Live updates no longer wait behind the calls that end.** With 120 calls ending within 3 seconds on one copy of `releases/r3.1`, a turn written to a call still under way reached the dashboard 40.2 s later in the middle and 81.4 s at worst, and the dashboard learned that a call had ended 40.3 s late. With the change, 0.26 s and 0.51 s, which is the dispatcher's own look for new rows every half second. On two copies, 17.9 s before and 0.23 s after.
- **The summaries and the readings come sooner too,** because a copy now runs 8 of each at once, where it ran 8 of both together. In the same burst the middle call had its summary 23.9 s after it ended, not 43.3 s, and the email after the call left at 23.6 s, not 84.5 s.
- **Each job has a queue of its own, not one for both,** because a reading can take far longer than a summary and comes back for hours when the model fails. With 20 s a reading and every call a survey call, a summary came 79.9 s after its call in the middle on one queue of 16 slots for both jobs, and 23.8 s on a queue of 8 for each.
- **A copy holds 13 Redis connections where it held 24.** All its queues now share one connection, so a queue costs a copy one connection, not three. The two new queues the old way would have made it 30.
- **Two copies do twice the work of one and never the same call twice:** 120 calls were summarized within 22.5 s on two copies and 44.9 s on one.
- **A copy that stops, or dies, leaves no call without its summary.** Stopped as a deploy stops it, a copy finished its summaries and readings and left in 3.4 s. Killed outright, its 8 summaries and 8 readings were run again by the other copy 79 s later.
- **A deploy over today's release loses nothing, and a rollback must wait for the two queues to be empty.** A deploy in the middle of 120 calls ending summarized them all, once. A rollback with 1 call ending a second left no job behind. A rollback in the middle of the burst left 57 summaries and 28 readings waiting until a copy of the change ran again, which then did them all.

## Know why calls ending together were the limit

- **Every call that ends queues a job that waits on the model.** `conversation.finalizeSession` asks for the call's summary and, for a business that translates, the call's translation beside it, each request for up to 20 s. A call that ran a survey queues a second job, `survey.fill`, the reading of its answers: one request for up to 45 s.
- **Each held a slot of `default` while the model answered,** one of the 8 a copy has there for live dashboard updates, the team's alerts and emails too.
- **So the calls a copy could take were its slots divided by the seconds of model a call needs.** At 3 s a summary and 5 s a reading for every second call, that is 5.5 s a call: about 1.5 calls a second for one copy and 3 for two. Past that the jobs queued, and every live update, alert and email queued behind them, though each of those takes milliseconds. At 2 calls a second on one copy a live update waited 12.7 s in the middle. At 1 a second, under that limit, 7 of 325 live updates already waited more than a second, 1.6 s at worst, because the calls don't end evenly.
- **The email after the call came last.** A call's summary queues the team's email on `default`, behind every summary still waiting there: in the burst of 120 the middle email left 84.5 s after its call ended, though its summary was written at 43.3 s.

## Know what changed

- **Two queues.** `conversation.finalizeSession` runs on `call-summaries` and `survey.fill` on `survey-answers`. No other job shares either, and each has slots of its own on each copy: `AI_CALL_SUMMARIES_CONCURRENCY` and `AI_SURVEY_ANSWERS_CONCURRENCY`, 8 unless set, from 1 to 50, and the worker refuses to start on anything else ([variables](../deployment/guide/appendix-a-variables.md)).
- **One Redis connection for all of a copy's queues.** A copy's handle on each queue and each queue's worker used to open a connection each. They now share one, named `<REDIS_PREFIX>:queues`, and BullMQ opens one more for each queue's worker, the blocking wait for its next job (`openCopyQueues` in `apps/worker/src/queueWorkers.ts`, `createQueueConnection` in `packages/jobs`).
- **Nothing else.** No migration, no new service and no change to the admin: each worker's dispatcher picks the queue, and a worker runs a job by its type, whatever queue it came from. The summary, the reading, their limits and their retries are as they were.

## Know why each job has a queue of its own

One queue for both would have freed `default` as well. Each job has its own for four reasons.

- **They wait differently.** A summary gives up after 20 s, and a call whose summary fails is filed at once with a summary made from its transcript, so a summary slot is free again within 20 s whatever the model does. A reading waits up to 45 s, and one that fails comes back 12 times over about 3 hours. With a model that is slow or failing, the readings and their returns would fill a shared queue's slots, and the summaries would wait behind them.
- **Different people wait for them.** The team's email after the call, the `call.completed` webhook and the call's page wait for the summary. Only the survey's results wait for the reading.
- **Measured.** With every call a survey call and 20 s a reading, 120 calls ending within 3 seconds on one copy:

| Queues | A live update's wait: middle and longest | Call end to summary: middle and longest | The email after the call: middle | Call end to answers read: middle and longest |
| --- | --- | --- | --- | --- |
| Both jobs on `default`, 8 slots (`releases/r3.1`) | 159.2 s and 332.8 s | 166.3 s and 334.9 s | 337.2 s | 182.5 s and 353.0 s |
| One queue for both, 16 slots | 0.26 s and 0.51 s | 79.9 s and 164.5 s | 78.9 s | 95.1 s and 182.1 s |
| A queue each, 8 slots and 8 | 0.26 s and 0.51 s | 23.8 s and 44.8 s | 23.6 s | 156.6 s and 305.7 s |

  One queue kept the live updates as free as two. It let the readings take most of its 16 slots, so they finished sooner, and the summaries and the emails after the call came three times later. With a queue each, the summaries came as fast as if no call had run a survey, and the readings took their own time. More reading slots bring them sooner without touching the summaries.
- **Each can be set and watched alone:** a setting each, and each queue's jobs and waits by name on the fleet status address, the control panel and the charts ([observability](../features/observability.md#chart-the-copies-load)).

What the second queue costs is one Redis connection a copy, and up to 8 more requests to the model at once.

## Know how it was measured

As [the earlier validations](translations-queue-2026-12-21.md#know-how-it-was-measured): the bundle the worker's image runs, one process for each copy, and one PostgreSQL 16 and one Redis 7 on the same computer with 4 processor cores.

- **The calls.** Each run started its calls for 20 businesses, each call with a transcript of 8 turns, or 12 with a survey, and then ended them with `completeCall`, the write that ends every call, spread evenly over the seconds the run names. That write queues the summary job, the reading for a survey call and the dashboard's `call.completed` update. Half the calls ran a survey unless the run says otherwise. Each business's owner had asked for the email after each call, and a mail server on the same computer took the emails.
- **The model** was a stand-in that answers after a set time: 3 s give or take 0.75 s for a summary, 1.5 s for the call's translation beside it and 5 s give or take 1 s for a reading, unless the run says otherwise. It counted the requests under way at once, and how often each call and each response was sent to it.
- **The live updates** were turns written to 10 calls still under way, 5 a second through the whole run. A live update's wait is the time from when its turn was saved until its event arrived on the business's channel in Redis, which is what the dashboard listens to. The dispatcher looks for new rows every half second, so a quarter of a second in the middle and half a second at most is what an update waits with nothing else going on, and every run measured that before its first call ended.
- **Before and after:** the worker of `releases/r3.1` at `8fd44cba`, where both jobs ran on `default`, and the worker of this change.
- **The database** kept each run's businesses for the runs after it, so a later run's worker had more of them to schedule jobs for as it started. The runs that compare processor time and memory, the drills of a deploy and a rollback, and the last row of the table below each started from a fresh database.
- **Not there:** GPT-Live and real audio, the AI provider and its rate limits, Twilio, and a real email provider. The numbers hold for the stand-in's timings.

## Know what the queues buy

Each copy had 8 slots a queue. A live update's wait is for the updates written from the first call's end until the last summary and reading were saved.

| Calls | Copies | A live update's wait before: middle, 95th percentile and longest | After | Call end to summary before: middle and longest | After | Call end to answers read before: middle and longest | After |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 120 ending within 3 s | 1 | 40.2 s, 77.3 s and 81.4 s | 0.26 s, 0.49 s and 0.51 s | 43.3 s and 84.7 s | 23.9 s and 44.9 s | 44.9 s and 85.7 s | 21.3 s and 38.8 s |
| 120 ending within 3 s | 2 | 17.9 s, 35.5 s and 37.5 s | 0.23 s, 0.46 s and 0.52 s | 20.8 s and 40.3 s | 12.4 s and 22.5 s | 23.4 s and 41.9 s | 11.2 s and 19.5 s |
| 240 ending within 5 s | 2 | 39.4 s, 76.7 s and 80.6 s | 0.25 s, 0.46 s and 0.50 s | 42.1 s and 83.7 s | 22.9 s and 43.1 s | 45.0 s and 85.7 s | 20.9 s and 38.7 s |
| 2 ending a second for a minute | 1 | 12.7 s, 25.1 s and 26.9 s | 0.27 s, 0.49 s and 0.53 s | 16.3 s and 29.7 s | 3.4 s and 4.2 s | 18.4 s and 31.4 s | 5.5 s and 6.6 s |
| 4 ending a second for a minute | 2 | 12.7 s, 26.6 s and 28.0 s | 0.24 s, 0.47 s and 0.52 s | 16.6 s and 31.3 s | 3.3 s and 4.2 s | 18.4 s and 33.0 s | 5.4 s and 6.4 s |
| 60 ending within 3 s, with 10 s a summary and 20 s a reading | 1 | 69.0 s, 139.0 s and 146.7 s | 0.26 s, 0.49 s and 0.52 s | 71.7 s and 150.7 s | 41.2 s and 77.1 s | 100.0 s and 159.2 s | 53.8 s and 82.4 s |
| 1 ending a second for a minute | 1 | 0.28 s, 0.66 s and 1.61 s | 0.26 s, 0.49 s and 0.52 s | 3.3 s and 4.1 s | 3.3 s and 4.1 s | 5.5 s and 6.3 s | 5.3 s and 6.4 s |

- **The wait for a slot is gone.** A live update's job waited for a slot of `default` 37.5 s in the middle and 81.3 s at worst in the first row before, and 1 ms and 12 ms after. An alert's job waited 42.1 s before and 1 ms after. In every run after the change the longest wait on `default` was 6 ms or less.
- **The dashboard learns at once that a call ended.** Its `call.completed` update arrived 40.3 s after the call ended in the first row before, and 0.23 s after.
- **The email after the call follows its summary.** Before, it queued on `default` behind the summaries still waiting: in the first row the middle email left 84.5 s after its call, and 23.6 s after with the change. At 2 calls a second, 30.6 s before and 3.7 s after.
- **Why the summaries themselves come sooner.** The two jobs shared 8 slots, and each now has 8, so a copy asks the model for up to 8 summaries with their translations and 8 readings at once: 24 requests, where it asked for 16 at most. The summaries wait only behind summaries, and the readings behind readings.
- **What one copy and two keep up with.** The rule is the replies': slots times 60, divided by the seconds a job takes. With 8 slots, a copy writes about 160 summaries a minute at 3 s a summary, and reads about 96 survey calls a minute at 5 s a reading. Measured, 120 calls at once were all summarized 44.9 s after they ended on one copy, 160 a minute, and 22.5 s on two, 320 a minute. Past that the summaries and the readings arrive late, and nothing else waits with them.
- **More slots.** With 16 slots for each queue, the same 120 calls all had their summaries 22.2 s after they ended on one copy, not 44.9 s, and their readings within 19.3 s, not 38.8 s, with 48 requests to the model at once. Live updates waited the same quarter of a second.
- **A model that fails.** With 3 requests in 10 failing, 9 of 120 calls were filed from their transcript after the summary's second try, and 9 readings failed, came back and were read, all within the run. Live updates waited 0.27 s in the middle and 0.78 s at worst.

## Know the Redis connections a deployment holds

Counted with `CLIENT LIST` while the worker ran, in every run.

| Process | Before | After | What they are |
| --- | --- | --- | --- |
| A copy of the worker | 24 | 13 | Before: three for each of the 7 queues, the copy's handle on the queue, the queue's worker and that worker's blocking wait for jobs. After: one that all 9 queues' handles and workers share, and 9 blocking waits. Both times three more: one for live updates and locks, one for the snapshot cache, opened at its first use, and one for the presence of calls |
| A copy of the worker with the two queues the old way | 30 | | Measured with a build that has the two queues and a connection each: three for each of the 9 queues, and the same three more |
| A copy of the admin | up to 4 | up to 4 | The admin creates no queues: it writes jobs to the PostgreSQL outbox, and the worker's dispatcher queues them |

- **What a deployment holds:** 17 with one copy of each, where it held 28, and 34 with two of each, where it held 56. A deploy holds the old copies' connections too while they finish.
- **What Redis allows.** 10,000 unless its `maxclients` says otherwise, and the Railway template and Docker Compose leave it there. A managed Redis plan can allow far fewer: Redis Cloud's free plan allowed 30 for a database when [its plans' page](https://redis.io/docs/latest/operate/rc/subscriptions/view-essentials-subscription/essentials-plan-details/) was read on 2026-12-21, which one copy of each fits and two of each don't. Someone technical reads the limit with `redis-cli -u "$REDIS_URL" config get maxclients`, and the connections in use with `info clients` ([guide 7.24](../deployment/guide/part-7-operations.md#724-scale-up)).
- **What a queue costs from now on:** one connection a copy, its worker's blocking wait, which can't be shared, since Redis answers nothing else on a connection that waits.
- **Why sharing is safe.** BullMQ sends a queue's and a worker's commands through the connection it is handed and never closes it, so the copy closes it itself, after its workers and queues ([BullMQ's connections](https://docs.bullmq.io/guide/connections)). Redis runs one command at a time whichever connection it came on, so one connection carries the same work in the same order. Measured with 50 live updates a second through the burst of 120 calls, each run from a fresh database: an update waited 0.26 s in the middle and 0.55 s at worst on the shared connection, and 0.25 s and 0.52 s with a connection for each queue. The last of the 120 summaries was written 45.1 s after its call on the shared connection and 44.9 s with a connection each.
- **When Redis refuses a connection,** the worker logs `redis.error` with Redis's own words, `ERR max number of clients reached`, and its readiness check fails.

## Know what happens when a copy stops or dies

Two copies, 120 calls ending within 3 seconds, and one copy stopped or killed 8 seconds into the run, in the middle of its 8 summaries and 8 readings.

| | Stopped as a deploy stops it, with SIGTERM | Killed outright, with SIGKILL |
| --- | --- | --- |
| Calls summarized and survey calls read | 120 of 120 and 63 of 63 | 120 of 120 and 63 of 63 |
| The jobs the copy had under way | It finished them and left 3.4 s after it was asked | The other copy ran all 16 again, 79 s after the kill |
| Sent to the model twice | None | Those 8 calls and 8 responses, each saved once |
| The last summary, after its call ended | 39.0 s | 86.5 s |
| A live update's wait in the middle | 0.25 s | 0.27 s |

- **A stopped copy finishes what it began.** It takes no new job, ends the summaries and readings it has under way, and only then closes its queues and the connection they share.
- **A killed copy's jobs are taken up by another copy.** BullMQ gives a job back to the queue when the copy that held it stops renewing its lock: the lock lasts 30 s and the check runs every 30 s, so 79 s in this run. That is how every queue behaves, as it did before the change. A job that runs twice saves once: a call is filed only once, and a reading that finds its response read already leaves it.
- **One live update arrived 60.6 s late in the killed run:** its job was one the killed copy held at that moment, so it came back the same way. A job on `default` takes milliseconds, so few are ever caught there.

## Know what happens during a deploy and a rollback

Each drill started from a fresh database.

- **A deploy over `releases/r3.1` while calls end loses nothing.** A copy of today's release and a copy of the change ran side by side while 120 calls ended within 3 seconds, and the old copy was stopped halfway through them. All 120 calls were summarized and all 63 survey calls read, none twice. The old copy's dispatcher had queued 31 summaries and 19 readings on `default`, and the new copy's 89 and 44 on the new queues. The old copy finished the jobs it had begun and left 5.6 s after it was asked, and the new copy ran the rest from both places. While those 50 jobs were on `default`, live updates waited there as they do on today's release, 2.1 s in the middle and 18.2 s at worst, and no longer once they were done.
- **A rollback in ordinary traffic leaves nothing behind.** With 1 call ending a second, a copy of the change was stopped and a copy of today's release took over. The stopping copy finished the summaries and readings it had begun and left in 3.8 s. Both queues were empty from then on, and the old copy summarized the rest on `default`: all 60 calls summarized and all 32 survey calls read.
- **A rollback in the middle of a burst leaves the waiting jobs unread.** The same with 120 calls ending within 3 seconds, and the copy of the change stopped halfway through them: 57 summaries and 28 readings were waiting in the two queues when it left, and stayed there, since today's release reads neither queue. The old copy summarized the calls whose jobs its own dispatcher queued, on `default`, where live updates waited behind them as they do on today's release, 31.9 s at worst. A copy of the change that started a minute later wrote all 57 summaries and read all 28 responses within 23 s, each once.
- **So roll back when both queues are empty,** which outside a burst is nearly always. The fleet status address, the control panel and `node devops/scale.mjs` show each queue's jobs ([guide 7.5](../deployment/guide/part-7-operations.md#75-roll-back-a-bad-release)). Jobs left behind stay in Redis until a release with the queues runs again.

## Know what it costs

- **Requests to the model at once:** up to 24 from one copy for the calls that end, 8 summaries with their translations and 8 readings, where there were 16 at most. Either setting lowers its share.
- **Redis connections:** 11 fewer for each copy.
- **PostgreSQL connections:** the same. A job holds one only while its queries run, not while the model answers, and a copy's pool of 10 was enough in every run.
- **Processor time:** the same for the same calls. With 1 call ending a second for a minute, each run from a fresh database, the worker used 6.1 s of a processor before and 5.7 s after. In the burst of 120 it used 10.5 s before, over 89 s, and 8.3 s after, over 48 s.
- **Memory:** higher while a burst lasts, and the same otherwise. In the burst of 120 a copy's memory rose to 379 MB, where it rose to 316 MB before, because it did the same work in half the time, and it fell back to about 220 MB after both runs. With 1 call ending a second it rose to 336 MB before and 314 MB after. The build with a connection for each queue rose to 353 MB in the burst, so the shared connection isn't what holds the memory.
- **Two settings,** both optional.

## Know what limits it next

1. **The summary and reading slots.** Past about 160 calls a minute for each copy at 3 s a summary, summaries arrive late: 44.9 s for the last of 120 at once on one copy. Nothing else waits with them. `AI_CALL_SUMMARIES_CONCURRENCY`, `AI_SURVEY_ANSWERS_CONCURRENCY` or another copy raises it.
2. **The AI provider's rate limits.** These runs had none. A copy now sends up to 24 requests at once for the calls that end, where it sent 16, on the summaries' model. A summary the provider refuses is filed from the transcript, and a reading it refuses comes back later.
3. **What is left on `default`.** Its 17 job types take milliseconds or call a service that answers in well under a second: the email provider for the alerts and the emails after calls, the calendar providers for a sync, and OpenAI's storage for the copy of a call's recording. None asks a model to write. One of those services slowing down would hold slots as the model did, and no run here measured that.

## Know what keeps it so

- **The mapping.** `conversation.finalizeSession` is the only job on `call-summaries` and `survey.fill` the only one on `survey-answers` (`packages/jobs/src/index.test.ts`), and the dispatcher queues each there with the live update beside them on `default` (`apps/worker/src/outboxDispatcher.test.ts`).
- **The settings.** Each is read, defaults to 8, and stops the worker's start when it isn't a whole number from 1 to 50 (`packages/shared/src/queueSlots.test.ts`, `apps/worker/src/settings.test.ts`). `.env.example`, Docker Compose, the Railway template and the variables' pages name both (`scripts/call-queues-setting.test.ts`).
- **On Redis,** in `apps/worker/src/queueWorkers.integration.test.ts`, which CI's `database` job runs:
  - with every summary slot and every reading slot held in the model, a live update, an alert, a translation and a reply to a text queued after them finish at once;
  - with every reading slot held, every call's summary is still written;
  - a copy runs no more summaries and no more readings at once than its settings say;
  - two copies share the summaries, and each call is summarized once;
  - a copy's queues and workers hold one shared connection and one more for each queue, and none is left when the copy has closed.
- **The one connection.** Every queue's handle and worker gets the connection the copy opened, and the copy closes it after them (`apps/worker/src/queueWorkers.test.ts`).

## Know what's left

- **A real model.** The stand-in tells nothing about the provider's limits or about how long real summaries and readings take. A first week in production tells more: watch `lobbystack.worker.job_wait_ms` for `call-summaries`, `survey-answers` and `default`, and the queues on the fleet status address ([observability](../features/observability.md#chart-the-copies-load)).
- **Real calls.** The runs wrote calls as the worker writes them when they end. GPT-Live, audio and the recording's copy were not in them.
- **The Redis in production.** Its `maxclients` can only be read there. The Railway template sets none, so it is expected to be 10,000.
- **`develop/r3.2`.** The maintainer asked for this change on `releases/r3.1`, so `develop/r3.2` lacks it until a pull request brings it there.
