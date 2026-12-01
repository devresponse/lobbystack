/**
 * How the parts compose into each other and into services.
 *
 * Every part is made by a factory that takes exactly what it uses, as one
 * object, and returns the part's interface. A factory's dependencies are
 * ports of the cell ({@link CellPorts}) and, inside one service, other parts.
 * Reading a `…Deps` type tells you everything a part can reach, and nothing
 * more is in scope for it: the tool server can't reach an engine, the edge
 * holds no key, the supervisor sees the agent core's words but not its
 * tools. `test/composition.check.ts` checks these rules at compile time.
 *
 * Parts in different services never call each other. They meet only in
 * Postgres and Redis, through ports: call setup offers a call on the roster
 * and the supervisor takes it; a tool adds a command to the call's stream and
 * the supervisor reads it; the finisher adds jobs to the outbox and the worker
 * runs them.
 *
 * These are types only: nothing here is implemented yet.
 *
 * @module
 */

import type { Telemetry } from '../kernel/telemetry.js';
import type { Clock } from '../kernel/time.js';
import type { ReplicaId } from '../model/ids.js';
import type { AgentCore } from '../agent/agent-core.js';
import type { ToolRegistry } from '../agent/tools.js';
import type { CallPlanner, CallSetup } from '../call-setup/call-setup.js';
import type { Directory, DirectoryReplica } from '../directory/directory.js';
import type { CallEdge, CellForwarder, DirectorySync } from '../edge/edge.js';
import type { JobHandlers, JobRunner, OutboxDispatcher } from '../jobs/jobs.js';
import type { CallFinisher } from '../records/finisher.js';
import type { SupervisorDuties } from '../supervisor/duties.js';
import type { CallSupervisor, SupervisorReplica, SupervisorSettings } from '../supervisor/supervisor.js';
import type { RouteReconciler } from '../telephony/routes.js';
import type { McpEndpoint, ToolInvoker, ToolServer, WebhookToolEndpoint } from '../tool-server/tool-server.js';
import type { ToolServerAddress } from '../voice/provider.js';
import type { CellPorts } from './ports.js';

// Call setup, in the admin service.

/** What the planner uses: the business's data, the agent core's brief, tokens and the call's first state. */
export type CallPlannerDeps = Pick<CellPorts, 'cell' | 'database' | 'tokenIssuer' | 'callState' | 'clock' | 'ids' | 'telemetry'> & {
  readonly agent: Pick<AgentCore, 'brief'>;
  /** The cell's tool server, which every plan points the engine at. */
  readonly toolServer: ToolServerAddress;
};
export type CreateCallPlanner = (deps: CallPlannerDeps) => CallPlanner;

/** What the finisher uses: the business's data, revocation, the roster and the call's state. */
export type CallFinisherDeps = Pick<CellPorts, 'database' | 'revocations' | 'roster' | 'callState' | 'clock' | 'telemetry'>;
export type CreateCallFinisher = (deps: CallFinisherDeps) => CallFinisher;

/**
 * What call setup uses. It reaches the database only through the planner
 * and the finisher.
 */
export type CallSetupDeps = Pick<
  CellPorts,
  'routeBindings' | 'keyRing' | 'credentialHealth' | 'voice' | 'incoming' | 'roster' | 'jobs' | 'clock' | 'ids' | 'telemetry'
> & {
  readonly planner: CallPlanner;
  readonly finisher: CallFinisher;
};
export type CreateCallSetup = (deps: CallSetupDeps) => CallSetup;

// The tool server, in the admin service at first.

/**
 * What the invoker uses. No voice provider and no lease: it reaches the live
 * call only through the command stream.
 */
export type ToolInvokerDeps = Pick<
  CellPorts,
  'tokenVerifier' | 'revocations' | 'pinMarks' | 'rateLimits' | 'database' | 'commands' | 'clock' | 'ids' | 'telemetry'
> & {
  readonly tools: ToolRegistry;
};
export type CreateToolInvoker = (deps: ToolInvokerDeps) => ToolInvoker;
export type CreateMcpEndpoint = (deps: { readonly invoker: ToolInvoker; readonly telemetry: Telemetry }) => McpEndpoint;
export type CreateWebhookToolEndpoint = (deps: { readonly invoker: ToolInvoker; readonly telemetry: Telemetry }) => WebhookToolEndpoint;
export type CreateToolServer = (deps: {
  readonly mcp: McpEndpoint;
  readonly webhooks: WebhookToolEndpoint;
  /** Requests with a bigger body are refused before they are read. */
  readonly maxBodyBytes: number;
  readonly telemetry: Telemetry;
}) => ToolServer;

// The call supervisor, its own service.

export type CreateSupervisorDuties = (settings: SupervisorSettings) => SupervisorDuties;

