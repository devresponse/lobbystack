# Review the call platform's interfaces

`packages/call-platform` holds the interfaces of the production call design and nothing else: no implementation, and no import from the rest of the repository. It is there so the design's architecture can be reviewed before any of it is built. Nothing runs on it and no app imports it.

The design is the target of the production call design of 2026-11-30 and 2026-12-01:

- The carrier's trunk sends each call's SIP and audio straight to the voice engine, so no call depends on our servers to carry its voice. GPT-Live's sideband sends us a copy, which we only listen to.
- Voice engines and carriers sit behind one interface each, built per credential, so a business's own accounts work the same way as the cell's.
- One tool server serves the receptionist's tools to every engine.
- Every GPT-Live call keeps a sideband that only listens and steers. A call supervisor holds it under a lease, so another replica can take the call over at a deploy or a crash.
- Cells: each a full stack for a group of businesses, with a small shared directory and a call edge in front.

What to build, in which order, and the ten decisions it waits on are on its [roadmap page](../../roadmap/production-call-platform.md). These pages describe the interfaces as fork PR #263 adds them, on top of `develop/r2` at `7fe0ef9`.

## Know the parts

| Part | Runs in | Its interfaces | Page |
| --- | --- | --- | --- |
| Carrier: Twilio, later Telnyx | The carrier's network | `CarrierAdapter` and its five roles | [Telephony](telephony.md) |
| Voice engine: GPT-Live, OpenAI Realtime, ElevenLabs | The engine's cloud | `VoiceProvider` and its roles, `VoiceSession` | [Voice engines](voice-engine.md) |
| Call edge | A Cloudflare Worker, once there are cells | `CallEdge`, `DirectorySync` | [Cells, the directory and the edge](cells-and-edge.md) |
| Call setup | Each cell's admin service | `CallSetup`, `CallPlanner` | [Call setup](call-setup.md) |
| Tool server | Each cell's admin service at first | `ToolServer`, `ToolInvoker` | [Tool server](tool-server.md) |
| Call supervisor | A service of its own in each cell | `SupervisorReplica`, `CallSupervisor`, `SupervisorDuty` | [Call supervisor](call-supervisor.md) |
| Jobs | Each cell's worker service | `JobHandlers`, `JobRunner`, `OutboxDispatcher`, `CallFinisher` | [Records and jobs](records-and-jobs.md) |
| Directory | Shared by every cell | `Directory`, `DirectoryReplica`, `RouteBindings` | [Cells, the directory and the edge](cells-and-edge.md) |
| Cell data | Each cell's Postgres, Redis and files | `CellDatabase`, the Redis ports, `RecordingStore` | [Records and jobs](records-and-jobs.md), [call supervisor](call-supervisor.md) |
| Key ring | Each cell | `KeyRing`, `CredentialHealth`, `KeyRingAdmin` | [Cells, the directory and the edge](cells-and-edge.md) |

