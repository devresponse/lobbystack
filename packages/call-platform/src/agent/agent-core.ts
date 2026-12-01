/**
 * The agent core: the receptionist's rules, words and tools, whatever the
 * engine.
 *
 * It is a library, not a service. Call setup asks it for a call's brief, the
 * tool server hosts its tools, and the supervisor takes its words for the
 * greeting, the time warning, the goodbye and PIN prompts. It knows nothing
 * of engines beyond the capabilities it is handed.
 *
 * @module
 */

import type { Seconds } from '../kernel/time.js';
import type { EngineId, VoiceCapabilities } from '../model/engine.js';
import type { ReceptionistId } from '../model/ids.js';
import type { CallerNumber } from '../model/phone.js';
import type { ToolDescriptor } from '../model/tool.js';
import type { BusinessTransaction } from '../storage/database.js';
import type { ToolRegistry } from './tools.js';

/** What the brief is for. */
export interface BriefRequest {
  /** The transaction call setup is planning the call in. */
  readonly tx: BusinessTransaction;
  readonly receptionist: ReceptionistId;
  readonly caller: CallerNumber;
  readonly engine: EngineId;
  readonly capabilities: VoiceCapabilities;
}

/** The receptionist's brief for one call, fitted to its engine. */
export interface CallBrief {
  readonly instructions: string;
  readonly greeting: string;
  /** A BCP 47 tag. */
  readonly language: string;
  /** The engine's own name or ID for the receptionist's voice on this engine. */
  readonly voice: string;
  /**
   * The tools for this call. PIN-protected tools are left out where the
   * engine's keypad digits reach the model, and the instructions say to
   * offer a call back instead.
   */
  readonly tools: readonly ToolDescriptor[];
}

/** Why the receptionist is saying goodbye. */
export type GoodbyeReason = 'time-limit' | 'silence' | 'out-of-minutes';

/**
 * The words the supervisor has the agent say, in one language. Each is an
 * instruction for the model, which says it in its own words and voice.
 */
export interface CallScript {
  /** Nudges an agent that hasn't greeted the caller yet. `attempt` counts from 1. */
  greetingNudge(attempt: number): string;
  /** Warns that the call is near its limit. */
  limitWarning(remaining: Seconds): string;
  /** Asks a silent caller whether they are still there. */
  silenceCheck(): string;
  goodbye(reason: GoodbyeReason): string;
  /** Asks for the keypad PIN. */
  pinPrompt(): string;
  /** Tells the agent how the PIN entry went, for the rest of the call. */
  pinOutcome(outcome: 'accepted' | 'wrong' | 'locked'): string;
}

/** The receptionist. */
export interface AgentCore {
  /** The brief for one call. */
  brief(request: BriefRequest): Promise<CallBrief>;
  /** The supervisor's words in a language, falling back to the business's default. */
  script(language: string): CallScript;
  /** Every tool, for the tool server. */
  readonly tools: ToolRegistry;
}
