# Understand cells, the key ring, the directory and the edge

A cell is a full stack, with the admin, tool server, supervisors, jobs, Postgres, Redis and files, for a group of businesses, with its own provider accounts. A small shared directory records which cell holds each business, number and route token, and a call edge in front routes engines' webhooks to the right cell. This page covers the parts that make cells work and how a cell's services are composed. The interfaces are in `packages/call-platform/src/credentials/`, `src/directory/`, `src/edge/` and `src/cell/`. Back to [the call platform's interfaces](README.md).

## Know the key ring

| Interface | File | What it does |
| --- | --- | --- |
| `KeyRing` | `credentials/key-ring.ts` | `choose` gives the credential a business's calls use with a provider, its own or the cell's; `current` gives a credential at its current version, one Redis read; `reveal` decrypts its secrets, and refuses a stale version; `callTokenKeys` gives the call-token keys |
| `CredentialChoice` | `credentials/key-ring.ts` | `ready`, `failing` (a business's own credential its provider refused) or `missing` |
| `CredentialHealth` | `credentials/key-ring.ts` | Records refusals: a business's own credential is marked failing and its owners told, once per episode; a cell credential alerts the operators |
| `KeyRingAdmin` | `credentials/key-ring.ts` | Saves and removes a business's own credentials, rotates webhook secrets and call-token keys; every write raises the version |
| `Secret`, `WebhookSecrets`, `ProviderSecrets`, `RevealedCredential` | `credentials/secrets.ts` | Secrets that print as `[secret]`; two webhook secrets per credential for rotation; what each provider's credential holds |

Secrets are encrypted in Postgres, and a version number per credential sits in Redis. Adapter factories read the current version for each call and rebuild their adapter when it changed, so a newly saved key carries the next call on every replica without a restart. Only the key ring and the adapter about to call a provider ever see a secret's value. A failing business credential is never swapped for the cell's: its calls stop and its owners are told (open decision 8).

## Know the directory

| Interface | File | What it does |
| --- | --- | --- |
| `Directory` | `directory/directory.ts` | The shared source of truth: cells, which cell holds each business and number, what each route token names, and the changes since a cursor |
| `RouteBinding` | `directory/directory.ts` | What a route token names: one engine account (vendor and credential) and the cell that serves it |
| `RouteBindings` | `directory/directory.ts` | Resolves route tokens from local data only: the edge's copy, or a cell's own table |
| `DirectoryReplica` | `directory/directory.ts` | The edge's read-only copy, in Cloudflare D1 |

No call waits on the directory. The edge reads its copy and each cell its own bindings, so calls go on while the directory is down; only sign-ups and moves between cells wait.

## Know the edge

| Interface | File | What it does |
| --- | --- | --- |
| `CallEdge` | `edge/edge.ts` | The Worker's handler for `https://<edge>/hooks/<route token>`: finds the token's cell and forwards the request unchanged, signature and all; 404 for a token it doesn't know |
| `CellForwarder` | `edge/edge.ts` | Sends a request to the same path at a cell, or answers 502 when the cell can't be reached in time |
| `DirectorySync` | `edge/edge.ts` | Copies the directory's changes into the edge's copy, every minute and on a push |

The edge holds no keys and no call state; its `EdgeDeps` are its copy of the route tokens, a forwarder and telemetry, and the build checks that. OpenAI's second webhook goes straight to the cell, so an edge outage costs OpenAI calls nothing; ElevenLabs' calls depend on it.

## Compose a cell

`CellPorts` (`cell/ports.ts`) is every port of one cell, grouped by what backs it: the basics (clock, IDs, telemetry), Postgres, files, credentials, Redis, queues, providers and the agent core. A service's composition root builds the adapters once at start.

`cell/composition.ts` gives each part a factory, `(deps) => Part`, whose `…Deps` type picks exactly the ports it uses, plus the parts of its own service it uses:

| Factory | Its dependencies |
| --- | --- |
| `CreateCallPlanner` | The database, the token issuer, the call's state, the agent core's `brief`, the tool server's address, the clock, IDs and telemetry |
| `CreateCallFinisher` | The database, revocations, the roster, the call's state, the clock and telemetry |
| `CreateCallSetup` | Route bindings, the key ring, credential health, the voice factory, `IncomingCalls`, the roster and the job queue, plus the planner and the finisher |
| `CreateToolInvoker` | The token verifier, revocations, PIN marks, rate limits, the database and the command stream, plus the agent core's tools |
| `CreateMcpEndpoint`, `CreateWebhookToolEndpoint`, `CreateToolServer` | The invoker, and then both endpoints and a body size limit |
| `CreateSupervisorDuties` | The supervisor's settings |
| `CreateCallSupervisor` | Leases, the call's state, the seen set, PIN marks, the command inbox, the voice factory and the database, plus the replica's ID, the agent core's `script`, the duties, the finisher and the settings |
| `CreateSupervisorReplica` | Leases and the roster, plus the replica's ID, the supervisor and the settings |
| `CreateRouteReconciler` | The carrier factory and the routes table |
| `CreateJobHandlers` | The database, recordings, the voice and carrier factories, the routes table, the transcriber and alerts, plus the route reconciler |
| `CreateJobRunner`, `CreateOutboxDispatcher` | The handlers; the outbox and the job queue |
| `CreateCallEdge`, `CreateDirectorySync` | The edge's copy and a forwarder; the directory and the edge's copy |

The services each run some of the parts:

| Service | Runtime type | Parts |
| --- | --- | --- |
| Admin | `AdminRuntime` | Call setup, with the planner and the finisher; the tool server, with its endpoints and invoker |
| Supervisor | `SupervisorRuntime` | One replica, its supervisions, their duties, and the finisher |
| Worker | `WorkerRuntime` | The job runner with every handler, and the outbox dispatcher |
| Edge | `EdgeRuntime` | The edge's handler and its directory sync |

`test/composition.check.ts` composes all four from declared ports and factories, so the build fails when a factory needs something its service doesn't provide.

## Know the cell's choices

| Choice | For | Against |
| --- | --- | --- |
| Cells | No single database carries every business, an outage stops only one cell's businesses, and cells can differ by region and host | Every cell's database to migrate, back up and watch; features that span cells need the directory |
| A directory beside the cells, copied to the edge | No call waits on it | Moving a business between cells is a data migration |
| An edge with no keys | Cheap, near every caller, and nothing secret to lose | A second runtime, Workers, beside Node |
| A credential per adapter, versioned | Businesses' own accounts work like the cell's, with no restart on a new key | One Redis read per call for the version |
