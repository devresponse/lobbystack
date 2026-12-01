# Call platform interfaces

Interfaces and types only, for reviewing the production call design before any of it is built. Nothing here is implemented, and nothing in the repository imports it.

It is a clean room: it imports no other package, extends no shared TypeScript config, and loads no runtime's types, so it can't lean on existing code, on Node, on Cloudflare Workers or on the DOM.

How the parts work and compose is in [the call platform's interfaces](../../docs/architecture/call-platform/README.md), one page per part.

## Find your way around

The folders are layered. Each imports only from the layers above it, never from one below.

| Layer | Folders | What they hold |
| --- | --- | --- |
| 1 | `src/kernel/` | Building blocks that know nothing of calls: brands, `Result`, time and cancellation, raw HTTP, JSON, money, telemetry |
| 2 | `src/model/` | The platform's vocabulary as plain data: IDs, phone numbers and SIP answers, engines and their capabilities, credential references, the call token, tools, a call's end |
| 3 | `src/credentials/`, `src/directory/`, `src/voice/`, `src/telephony/`, `src/storage/`, `src/coordination/`, `src/jobs/`, `src/agent/` | Ports: what the parts need from providers, Postgres, Redis, files, queues and the receptionist |
| 4 | `src/call-setup/`, `src/tool-server/`, `src/supervisor/`, `src/records/`, `src/edge/` | The parts |
| 5 | `src/cell/` | The ports a cell provides, and the factories that compose the parts into services |

`test/composition.check.ts` plays each service's composition root with declared ports, so the build fails if the parts stop fitting together or a part gains a dependency the design rules out.

## Check it

```bash
pnpm --filter @lobbystack/call-platform typecheck
```

`pnpm typecheck` runs it too, so CI checks every change.
