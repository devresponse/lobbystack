# Understand call setup

Call setup is the step between an engine's webhook and our answer, while the caller hears ringing. It runs in each cell's admin service, keeps no state of its own, and plans every engine's calls with the same `CallPlanner`, so a business's rules live in one place. The target is an answer within a second of the webhook, so a fallback engine still has time while the call rings. The interfaces are in `packages/call-platform/src/call-setup/` and `src/credentials/call-tokens.ts`. Back to [the call platform's interfaces](README.md).

## Know the interfaces

| Interface | File | What it does | Used by |
| --- | --- | --- | --- |
| `CallSetup` | `call-setup/call-setup.ts` | The webhook endpoint, `POST /hooks/<route token>`, that the edge and the engines' direct webhooks reach | The admin service |
| `CallPlanner` | `call-setup/call-setup.ts` | `plan` turns a waiting call into a `CallPlan`; `replan` moves it to its twin on the other OpenAI engine; `answered` and `abandon` close it out | `CallSetup` |
| `CallPlan`, `Refusal`, `PassReason` | `call-setup/call-setup.ts` | Answer with an `AnswerPlan`, refuse with 404, 486 or 603, or pass the call on with 503 | `CallSetup` |
| `CallTokenIssuer` | `credentials/call-tokens.ts` | Mints a call's token | `CallPlanner` |
| `IncomingCalls` | `coordination/incoming.ts` | Remembers waiting calls for a minute, finds a call's twin by SIP Call-ID, and records which answer won | `CallSetup` |

`CallSetupDeps` gives call setup the route bindings, the key ring, credential health, the voice factory, `IncomingCalls`, the roster and the job queue, plus the planner and the finisher. It has no database of its own: it reaches Postgres only through those two, which the build checks.

## Follow a webhook

1. Resolve the route token in the path to the engine account and credential (`RouteBindings`), and check the signature with the vendor's `EngineWebhooks`. A bad signature gets 401.
2. For an incoming call, remember it in `IncomingCalls`, so its twin can be found, and plan it.
3. Answer, refuse or pass it through the engine's `CallAnswering`, and return the reply the provider gives for the engine's webhook.
4. Once an engine has taken a call that needs a supervisor, `CallRoster.offer` it to the cell's supervisors.
5. For an engine's end-of-call webhook, hand the `EndOfCall` to the `CallFinisher`. For a recording webhook, queue its download.

Each event reaches the cell twice, through the edge and directly, so one failed path loses no call. The call row is keyed by the engine's call ID, so the second delivery finds the first one's plan, and `IncomingCalls.settle` keeps the first outcome. At the engine, the first accept wins, and the second gets `gone`, which is fine.

## Plan a call

`CallPlanner.plan` runs one database transaction as the business:

1. Find the business: the dialled number gives the business and receptionist (`NumberDirectory`, as the routing role), and the number must belong to a business on the credential the webhook came in on. Otherwise refuse with 404.
2. Refuse when the business's rules say so: 404 when it isn't taking calls, 603 for a blocked caller, 486 when it is out of minutes.
3. Reserve the first stretch of minutes (`MinuteLedger.reserve`).
4. Fit the call to the engine's capabilities: on an engine whose keypad digits reach the model, PIN-protected tools are left out and the receptionist offers a call back.
5. Build the plan from the agent core's `CallBrief`, and mint the call token.
6. Write the call row with its engine and credential, and the call's first state in Redis (`CallStateStore.create`).

The planner gets the engine's capabilities, never its provider, so planning is the same for every engine. The build checks that too.

## Fail over between engines

- When GPT-Live answers `at-limit` or `unavailable`, call setup looks up the call's Realtime twin with `IncomingCalls.twin`, `replan`s the call for it, keeping its call ID and reservation with a token naming the new engine, and answers the twin.
- When neither OpenAI engine takes the call, call setup refuses it with 503 and `abandon`s the plan, freeing its minutes, and the carrier tries the trunk's next address, such as ElevenLabs ([telephony](telephony.md#know-what-makes-the-carrier-try-the-next-engine)).
- `bad-request` and `too-large` mean our own request is wrong: call setup alerts and passes the call on with 503.
- `bad-key` goes to `CredentialHealth.refused`. A business's own credential is then marked failing, its owners are told once, and its calls are passed on with `credential-failing` until it is fixed. It is never swapped for the cell's (open decision 8).

How long OpenAI keeps a call waiting for an accept, and whether a twin nobody answers needs an explicit reject, are phase 1 measurements.

## Mint the call token

Every tool request carries one call token, minted by the planner for one call.

- **Format.** A JWT signed with HMAC-SHA256 under one of the cell's keys, about 400 bytes. Two keys are live at a time, named by the token's `kid`, so a key can rotate without breaking a call in progress (`CallTokenKeys`).
- **Claims.** The cell, business, receptionist, call and engine, the tools the call may use, when it was issued and when it expires (`CallTokenClaims`).
- **Lifetime.** The call's time limit plus 5 minutes, so a slow last tool call still works. Finishing the call revokes it at once (`CallRevocations`).
- **Where it travels.** On GPT-Live and Realtime, in the MCP tool's `authorization` field in the accept, which OpenAI sends to `/mcp` as the `Authorization` header and leaves out of the session data it returns. On ElevenLabs, in the `secret__call_token` dynamic variable, which reaches only the webhook tools' `Authorization` header, never the model.

It is signed rather than stored so the tool server can trust it without a lookup, and narrow and short-lived because it passes through a provider's systems: a leaked token opens one business's allowed tools on one call, and only until that call ends.