/**
 * What one supervision uses. The agent core's words but not its tools: the
 * supervisor answers nothing.
 */
export type CallSupervisorDeps = Pick<
  CellPorts,
  'leases' | 'callState' | 'seenEvents' | 'pinMarks' | 'inbox' | 'voice' | 'database' | 'clock' | 'telemetry'
> & {
  readonly replica: ReplicaId;
  readonly agent: Pick<AgentCore, 'script'>;
  readonly duties: SupervisorDuties;
  readonly finisher: CallFinisher;
  readonly settings: SupervisorSettings;
};
export type CreateCallSupervisor = (deps: CallSupervisorDeps) => CallSupervisor;

/** What the replica's loop uses: leases and the roster, to take, keep and sweep calls. */
export type SupervisorReplicaDeps = Pick<CellPorts, 'leases' | 'roster' | 'clock' | 'telemetry'> & {
  readonly replica: ReplicaId;
  readonly supervisor: CallSupervisor;
  readonly settings: SupervisorSettings;
};
export type CreateSupervisorReplica = (deps: SupervisorReplicaDeps) => SupervisorReplica;

// Jobs, in the worker service.

/** What the trunk check uses. */
export type RouteReconcilerDeps = Pick<CellPorts, 'carriers' | 'carrierRoutes' | 'clock' | 'telemetry'>;
export type CreateRouteReconciler = (deps: RouteReconcilerDeps) => RouteReconciler;

/** What the job handlers use, all kinds together. */
export type JobHandlersDeps = Pick<
  CellPorts,
  'database' | 'recordings' | 'voice' | 'carriers' | 'carrierRoutes' | 'transcriber' | 'alerts' | 'clock' | 'telemetry'
> & {
  readonly routes: RouteReconciler;
};
export type CreateJobHandlers = (deps: JobHandlersDeps) => JobHandlers;
export type CreateJobRunner = (deps: { readonly handlers: JobHandlers; readonly clock: Clock; readonly telemetry: Telemetry }) => JobRunner;
export type CreateOutboxDispatcher = (deps: Pick<CellPorts, 'outbox' | 'jobs' | 'clock' | 'telemetry'>) => OutboxDispatcher;

// The call edge, a Cloudflare Worker in front of the cells.

/** What the edge uses: its copy of the route tokens and a way to forward. No key, no database, no call state. */
export interface EdgeDeps {
  readonly bindings: DirectoryReplica;
  readonly forwarder: CellForwarder;
  readonly telemetry: Telemetry;
}
export type CreateCallEdge = (deps: EdgeDeps) => CallEdge;
export type CreateDirectorySync = (deps: {
  readonly directory: Directory;
  readonly replica: DirectoryReplica;
  readonly telemetry: Telemetry;
}) => DirectorySync;

// The services, and which parts each runs.

/** Settings a cell's services start with. */
export interface CellSettings {
  /** This process's replica ID. */
  readonly replica: ReplicaId;
  readonly toolServer: ToolServerAddress;
  readonly supervisor: SupervisorSettings;
  readonly maxToolBodyBytes: number;
}

/** The admin service: call setup's webhooks and the tool server, behind the cell's load balancer. */
export interface AdminRuntime {
  readonly callSetup: CallSetup;
  readonly toolServer: ToolServer;
}

/** The supervisor service: one replica, holding up to its cap of calls. */
export interface SupervisorRuntime {
  readonly replica: SupervisorReplica;
}

/** The worker service: jobs and the outbox. */
export interface WorkerRuntime {
  readonly jobs: JobRunner;
  readonly outbox: OutboxDispatcher;
}

/** The edge: the Worker's fetch handler, and its scheduled sync. */
export interface EdgeRuntime {
  readonly edge: CallEdge;
  readonly sync: DirectorySync;
}

/** Every factory, as one composition root would take them. */
export interface PartFactories {
  readonly callPlanner: CreateCallPlanner;
  readonly callFinisher: CreateCallFinisher;
  readonly callSetup: CreateCallSetup;
  readonly toolInvoker: CreateToolInvoker;
  readonly mcpEndpoint: CreateMcpEndpoint;
  readonly webhookToolEndpoint: CreateWebhookToolEndpoint;
  readonly toolServer: CreateToolServer;
  readonly supervisorDuties: CreateSupervisorDuties;
  readonly callSupervisor: CreateCallSupervisor;
  readonly supervisorReplica: CreateSupervisorReplica;
  readonly routeReconciler: CreateRouteReconciler;
  readonly jobHandlers: CreateJobHandlers;
  readonly jobRunner: CreateJobRunner;
  readonly outboxDispatcher: CreateOutboxDispatcher;
  readonly callEdge: CreateCallEdge;
  readonly directorySync: CreateDirectorySync;
}
