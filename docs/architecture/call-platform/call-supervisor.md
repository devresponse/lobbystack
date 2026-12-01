# Understand the call supervisor

Every GPT-Live call keeps a sideband, because GPT-Live sends a call's transcript, keypad presses, billed time and end over nothing else. A call supervisor holds it under a lease, and listens and steers but answers nothing, since the tools are on the tool server. That one choice is what lets another replica take a call over: a supervisor that answers nothing can take a replayed event safely. The same design serves Realtime when it takes a call; ElevenLabs has no sideband. The supervisor is a service of its own in each cell, so a heavy job can't delay a call's events. The interfaces are in `packages/call-platform/src/supervisor/` and `src/coordination/`. Back to [the call platform's interfaces](README.md).

## Know the interfaces

| Interface | File | What it does |
| --- | --- | --- |
| `SupervisorReplica` | `supervisor/supervisor.ts` | One running copy: `run` renews its leases, takes unheld calls below its cap and sweeps for lapsed leases; `drain` hands its calls over at a deploy; `status` reports its load |
| `CallSupervisor` | `supervisor/supervisor.ts` | Holds one call from taking its lease to finishing it or letting it go |
| `SupervisorDuty`, `SupervisorDuties` | `supervisor/duties.ts` | The duties as pure decisions over the call's state; one of each name, or the build fails |
| `SupervisorSettings` | `supervisor/supervisor.ts` | The timings and limits, such as the 10-second lease and the cap of 200 calls |
| `LeaseStore`, `CallLease`, `Epoch` | `coordination/lease.ts` | `call:<id>:lease`, taken with `SET NX`, renewed every 3 seconds, lapsing after 10; every take-over raises `call:<id>:epoch` |
| `CallStateStore`, `SupervisedCallState`, `StatePatch` | `coordination/call-state.ts` | `call:<id>:state`, written on every change and fenced by the lease |
| `SeenEvents` | `coordination/call-state.ts` | `call:<id>:seen`, the events handled in the last minute, to skip replays |
| `PinMarks` | `coordination/call-state.ts` | The PIN mark that PIN-protected tools check |
| `CommandInbox` | `coordination/commands.ts` | The holder's side of `call:<id>:commands`: read as a consumer group, claim what an earlier holder never acknowledged, reply and acknowledge |
| `CallRoster` | `coordination/roster.ts` | `calls:active`, by lease deadline, and `calls:unheld`, the calls waiting for a holder |

## Take and keep a call

Every call reaches a supervisor the same way, whether it is new, released at a deploy or orphaned by a crash: it is offered on `calls:unheld`, and a replica below its cap takes it.

1. `CallSupervisor.supervise` takes the call's lease, which raises its epoch, and reads its state.
2. It attaches the sideband. The engine replays about the last 3 seconds; events found in the seen set are skipped. It claims commands an earlier holder never acknowledged.
3. It runs the duties on every event, command, action outcome and one-second tick.
4. When the engine reports the end, it finishes the call through the [finisher](records-and-jobs.md).

The replica's loop renews every held lease every 3 seconds and moves the call's deadline in `calls:active`. A renewal that finds another holder aborts the supervision, which closes its sideband without hanging up. A renewal that can't reach Redis keeps the call: no other replica can take it while Redis is down either.

Before each command to the engine, the supervision confirms its lease's epoch is still the call's. A replica that stalled past its lease can't act on a call another replica now holds.

## Run the duties

Each duty answers one question as a pure function: given the call's state, what the holder keeps in memory, the time and what just happened, what should change and what should be done? Duties do no I/O, so they are tested with plain values, and a new holder resumes every duty from the saved state alone.

| Duty | What it decides |
| --- | --- |
| `greeting` | Nudge the agent with `speak` if nobody has spoken 4 seconds in, up to 3 times |
| `speech` | Track who is speaking from `speech` events; check on, then end, a call silent for 75 seconds |
| `transcript` | Save each finished turn; mark a gap longer than the replay, for the recording to fill |
| `keypad-pin` | Collect a PIN on request, check it, set the PIN mark and tell the agent the outcome |
| `time-limit` | Extend the minutes reservation as billed time grows; warn a minute before the limit; say goodbye and hang up at it |
| `commands` | Carry out tools' hang-up and transfer commands once the agent has finished speaking |
| `end` | Finish the call when the engine reports its end |

The shell around them asks every duty in `DutyOrder`, merges their decisions (later patches win, sent command IDs add up), writes the merged patch under the lease, and only then carries out the actions. Writing first makes every action happen at most once: a holder that dies between the write and the action leaves a command marked sent and never sent, which the caller can ask for again, rather than one sent twice. A transfer is recorded before it is sent, so a new holder never sends it twice.

The keypad digits themselves are never written to Redis. They stay in the holder's memory (`HolderMemory`) while the caller types, and a new holder asks for the PIN again.

## Carry out the tools' commands

A tool's hang-up, transfer or PIN request arrives on `call:<id>:commands`, a Redis stream that the holder reads as a consumer group. The holder carries it out and replies on `call:<id>:reply:<command id>`, then acknowledges it. A new holder claims what was delivered but never acknowledged. It is a stream rather than pub/sub because a message published while no replica holds the call would be lost, while a stream keeps it.

## Hand a call over

```mermaid
sequenceDiagram
  participant O as OpenAI
  participant A as Replica A, old deployment
  participant R as Redis
  participant B as Replica B, new deployment
  A->>R: renew the lease every 3 s, epoch 7
  Note over A: SIGTERM: stop taking calls
  A->>R: save the state, release the lease, offer the call
  B->>R: take the lease, epoch 8, read the state
  B->>O: attach the sideband
  O-->>B: replay of the last 3 s, seen events skipped
  A->>O: close the sideband, no hang-up
  B->>R: renew the lease every 3 s, epoch 8
```

At a deploy each call moves in about a second, by estimate, so the drain drops from today's 31 minutes to about one. After a crash there is no release: the lease lapses after 10 seconds, and a sweeper on another replica, every 5 seconds, finds the call in `calls:active` past its deadline and offers it. The call has a holder again within about 10 to 15 seconds, and keeps talking meanwhile, with its tools working.

## Know what phase 1 tests

1. Attaching a sideband from another replica mid-call: how much the replay covers, and whether event IDs stay the same across connections.
2. Two sidebands on one call at once: allowed, refused, or the first one dropped. `AttachFailure`'s `refused` covers the last two.
3. Killing a replica mid-call: how long the gap is and what the caller hears.
4. `graceful_close` (`AttachOptions.gracefulClose`): what OpenAI's closing handshake adds at the end of a call.
5. Load: CPU and memory per sideband at 50, 100 and 200 calls, which sets `SupervisorSettings.cap`. Each sideband carries about 128 KB a second of audio, even through silence.

## Know the supervisor's choices

| Choice | For | Against |
| --- | --- | --- |
| Listens and steers, answers nothing | A replayed event can't be answered twice, so a call can move | GPT-Live's tools must go through the tool server (open decision 10) |
| State in Redis, fenced by an epoch | A new holder carries on where the old one stopped | A lease, a state record, a seen set and a stream for every call |
| Pure duties and a shell | Duties are tested without Redis or an engine | Effects come back as triggers, one step removed from the decision |
| A service of its own | Calls and jobs scale apart, and a heavy job can't delay a call | One more service to deploy and watch |
