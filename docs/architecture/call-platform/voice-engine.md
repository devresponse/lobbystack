# Understand the voice engine interface

A `VoiceProvider` is one voice engine reached with one credential. Above it, call setup, the call supervisor and the record job work in the platform's terms and never learn which engine runs a call. Below it, each adapter speaks its engine's API. The interfaces are in `packages/call-platform/src/voice/`. Back to [the call platform's interfaces](README.md).

## Know the interfaces

| Interface | File | What it does | Used by |
| --- | --- | --- | --- |
| `VoiceProvider` | `provider.ts` | One engine on one credential: its capabilities and its roles | Call setup, the supervisor, the record job |
| `EngineWebhooks` | `provider.ts` | Checks a vendor account's webhook signature, then reads it into an `EngineWebhook`: an incoming call, a call's end, a recording ready, or an event we ignore | Call setup |
| `CallAnswering` | `provider.ts` | Sends our `AnswerPlan`, or a refusal with a SIP status, in the engine's format, and returns the reply for the engine's webhook | Call setup |
| `LiveCallControl` | `provider.ts` | Hangs up and transfers by our API, on engines that let us | The supervisor |
| `SidebandConnector` | `provider.ts` | Attaches a sideband to a live call | The supervisor |
| `VoiceSession` | `session.ts` | One attached sideband: its stream of `VoiceEvent`s, `send` for `VoiceCommand`s, and `detach`, which leaves the call running | The supervisor |
| `EngineRecords` | `provider.ts` | Downloads the call's recording after the call | The record job |
| `SpeechDetector` | `session.ts` | Tells speech from silence in the audio a GPT-Live sideband copies to us, inside the adapter | Voice adapters |
| `VoiceProviderFactory` | `factory.ts` | Builds providers per engine and credential, cached by the credential's version, and webhook readers per vendor account | Call setup, the supervisor, the record job |

The provider is split into roles so each part depends only on what it uses: call setup answers calls but never attaches a sideband, and the supervisor steers calls but never answers one. `control` and `sideband` are absent on engines without them, so the compiler makes code handle those engines.

## Know the data that crosses the seam

| Type | What it carries |
| --- | --- |
| `IncomingCall` | A call waiting for our answer: the engine, its call ID, the SIP Call-ID that pairs GPT-Live's and Realtime's webhooks, the caller, the dialled number and the credential the webhook came in on |
| `AnswerPlan` | What the engine is told: the call ID, business and receptionist, instructions, greeting, language, voice, tools, the tool server's address, the call token and the time limit |
| `AnswerFailure` | Why the engine didn't take our answer: `at-limit` or `unavailable` (try the next engine), `gone` (fine: the first accept wins), `too-large` or `bad-request` (our bug: alert and pass the call on), `bad-key` (report the credential) |
| `VoiceEvent` | What happens on the live call: `started`, `transcript` text per turn, `keypad` presses, `usage`, `ended`, and `speech`, which says who is speaking now |
| `VoiceCommand` | `instruct` adds to the agent's instructions for the rest of the call; `speak` makes it say something now. Both carry a `CommandId` |

Events the engine sent keep their IDs when a sideband is attached again and the engine replays the last seconds, so a new holder skips the ones in the seen set. `speech` events are derived by the adapter rather than sent by the engine, so they have no ID: after a hand-over, speech detection simply starts again. The audio itself never crosses the seam.

## Know what each engine can do

`VoiceCapabilities` declares these, and the contract tests check each declaration against recorded calls.

| Capability | GPT-Live | OpenAI Realtime | ElevenLabs |
| --- | --- | --- | --- |
| `sideband` | `required`: the only source of the transcript, keypad presses, billed time and the end | `optional`: the transcript and speaking first | `none` below Enterprise |
| `speaksFirst` | `on-accept`, nudged with `speak` if it waits | `on-command`: `speak` as soon as the sideband opens | `first-message` |
| `keypad` | `events`: `transport.dtmf.received` | `events`: `input_audio_buffer.dtmf_event_received` | `to-model`, so no keypad PINs |
| `callControl` | `our-api`: hang-up and refer by REST | `our-api` | `engine-tools`: its own `end_call` and `transfer_to_number` |
| `recording` | `engine-download` after the call | `carrier`: the trunk's | `engine-webhook` |
| `toolTransports` | `mcp`, through Responses delegation | `mcp` | `webhook`, since ElevenLabs turns MCP off under Zero Retention Mode and HIPAA |

`speak` and `instruct` map to `session.instructions.append` on GPT-Live, and to `response.create` and `session.update` on Realtime.

## Follow one call through a provider

1. **Start.** Call setup gets the vendor account's `EngineWebhooks` from the factory, since GPT-Live and Realtime share one webhook, and reads the webhook. For an `incoming-call`, it plans the call and gets the engine's provider to `answer` or `refuse` it. The provider sends GPT-Live's or Realtime's accept by REST and returns a plain 200, or returns ElevenLabs' configuration as the webhook's reply.
2. **Live.** On engines with a sideband, a supervisor `attach`es one, reads its `events` and `send`s commands, and uses `LiveCallControl` to hang up or transfer. `detach` closes the connection without ending the call, so another replica can attach.
3. **End.** The supervisor turns the `ended` event into an `EndOfCall`; on ElevenLabs, the post-call webhook arrives as `call-ended`. Either way the [finisher](records-and-jobs.md) records it, and the record job downloads the recording through `EngineRecords`, or from the carrier's trunk when the engine keeps none.

## Know the failover between engines

- Each number has an engine order: GPT-Live, then Realtime, then ElevenLabs by default.
- Inside OpenAI the order is call setup's. When GPT-Live's answer fails with `at-limit` or `unavailable`, call setup moves the call to its Realtime twin, matched by SIP Call-ID ([call setup](call-setup.md#fail-over-between-engines)).
- Between vendors the order is the trunk's. Call setup refuses with 503, and the carrier tries the trunk's next address ([telephony](telephony.md#know-what-makes-the-carrier-try-the-next-engine)).

## Know the seam's choices

| Choice | For | Against |
| --- | --- | --- |
| Our own events and commands, not each engine's | The supervisor and agent core are the same for every engine | An engine-only feature needs a capability and a way around the seam |
| Capabilities declared by each provider | A feature such as PINs picks its engine before the call | A declaration can drift from the engine; the contract tests check it |
| Roles instead of one interface | Each part sees only what it uses, and missing roles are compile-time facts | More names to learn |
| A provider per credential, cached by version | A business's own key, and a new key, work on the next call without a restart | One Redis read per call for the version |
| Speech derived inside the adapter | About 128 KB a second of audio per call stays inside the adapter | The adapter carries a speech detector |
