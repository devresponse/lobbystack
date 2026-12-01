# Understand call records, storage and jobs

A call ends once and is recorded once, whichever part saw its end. What follows it, the recording, the transcript's gaps, the carrier's price and the business's alert, runs as durable jobs that can wait and retry on any worker. The interfaces are in `packages/call-platform/src/records/`, `src/jobs/` and `src/storage/`. Back to [the call platform's interfaces](README.md).

## Know the interfaces

| Interface | File | What it does | Used by |
| --- | --- | --- | --- |
| `CallFinisher` | `records/finisher.ts` | Turns an `EndOfCall` into the call's record and its follow-up jobs, exactly once | The supervisor; call setup for ElevenLabs |
| `CellDatabase` | `storage/database.ts` | Opens transactions: `asBusiness`, with row security set to one business, or `asRouter`, which may read numbers and nothing else | The planner, finisher, tool invoker, supervisor and jobs |
| `BusinessTransaction` | `storage/database.ts` | One business's rules, minutes, calls, transcripts, callers' PINs and outbox | Inside a transaction |
| `MinuteLedger` | `storage/database.ts` | Reserves a call's minutes, extends the reservation as it goes on, settles at the end | The planner, the supervisor, the finisher |
| `CallRepository`, `TranscriptRepository` | `storage/database.ts` | The call row, keyed by the engine's call ID, and transcript turns, keyed by call and turn | The planner, the supervisor, the finisher |
| `CallerPins` | `storage/database.ts` | Checks a PIN in constant time against its stored hash | The supervisor |
| `Outbox`, `OutboxSource` | `storage/database.ts` | Jobs added in the same transaction as the change that calls for them; the dispatcher's view of every business's outbox | The finisher; `OutboxDispatcher` |
| `RecordingStore` | `storage/files.ts` | Recordings in the cell's files, on R2 or S3, under a key per business and call | Jobs |
| `CallJob`, `JobQueue` | `jobs/jobs.ts` | Every job kind and its payload; queueing by ID, so a job queued twice runs once | `OutboxDispatcher`, call setup |
| `JobHandler`, `JobHandlers` | `jobs/jobs.ts` | One handler per job kind, each safe to run twice; a kind without one fails to compile | `JobRunner` |
| `JobRunner`, `OutboxDispatcher` | `jobs/jobs.ts` | The worker's loops | The worker service |
| `Transcriber` | `records/transcriber.ts` | Transcribes stretches of a recording to fill the transcript's gaps | The `fill-transcript-gaps` handler |
| `BusinessAlerts` | `records/alerts.ts` | Tells a business about a finished call, by text or email as it chose | The `alert-business` handler |

## Finish a call

`CallFinisher.finish`, in one transaction as the business:

1. Writes the end to the call row. A second end for the same call gets the first record back and changes nothing.
2. Settles the minutes: charges the call's length and frees the rest of the reservation.
3. Saves the transcript, when the engine sent it whole at the end, as ElevenLabs does.
4. Adds the follow-up jobs to the outbox: `store-recording`, `fill-transcript-gaps` when the sideband missed a stretch, `price-call` and `alert-business`.

Then, outside the transaction, it revokes the call's token and takes the call off the roster.

The business is billed by the call's length whatever the engine. `EngineUsage`, the engine's own count, is kept beside it for our costs: billed seconds on GPT-Live, tokens on Realtime, the reported cost on ElevenLabs.

## Know the jobs

| Job | What it does |
| --- | --- |
| `store-recording` | Downloads the recording from the engine (`EngineRecords`), or from the carrier's trunk when the engine keeps none (`CarrierTrunks.recording`), into `RecordingStore` |
| `fill-transcript-gaps` | Reads the stored recording back and transcribes the stretches the sideband missed |
| `price-call` | Finds the call's leg at the carrier through its route and records its price |
| `alert-business` | Tells the business about the call |
| `check-routes` | The daily comparison of every route with its trunk (`RouteReconciler.reconcile`) |

Job payloads carry IDs, not secrets or adapters: a handler resolves a route ID through `CarrierRouteStore` and a credential reference through the adapter factories.

## Know why the outbox

A job added to the outbox commits with the change that calls for it, and `OutboxDispatcher` queues it after commit, at least once; job IDs make the second time harmless. So a call is never recorded without its follow-up jobs, and a job never runs for a call that was never recorded. Call setup queues `store-recording` directly when ElevenLabs reports a recording ready, since no database change goes with it.