The agent core isn't a part of its own. `AgentCore` is the receptionist's rules, words and tools, a library that call setup, the tool server and the supervisor share ([tool server](tool-server.md#know-the-agent-cores-share)).

The vocabulary every page uses, such as `CallId`, `Result` and `CredentialRef`, is in [the foundations](foundations.md).

## Follow the layers

The package's folders are layered. Each imports only from the layers above it, which the folder graph below shows has no cycle.

| Layer | Folders | What they hold |
| --- | --- | --- |
| 1. Kernel | `kernel/` | Building blocks that know nothing of calls |
| 2. Model | `model/` | The platform's vocabulary, as plain data |
| 3. Ports | `credentials/`, `directory/`, `voice/`, `telephony/`, `storage/`, `coordination/`, `jobs/`, `agent/` | What the parts need from providers, Postgres, Redis, files, queues and the receptionist |
| 4. Parts | `call-setup/`, `tool-server/`, `supervisor/`, `records/`, `edge/` | The parts' own interfaces |
| 5. Cell | `cell/` | The ports a cell provides, and the factories that compose the parts into services |

```mermaid
flowchart BT
  model[model] --> kernel[kernel]
  credentials[credentials] --> model
  directory[directory] --> model
  voice[voice] --> model
  telephony[telephony] --> model
  jobs[jobs] --> model
  records[records] --> model
  storage[storage] --> jobs
  coordination[coordination] --> voice
  agent[agent] --> storage
  agent --> coordination
  callsetup[call-setup] --> voice
  toolserver[tool-server] --> credentials
  supervisor[supervisor] --> agent
  edge[edge] --> directory
  cell[cell] --> callsetup
  cell --> toolserver
  cell --> supervisor
  cell --> edge
```

An arrow means "imports from". Arrows to `kernel` and `model` from layers 3 to 5 are left out.

## See how the parts compose

Every part is made by a factory that takes what it uses as one object and returns the part's interface, such as `CreateCallSetup = (deps: CallSetupDeps) => CallSetup`. A `…Deps` type is a `Pick` of the cell's ports (`CellPorts`) plus, inside one service, the other parts it uses. Reading it tells you everything the part can reach. `src/cell/composition.ts` holds every factory, and `PartFactories` lists them for a composition root.

```mermaid
flowchart LR
  subgraph engines[Voice engines]
    E[GPT-Live, Realtime, ElevenLabs]
  end
  subgraph edgebox[Call edge]
    EDGE[CallEdge]
  end
  subgraph admin[Admin service]
    CS[CallSetup] --> CP[CallPlanner]
    CS --> F1[CallFinisher]
    TS[ToolServer] --> TI[ToolInvoker]
  end
  subgraph sup[Supervisor service]
    SR[SupervisorReplica] --> SV[CallSupervisor]
    SV --> D[SupervisorDuties]
    SV --> F2[CallFinisher]
  end
  subgraph worker[Worker service]
    OD[OutboxDispatcher]
    JR[JobRunner] --> JH[JobHandlers]
  end
  subgraph data[Cell data]
    PG[(Postgres)]
    RD[(Redis)]
  end
  E -- webhooks --> EDGE --> CS
  E -- webhooks --> CS
  E -- tool calls --> TS
  SV -- sideband --> E
  CP --> PG
  TI --> PG
  CS -- offer the call --> RD
  TI -- commands --> RD
  SR -- leases, state --> RD
  F1 --> PG
  F2 --> PG
  OD --> PG
  OD --> RD
  JR --> RD
```

Parts in different services never call each other. They meet only in Postgres and Redis, through ports:

| From | To | Through |
| --- | --- | --- |
| Call setup | The supervisors | `CallStateStore.create` writes the call's first state; `CallRoster.offer` puts the call in `calls:unheld` once an engine has taken it |
| A tool | The call's holder | `LiveCallCommands.send` adds to `call:<id>:commands`; the holder reads it through `CommandInbox` and replies |
| The holder | The tool server | `PinMarks.mark` sets the PIN mark that PIN-protected tools check |
| Whoever finishes a call | The tool server | `CallRevocations.revoke` sets `call:<id>:ended`, which ends the call's token |
| Whoever finishes a call | The worker | `Outbox.add`, committed with the call's record; `OutboxDispatcher` queues the jobs |
| The directory | The edge | `DirectorySync` copies route tokens into the edge's `DirectoryReplica` |

### The rules the build checks

`test/composition.check.ts` plays each service's composition root with declared ports, so the build fails when the parts stop fitting together. It also states these rules as types, each of which fails to compile if a change breaks it:

- The tool server reaches the live call only through the command stream: its dependencies have no voice provider and no lease.
- The supervisor answers nothing: it gets the agent core's words, not its tools.
- Planning a call is the same for every engine: the planner gets capabilities, never a provider.
- Call setup touches the database only through the planner and the finisher.
- Jobs run after the call and can't steer a live one.
- The edge holds no key, no database and no call state: only its copy of the route tokens.

`JobHandlers` and `SupervisorDuties` are mapped types, so a job kind without a handler, or a duty without an implementation, also fails to compile.

## Follow a call through the interfaces

A GPT-Live phone call, from the INVITE to the jobs after it:

```mermaid
sequenceDiagram
  autonumber
  participant T as Carrier trunk
  participant E as GPT-Live
  participant CS as Call setup
  participant R as Redis
  participant SV as Supervisor
  participant TS as Tool server
  participant P as Postgres
  participant W as Worker
  T->>E: INVITE over TLS, audio over SRTP
  E->>CS: webhook, through the edge and directly
  CS->>CS: EngineWebhooks.read, then CallPlanner.plan
  CS->>E: CallAnswering.answer, with the call token
  CS->>R: CallRoster.offer
  SV->>R: CallRoster.take, then LeaseStore.acquire
  SV->>E: SidebandConnector.attach
  E-->>SV: VoiceEvents: transcript, keypad, usage
  E->>TS: tools/call with the call token
  TS->>R: LiveCallCommands.send, to hang up
  R-->>SV: CommandInbox.next
  SV->>E: LiveCallControl.hangUp
  E-->>SV: ended
  SV->>P: CallFinisher.finish: the record and the outbox, in one transaction
  P-->>W: OutboxDispatcher queues the jobs
  W->>E: EngineRecords.recording, into RecordingStore
```

Steps 2 to 5 are [call setup](call-setup.md), 6 to 8 and 11 to 14 the [call supervisor](call-supervisor.md), 9 and 10 the [tool server](tool-server.md), and 15 and 16 [records and jobs](records-and-jobs.md).

## Know the conventions

- **Roles, not one big interface.** A voice provider is five small roles (`CallAnswering`, `LiveCallControl`, `SidebandConnector`, `EngineRecords`, plus the vendor's `EngineWebhooks`), and a carrier adapter five more. Each part depends only on the roles it uses.
- **Capabilities declared up front.** What an engine can do is data (`VoiceCapabilities`), so call setup fits a call to its engine before it starts. Roles an engine lacks are absent, and the compiler makes code handle that.
- **Credentials by reference.** Every adapter is built from a `CredentialRef`, never from variables read at boot, and cached by its version, so a saved key carries the next call without a restart. Secrets are `Secret` objects that print as `[secret]`.
- **Expected outcomes as values.** Methods whose callers must branch return a `Result` with a tagged failure, such as `at-limit`; they throw only on faults.
- **Nominal IDs.** Every ID has its own brand, so a `BusinessId` can't pass for a `CallId`.
- **Units in types.** `Seconds`, `Milliseconds` and `Instant` are distinct, and money is exact, in millionths.
- **At most once, by key.** Commands carry fixed IDs such as `greeting_1`, transcript turns are keyed by call and turn, jobs by ID, and call rows by the engine's call ID, so a replay or a second delivery changes nothing.
- **Fencing.** Every write the supervisor makes carries its lease, and is refused once another replica's epoch is higher.
- **A functional core.** The supervisor's duties are pure decisions over the call's state; the shell around them writes the state before it acts.
- **Runtime-neutral edges.** Requests arrive as `RawRequest`, with the exact bytes their signatures cover, and cancellation is an `AbortSignalLike`, so the same parts run on Node and the edge on Workers.

## Know what would change the interfaces

Of the design's ten open decisions, these would change the interfaces. The others, the direction, testing first, the first host and when to ask OpenAI for more calls, change none.

| Decision | If it goes the other way |
| --- | --- |
| 10. GPT-Live's tools | If client delegation over the sideband stays, `VoiceSession` gains tool requests and a tool result command, `ToolTransport` gains `session`, and the call's state must remember which requests were answered, which makes a hand-over harder |
| 8. When a business's own key fails | The pick, stop and tell, is `CredentialChoice`'s `failing` state and `PassReason`'s `credential-failing`. Letting a business opt in to our engine would add a fallback credential to `CredentialChoice` |
| 9. Cloudflare | Without the edge, `CallEdge`, `DirectoryReplica` and `DirectorySync` go, and engines point at cells directly. `RouteBindings` stays |
| 3. The first non-OpenAI engine | Phonic or Ultravox instead of ElevenLabs adds an `EngineId`, an `EngineFamily` and its capabilities, and no other change if it answers SIP itself |
| 4. When Telnyx comes | Another adapter behind `CarrierAdapter`, with no change to the interface. How Telnyx passes the dialled number to OpenAI is untested |
| 7. Businesses' own accounts | Every interface already takes a credential. What's left is `KeyRingAdmin` behind the dashboard's settings |

## Check it

```bash
pnpm --filter @lobbystack/call-platform typecheck
```

`pnpm typecheck`, which CI runs, includes it. The package is under the same 800-line file budget as the other packages.
