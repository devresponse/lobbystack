# Know the call platform's foundations

The first two layers of `packages/call-platform` are the building blocks and the vocabulary every other interface uses. Nothing in them knows about any provider, store or service. Back to [the call platform's interfaces](README.md).

## Know the building blocks

`src/kernel/` knows nothing of calls.

| Type | File | What it is for |
| --- | --- | --- |
| `Brand<Base, Name>` | `brand.ts` | A nominal type: a `string` or `number` the compiler keeps apart from others of the same shape. An adapter applies a brand once, where a value enters the platform |
| `Result<T, E>`, `Ok`, `Err`, `Failure` | `result.ts` | Expected outcomes as values. A method returns a `Result` when its caller must branch on the outcome, and throws only on faults. Every failure is tagged by `reason`, so a `switch` over it is checked for exhaustiveness |
| `Instant`, `Milliseconds`, `Seconds` | `time.ts` | Times and durations with their unit in their type: call limits and billing are in seconds, leases and timers in milliseconds |
| `Clock` | `time.ts` | The time, and waiting for it. Every part reads time from the clock it is given, so a test can run a 30-minute call in a millisecond |
| `AbortSignalLike` | `time.ts` | The part of the web standard `AbortSignal` the interfaces use, so the package needs no DOM or Node types. Every runtime's `AbortSignal` satisfies it |
| `RawRequest`, `RawResponse`, `HttpHandler` | `http.ts` | Requests as received, body unparsed, because webhook signatures cover the exact bytes. The edge, call setup and the tool server are each an `HttpHandler` that a thin adapter mounts on Node or a Worker |
| `JsonValue`, `JsonObject`, `JsonSchema` | `json.ts` | Data that crosses a process: tool inputs and outputs, job payloads, the call's state |
| `Money` | `money.ts` | Exact amounts in millionths of the currency's unit, since carrier prices have more decimals than cents |
| `Telemetry`, `TelemetryFields` | `telemetry.ts` | Logs, counters, measurements and spans behind one port. Fields never hold transcripts, phone numbers, tokens or keys |

## Know the vocabulary

`src/model/` is plain data, the same for every engine and carrier.

| Type | File | What it is for |
| --- | --- | --- |
| `CallId`, `EngineCallId`, `SipCallId`, `BusinessId`, `ReceptionistId` and the other IDs | `ids.ts` | Every ID has its own brand. `CallId` is ours, minted by call setup; `EngineCallId` is the engine's; `SipCallId` pairs GPT-Live's and Realtime's webhooks for the same INVITE |
| `CommandId` | `ids.ts` | A command's idempotency key. Duties use fixed ones such as `greeting_1`, `limit_warning` and `wrap_up_time`, so a command goes out at most once per call whichever replica runs the duty |
| `RouteToken` | `ids.ts` | The unguessable token in an engine webhook's address, which names the engine account, so the edge can route without a key |
| `IdSource` | `ids.ts` | Mints new IDs: time-ordered ones in production, predictable ones in tests |
| `E164`, `CallerNumber`, `SipUri`, `KeypadKey`, `TransferTarget` | `phone.ts` | Numbers, SIP addresses, the keypad and where a transfer goes |
| `RefusalStatus`, `FailoverStatus` | `phone.ts` | The SIP answers that steer a call between engines: 404, 486 and 603 stop the carrier, 503 makes it try the trunk's next address |
| `EngineId`, `EngineFamily`, `EngineOrder` | `engine.ts` | The engines (`gpt-live`, `openai-realtime`, `elevenlabs`), their vendors (`openai`, `elevenlabs`), and a number's order of engines |
| `VoiceCapabilities` | `engine.ts` | What an engine can do: its sideband, how it speaks first, its keypad, who hangs up and transfers, where its recording comes from, how it reaches tools, and its limits. See [voice engines](voice-engine.md#know-what-each-engine-can-do) |
| `ProviderKind`, `CarrierKind`, `CredentialOwner`, `CredentialVersion`, `CredentialRef` | `credential.ts` | A reference to a provider credential, the cell's or a business's own, without its secrets. It travels everywhere; the secrets stay in the key ring |
| `CallToken`, `CallTokenClaims` | `call-token.ts` | One call's permission to use its tools. See [the call token](call-setup.md#mint-the-call-token) |
| `ToolDescriptor`, `ToolOutcome`, `ToolErrorCode` | `tool.ts` | A tool as engines see it, described once for MCP and for webhooks, and what it returns: always a sentence the model can say |
| `Party`, `EndReason`, `EngineUsage`, `CallSpan`, `TranscriptTurn`, `EndOfCall`, `CallRecord` | `call.ts` | A call's conversation, usage and end, in the platform's terms. The business is billed by the call's length; `EngineUsage` is the engine's own count, for our costs |
| `Recording`, `RecordingFailure` | `recording.ts` | A recording as a stream of bytes, from the engine or the carrier's trunk |
