# Understand the telephony interface

A `CarrierAdapter` is one carrier account: the cell's account or subaccount, or a business's own. The carrier rents the numbers, carries each call to the engine over a trunk, carries out the engines' transfers, and sends texts and verification codes. Only the trunk is on a call's path, and it is configuration rather than code: once a number points at the right trunk, the carrier and the engine do the rest, even while our servers are down. So nothing in this interface runs during a call. The interfaces are in `packages/call-platform/src/telephony/`. Back to [the call platform's interfaces](README.md).

## Know the interfaces

| Interface | File | What it does | Used by |
| --- | --- | --- | --- |
| `CarrierAdapter` | `carrier.ts` | One carrier account and its five roles | Jobs, the route check, number and text features |
| `CarrierNumbers` | `carrier.ts` | Searches, buys, finds and releases numbers, and points a number at a trunk | Number features, `RouteReconciler` |
| `CarrierTrunks` | `carrier.ts` | `ensureRoute` creates or corrects a trunk and is safe to repeat; `inspect` reads one back; `findCall`, `callPrice` and `recording` look up a call's leg after it ends | `RouteReconciler`, the record and price jobs |
| `CarrierTexts` | `carrier.ts` | Sends texts from the carrier that holds the sending number, and reads their price | Alerts and text features |
| `PhoneVerification` | `carrier.ts` | Sends and checks verification codes | Sign-up and phone checks |
| `CarrierWebhooks` | `carrier.ts` | Checks the carrier's webhook signatures with either of the account's two secrets | The carrier's text webhooks |
| `CarrierAdapterFactory` | `carrier.ts` | Builds adapters per credential, cached by its version | Every user above |
| `EngineRoute`, `RouteTarget`, `RouteRef` | `routes.ts` | What a trunk should look like: the cell, the carrier and engine credentials, and the origination addresses with their priority and weight; and the carrier's ID for the trunk | `CarrierRouteStore`, `RouteReconciler` |
| `CarrierRouteStore` | `routes.ts` | The cell's `carrier_routes` table: one route per carrier account, engine account and engine order, shared by every number that matches | `RouteReconciler`, jobs |
| `RouteReconciler` | `routes.ts` | `place` makes sure a number's trunk exists and points the number at it; `reconcile`, the daily job, puts back anything changed by hand | Number features, the `check-routes` job |

The adapter covers the ten operations today's Twilio code performs for numbers, trunks, prices, texts and codes, and adds `ensureRoute`, `inspect` and `recording` on trunks, `check` on verification and `verify` on webhooks. Telnyx is the second adapter behind the same interface.

## Know how a number reaches an engine

| Engine | Origination address | The dialled number reaches us in |
| --- | --- | --- |
| GPT-Live and Realtime, one address | `sip:proj_<project>@sip.api.openai.com;transport=tls` | The webhook's SIP headers: `Diversion`, `P-Called-Party-ID` or `To` |
| ElevenLabs | `sip:sip.rtc.elevenlabs.io;transport=tls` | The initiation webhook's `called_number` |
| OpenAI behind Telnyx | An FQDN connection to `sip.api.openai.com` on port 5061, with the number translated to the project | To test: Telnyx swaps the number for the project |

Every leg uses TLS for signalling and SRTP for audio. Routes are shared, so a cell on its own accounts needs two per carrier, OpenAI first and ElevenLabs first. Each business's own OpenAI project needs a route of its own, since the project is in the address; a Twilio account holds 100 trunks, so past that those businesses move to a new subaccount.

## Know what makes the carrier try the next engine

The carrier tries a trunk's origination addresses lowest priority first, sharing calls by weight among addresses of equal priority. Call setup's answers are chosen to mean something to it (`RefusalStatus` and `FailoverStatus`):

| Our answer | Meaning | What Twilio does |
| --- | --- | --- |
| The call is accepted | Answered | Connects it |
| 404 Not Found | A number we don't serve, or a business that isn't taking calls | Stops; the caller hears a failure |
| 486 Busy Here | The business is out of minutes | Stops; the caller hears busy |
| 603 Decline | A blocked caller | Stops |
| 503 Service Unavailable | Neither OpenAI engine can take the call, or the cell can't plan it | Tries the next address, such as ElevenLabs |

By Twilio's guide it moves on after a 5xx or no answer in about 4 seconds, and not after a 404, a 486 or any 6xx. Phase 1 tests that, and whether OpenAI passes our 503 to Twilio unchanged.

## Know the telephony interface's choices

| Choice | For | Against |
| --- | --- | --- |
| A carrier per number, not per business | Risk can be spread at any grain, and numbers port one at a time | A business can have numbers on two carriers |
| Trunks as data, set by `ensureRoute` | Cells and businesses' own accounts are set up the same way every time, and drift is found | It needs a key that may change trunks, a powerful key to protect |
| The engine order kept on the trunk | Failover across vendors works even while our servers are down | Changing an order is a carrier API call, and testing it needs real calls |
| Nothing on the call path | The interface can't add delay or fail a call in progress | Live failover for one number is impossible: while its carrier is down, it doesn't ring |
| One webhook check per carrier | Twilio's HMAC-SHA1 and Telnyx's Ed25519 sit behind one call | Two signature schemes to test and rotate |
