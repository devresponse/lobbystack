# Understand the tool server

The tool server serves the receptionist's tools to every engine: at `/mcp`, over MCP's Streamable HTTP, for GPT-Live and Realtime, and at `/tools/<name>` as plain HTTPS webhooks, for ElevenLabs, which turns MCP off under Zero Retention Mode and HIPAA. It runs in each cell, inside the admin service at first, and keeps no state: every request carries the call token, so any replica answers any tool call. The interfaces are in `packages/call-platform/src/tool-server/` and `src/agent/`. Back to [the call platform's interfaces](README.md).

## Know the interfaces

| Interface | File | What it does | Used by |
| --- | --- | --- | --- |
| `ToolServer` | `tool-server/tool-server.ts` | Routes `/mcp` and `/tools/<name>`, behind a body size limit | The admin service |
| `McpEndpoint` | `tool-server/tool-server.ts` | Answers MCP's `initialize`, `tools/list` and `tools/call`, with no MCP sessions, so any replica answers each request | `ToolServer` |
| `WebhookToolEndpoint` | `tool-server/tool-server.ts` | One HTTPS webhook per tool, with the tool's input as the JSON body | `ToolServer` |
| `ToolInvoker` | `tool-server/tool-server.ts` | The core both endpoints share: `list` the tools a token allows, `invoke` one | Both endpoints |
| `ToolRateLimits` | `tool-server/tool-server.ts` | Tool requests allowed per call, in Redis | `ToolInvoker` |
| `CallTokenVerifier`, `CallRevocations` | `credentials/call-tokens.ts` | Check a token's signature, expiry, cell and tool list with no database read; check revocation with one Redis read | `ToolInvoker` |
| `PinMarks` | `coordination/call-state.ts` | The call's PIN mark, set by the holder when the caller entered the PIN | `ToolInvoker`, for PIN-protected tools |
| `ToolRegistry`, `RegisteredTool` | `agent/tools.ts` | The receptionist's tools, each with its `ToolDescriptor` and `run` | `ToolInvoker` |
| `ToolContext`, `LiveCallHandle` | `agent/tools.ts` | What one tool run gets: the token's claims, a transaction as the business, the live call, the clock, IDs, telemetry and a signal | Each tool |

## Follow one tool call

`ToolInvoker.invoke`:

1. Checks the token's signature, expiry, cell and tool list, with no database read.
2. Checks the call's revocation mark: one Redis read. A finished call's token stops working at once.
3. Takes one request from the call's rate limit.
4. For a PIN-protected tool, checks the call's PIN mark: one Redis read.
5. Opens a transaction as the token's business, so row security limits every query to it, and runs the tool, which the tool's timeout aborts.
6. Records the tool's time and outcome with the call's IDs, never its input or output.

It always resolves with a `ToolOutcome` whose `text` the model can say, so a failed tool call never ends the call: the receptionist says it can't check that now.

## Act on the live call

A tool that hangs up, transfers or asks for a PIN has no engine to call: its `ToolInvokerDeps` hold no voice provider and no lease, which the build checks. It uses its `LiveCallHandle`, which is bound to the token's call, so a tool can't reach any other. The handle adds a `LiveCallCommand` to the call's command stream and waits a few seconds for the holder's `CommandReply` ([call supervisor](call-supervisor.md#carry-out-the-tools-commands)). A hang-up or transfer asked for while no replica holds the call waits in the stream for the next holder; the tool hears `no-reply` and the receptionist says it is working on it.

## Know the agent core's share

The agent core is a library the parts share, through `AgentCore`:

| Member | Who uses it | What for |
| --- | --- | --- |
| `brief` | The call planner | The receptionist's instructions, greeting, language, voice and tools for one call, fitted to the engine's capabilities |
| `tools` | The tool server | Every tool, as a `ToolRegistry` |
| `script` | The supervisor | The words it has the agent say: greeting nudges, the time warning, the silence check, goodbyes, PIN prompts and outcomes |

Each part's `…Deps` type picks only its member: the supervisor gets `script` and nothing else, so it can't run a tool.

## Know the tool server's choices

| Choice | For | Against |
| --- | --- | --- |
| One tool server for every engine | Tools are written once; an engine adapter only points the engine at them | On GPT-Live a model step sits between the question and the tool, about a second more than today by estimate; phase 1 measures it |
| No state, a token on every request | Any replica answers any tool call, and replicas deploy and scale freely | It is a public endpoint, with the token, size and rate checks of any public API |
| MCP and webhooks over one invoker | One place for checks, timeouts and metrics | Two protocols to keep in step |
| Commands through a stream, not engine calls | Tools can't reach an engine, and a command survives a hand-over | A hang-up or transfer waits for the holder, a few milliseconds normally |
