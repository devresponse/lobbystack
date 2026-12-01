/**
 * A compile-time check that the parts compose, and that the architecture's
 * rules hold.
 *
 * Nothing here runs: `tsc` checks this file with the package, and no test
 * runner loads it. It plays each service's composition root, with every port
 * and factory declared rather than built. If a factory's dependencies stop
 * matching what a cell provides, or a part gains a dependency the design rules
 * out, this file stops compiling.
 *
 * A real composition root hands each factory only the ports its `…Deps` type
 * names. Spreading the whole cell here keeps the check short; the types still
 * limit what each part can see.
 */

import type {
  AdminRuntime,
  CallPlannerDeps,
  CallSetupDeps,
  CallSupervisorDeps,
  CellPorts,
  CellSettings,
  Directory,
  EdgeDeps,
  EdgeRuntime,
  JobHandlersDeps,
  PartFactories,
  SupervisorRuntime,
  ToolInvokerDeps,
  WorkerRuntime,
} from '../src/index.js';

declare const ports: CellPorts;
declare const settings: CellSettings;
declare const make: PartFactories;

// The admin service: call setup's webhooks and the tool server.

const finisher = make.callFinisher(ports);
const planner = make.callPlanner({ ...ports, toolServer: settings.toolServer });
const invoker = make.toolInvoker({ ...ports, tools: ports.agent.tools });

export const admin: AdminRuntime = {
  callSetup: make.callSetup({ ...ports, planner, finisher }),
  toolServer: make.toolServer({
    mcp: make.mcpEndpoint({ invoker, telemetry: ports.telemetry }),
    webhooks: make.webhookToolEndpoint({ invoker, telemetry: ports.telemetry }),
    maxBodyBytes: settings.maxToolBodyBytes,
    telemetry: ports.telemetry,
  }),
};

// The supervisor service: one replica holding calls under leases.

const supervisor = make.callSupervisor({
  ...ports,
  replica: settings.replica,
  duties: make.supervisorDuties(settings.supervisor),
  finisher,
  settings: settings.supervisor,
});

export const supervisorService: SupervisorRuntime = {
  replica: make.supervisorReplica({ ...ports, replica: settings.replica, supervisor, settings: settings.supervisor }),
};

// The worker service: jobs and the outbox.

const routes = make.routeReconciler(ports);

export const worker: WorkerRuntime = {
  jobs: make.jobRunner({
    handlers: make.jobHandlers({ ...ports, routes }),
    clock: ports.clock,
    telemetry: ports.telemetry,
  }),
  outbox: make.outboxDispatcher(ports),
};

// The edge: a Cloudflare Worker with its copy of the directory.

declare const edgeDeps: EdgeDeps;
declare const directory: Directory;

export const edge: EdgeRuntime = {
  edge: make.callEdge(edgeDeps),
  sync: make.directorySync({ directory, replica: edgeDeps.bindings, telemetry: edgeDeps.telemetry }),
};

// The architecture's rules, as types. Each line fails to compile if its rule breaks.

type Has<T, K extends PropertyKey> = K extends keyof T ? true : false;
type Not<B extends boolean> = B extends true ? false : true;
type Expect<B extends true> = B;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** The tool server reaches the live call only through the command stream: no engine, no lease. */
export type ToolServerCannotReachEngines = Expect<Not<Has<ToolInvokerDeps, 'voice'>>>;
export type ToolServerHoldsNoLease = Expect<Not<Has<ToolInvokerDeps, 'leases'>>>;

/** The supervisor answers nothing: it gets the agent core's words, not its tools. */
export type SupervisorRunsNoTools = Expect<Equal<keyof CallSupervisorDeps['agent'], 'script'>>;

/** Planning is the same for every engine: the planner gets capabilities, never a provider. */
export type PlannerIsEngineNeutral = Expect<Not<Has<CallPlannerDeps, 'voice'>>>;

/** Call setup touches the database only through the planner and the finisher. */
export type CallSetupHasNoDatabase = Expect<Not<Has<CallSetupDeps, 'database'>>>;

/** Jobs run after the call: they can't steer a live one. */
export type JobsCannotSteerCalls = Expect<Not<Has<JobHandlersDeps, 'commands' | 'leases' | 'inbox'>>>;

/** The edge holds no keys, no database and no call state: just its copy of the route tokens. */
export type EdgeHoldsNothingSecret = Expect<Equal<keyof EdgeDeps, 'bindings' | 'forwarder' | 'telemetry'>>;
