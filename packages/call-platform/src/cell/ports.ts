/**
 * The ports a cell provides to its parts.
 *
 * Each port is an adapter over one of the cell's own systems (Postgres,
 * Redis, files) or over a provider. A service's composition root builds them
 * once at start and hands each part only the ports its factory names, as
 * `composition.ts` sets out. Parts never build adapters themselves, so a
 * test hands them fakes and a cell on another host hands them other
 * adapters, with no change to the parts.
 *
 * @module
 */

import type { Telemetry } from '../kernel/telemetry.js';
import type { Clock } from '../kernel/time.js';
import type { CellId, IdSource } from '../model/ids.js';
import type { AgentCore } from '../agent/agent-core.js';
import type { CallStateStore, PinMarks, SeenEvents } from '../coordination/call-state.js';
import type { CommandInbox, LiveCallCommands } from '../coordination/commands.js';
import type { IncomingCalls } from '../coordination/incoming.js';
import type { LeaseStore } from '../coordination/lease.js';
import type { CallRoster } from '../coordination/roster.js';
import type { CallRevocations, CallTokenIssuer, CallTokenVerifier } from '../credentials/call-tokens.js';
import type { CredentialHealth, KeyRing } from '../credentials/key-ring.js';
import type { RouteBindings } from '../directory/directory.js';
import type { JobQueue } from '../jobs/jobs.js';
import type { BusinessAlerts } from '../records/alerts.js';
import type { Transcriber } from '../records/transcriber.js';
import type { CellDatabase, OutboxSource } from '../storage/database.js';
import type { RecordingStore } from '../storage/files.js';
import type { CarrierAdapterFactory } from '../telephony/carrier.js';
import type { CarrierRouteStore } from '../telephony/routes.js';
import type { ToolRateLimits } from '../tool-server/tool-server.js';
import type { VoiceProviderFactory } from '../voice/factory.js';

/** Every port of one cell, grouped by what backs it. */
export interface CellPorts {
  /** The cell these ports belong to. */
  readonly cell: CellId;

  // The basics.
  readonly clock: Clock;
  readonly ids: IdSource;
  readonly telemetry: Telemetry;

  // Postgres: the durable truth, always under row security.
  readonly database: CellDatabase;
  /** The outbox of every business, for the dispatcher only. */
  readonly outbox: OutboxSource;
  readonly carrierRoutes: CarrierRouteStore;
  /** The cell's own table of its route tokens. */
  readonly routeBindings: RouteBindings;

  // Files, on R2 or S3.
  readonly recordings: RecordingStore;

  // Credentials: encrypted in Postgres, versioned in Redis.
  readonly keyRing: KeyRing;
  readonly credentialHealth: CredentialHealth;
  readonly tokenIssuer: CallTokenIssuer;
  readonly tokenVerifier: CallTokenVerifier;

  // Redis: everything about live calls that must outlive a replica.
  readonly revocations: CallRevocations;
  readonly incoming: IncomingCalls;
  readonly leases: LeaseStore;
  readonly callState: CallStateStore;
  readonly seenEvents: SeenEvents;
  readonly pinMarks: PinMarks;
  readonly roster: CallRoster;
  readonly commands: LiveCallCommands;
  readonly inbox: CommandInbox;
  readonly rateLimits: ToolRateLimits;

  // Queues, on Redis.
  readonly jobs: JobQueue;

  // Providers, each built per credential.
  readonly voice: VoiceProviderFactory;
  readonly carriers: CarrierAdapterFactory;
  readonly transcriber: Transcriber;
  readonly alerts: BusinessAlerts;

  // The receptionist, a library every part shares.
  readonly agent: AgentCore;
}
