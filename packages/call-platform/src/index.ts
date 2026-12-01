/**
 * The call platform's interfaces, for review.
 *
 * Interfaces and types only, written from the production call design: SIP
 * straight to the voice engine, one seam per credential for engines and
 * carriers, one tool server for every engine, a listen-only sideband per
 * GPT-Live call held under a lease, and cells. Nothing implements or imports
 * them yet. See `docs/architecture/call-platform/` for how the parts compose.
 *
 * The folders are layered, and each imports only from the ones above it:
 *
 * 1. `kernel`: building blocks that know nothing of calls.
 * 2. `model`: the platform's vocabulary, as plain data.
 * 3. Ports: `credentials`, `directory`, `voice`, `telephony`, `storage`,
 *    `coordination`, `jobs`, `agent`, and the records' outside services.
 * 4. Parts: `call-setup`, `tool-server`, `supervisor`, `records`, `edge`.
 * 5. `cell`: the ports a cell provides, and the factories that compose the
 *    parts into services.
 *
 * @packageDocumentation
 */

export type * from './kernel/brand.js';
export type * from './kernel/result.js';
export type * from './kernel/time.js';
export type * from './kernel/http.js';
export type * from './kernel/json.js';
export type * from './kernel/money.js';
export type * from './kernel/telemetry.js';

export type * from './model/ids.js';
export type * from './model/phone.js';
export type * from './model/engine.js';
export type * from './model/credential.js';
export type * from './model/call-token.js';
export type * from './model/tool.js';
export type * from './model/call.js';
export type * from './model/recording.js';

export type * from './credentials/secrets.js';
export type * from './credentials/key-ring.js';
export type * from './credentials/call-tokens.js';
export type * from './directory/directory.js';
export type * from './voice/events.js';
export type * from './voice/session.js';
export type * from './voice/provider.js';
export type * from './voice/factory.js';
export type * from './telephony/routes.js';
export type * from './telephony/carrier.js';
export type * from './storage/database.js';
export type * from './storage/files.js';
export type * from './coordination/lease.js';
export type * from './coordination/call-state.js';
export type * from './coordination/commands.js';
export type * from './coordination/roster.js';
export type * from './coordination/incoming.js';
export type * from './jobs/jobs.js';
export type * from './agent/tools.js';
export type * from './agent/agent-core.js';
export type * from './records/finisher.js';
export type * from './records/transcriber.js';
export type * from './records/alerts.js';

export type * from './call-setup/call-setup.js';
export type * from './tool-server/tool-server.js';
export type * from './supervisor/duties.js';
export type * from './supervisor/supervisor.js';
export type * from './edge/edge.js';

export type * from './cell/ports.js';
export type * from './cell/composition.js';
