import type { ConversationTranslationResult, ConversationTranslator, TranslationTurn } from "@lobbystack/agent-core";
import type { JobEnvelope } from "@lobbystack/contracts";
import { loadCallTranslationInput, loadConversationTranslationInput, recordAiGenerationEvent, saveCallTranslations, saveMessageTranslations, type CallTurnTranslations, type DomainContext, type PendingCallTranslations, type PendingTranslation, type PendingTranslations } from "@lobbystack/domain";
import { isUuid } from "@lobbystack/shared";
import { logEvent } from "@lobbystack/telemetry/node";

import type { JobResult } from "./handlers";
import { businessIdOrThrow } from "./jobInput";
import type { TranslationLock, TranslationLocks } from "./translationLocks";

// Translated transcripts (docs/features/translations.md). A call's turns are
// translated beside its summary, in the summary's job, so the call's page and
// the team's emails have them as soon as the call is saved; a
// conversation.translate job translates whatever is still waiting: a call's
// turns the summary job couldn't finish, a chat's or text conversation's new
// messages, and what someone asked for with Translate. Each such job
// translates everything its call or conversation still has waiting, so only
// one runs at a time for each: the others wait for its lock (translationLocks.ts).

type Dependencies = {
  domain: DomainContext;
  conversationTranslator?: ConversationTranslator | undefined;
  /** One translation at a time for each call or conversation, on every copy of the worker. Without it, jobs don't wait for each other. */
  translationLocks?: TranslationLocks | undefined;
};

/** What the generation events of a translation are recorded under. */
export const TRANSLATION_OPERATION = "conversation.translation";
/** How long the summary job waits for a call's translation, which runs beside its summary. Turns left waiting go to a job of their own. */
export const AFTER_CALL_TRANSLATION_MS = 20_000;
/** How long one translation request may take in a job of its own, which nobody waits on. */
const JOB_REQUEST_TIMEOUT_MS = 60_000;
/** How long a job waits, each time, while another job translates its call or conversation: most translations take a second or two. */
export const TRANSLATION_LOCK_WAIT_MS = 1_000;

type Subject = { businessId: string; callId?: string | undefined; conversationId?: string | null | undefined };

function turn(row: PendingTranslation): TranslationTurn {
  return { id: row.id, speaker: row.speaker, text: row.text };
}

/**
 * Translates what's waiting and records each request's generation. A failure
 * is logged and recorded by its category alone, since a provider's error can
 * repeat what was said; what the other requests brought back still comes back.
 */
async function translateAndRecord(dependencies: Dependencies, translator: ConversationTranslator, pending: PendingTranslations, subject: Subject, options: { timeoutMs: number; abortSignal?: AbortSignal }): Promise<ConversationTranslationResult> {
  const startedAt = performance.now();
  let result: ConversationTranslationResult;
  try {
    result = await translator.translate({ turns: pending.turns.map(turn), context: pending.context.map(turn), targetLocale: pending.targetLocale, timeoutMs: options.timeoutMs, ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}) });
  } catch (error) {
    result = { turns: [], usage: [], failure: error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "generation_timeout" : "generation_failed" };
  }
  const ids = { ...(subject.callId ? { callId: subject.callId } : {}), ...(subject.conversationId ? { conversationId: subject.conversationId } : {}) };
  for (const usage of result.usage) {
    await recordAiGenerationEvent(dependencies.domain, { ...usage, businessId: subject.businessId, operation: TRANSLATION_OPERATION, ...ids }).catch(() => undefined);
  }
  if (result.failure) {
    logEvent("warn", "conversation.translation_failed", { businessId: subject.businessId, ...ids, error: result.failure });
    await recordAiGenerationEvent(dependencies.domain, { ...translator.modelId, businessId: subject.businessId, operation: TRANSLATION_OPERATION, ...ids, latencyMs: performance.now() - startedAt, isError: true, error: result.failure }).catch(() => undefined);
  }
  return result;
}

/** The translations that came back for a call's turns, each with the revision of the turn it translates. */
function callTurnTranslations(pending: PendingCallTranslations, result: ConversationTranslationResult): CallTurnTranslations {
  const revisions = new Map(pending.turns.map((row) => [row.id, row.revision ?? 0]));
  return { targetLocale: pending.targetLocale, turns: result.turns.flatMap((row) => revisions.has(row.id) ? [{ ...row, revision: revisions.get(row.id)! }] : []) };
}

/**
 * Translates a call's turns beside its summary, for the summary job to save
 * with it. Undefined without a translator or with nothing to translate;
 * translateLater when turns are left waiting, for a follow-up job. Never
 * throws: the call is saved whatever happens to its translation.
 */
export async function translateCallForSummary(dependencies: Dependencies, input: { businessId: string; callId: string }): Promise<{ translations?: CallTurnTranslations; translateLater?: true } | undefined> {
  const translator = dependencies.conversationTranslator;
  if (!translator) return undefined;
  try {
    const pending = await loadCallTranslationInput(dependencies.domain, { ...input, unlessFinalized: true });
    if (!pending) return undefined;
    const result = await translateAndRecord(dependencies, translator, pending, { ...input, conversationId: pending.conversationId }, { timeoutMs: AFTER_CALL_TRANSLATION_MS, abortSignal: AbortSignal.timeout(AFTER_CALL_TRANSLATION_MS) });
    const translations = callTurnTranslations(pending, result);
    return { ...(translations.turns.length ? { translations } : {}), ...(translations.turns.length < pending.turns.length ? { translateLater: true as const } : {}) };
  } catch {
    // Reading the call failed: the follow-up job reads it again.
    logEvent("warn", "conversation.translation_failed", { ...input, error: "load_failed" });
    return { translateLater: true };
  }
}

/**
 * conversation.translate: translates what is still waiting in a call or a
 * chat or text conversation, and saves what came back. A call's failure
 * throws after that, so the job tries again later. A conversation's doesn't:
 * its next message tries again, and Translate is offered meanwhile. While
 * another job translates the same call or conversation, this one waits for it
 * without spending a try, and then translates only what that job left.
 */
export async function runTranslationJob(dependencies: Dependencies, job: JobEnvelope): Promise<JobResult> {
  const businessId = businessIdOrThrow(job);
  const callId = isUuid(job.payload.callId) ? job.payload.callId : undefined;
  const conversationId = isUuid(job.payload.conversationId) ? job.payload.conversationId : undefined;
  const entityId = callId ?? conversationId;
  if (!entityId) return { status: "skipped" };
  const translator = dependencies.conversationTranslator;
  if (!translator) return { status: "skipped", entityId };
  const ids = callId ? { callId } : { conversationId: entityId };
  let lock: TranslationLock | null | undefined;
  try {
    lock = await dependencies.translationLocks?.take(callId ? `call:${callId}` : `conversation:${entityId}`);
  } catch {
    // The lock keeps the model from translating a message twice; without it the translation still has to happen.
    logEvent("warn", "conversation.translation_lock_unavailable", { businessId, ...ids });
  }
  if (lock === null) {
    logEvent("info", "conversation.translation_waiting", { businessId, ...ids });
    return { status: "deferred", entityId, retryAt: new Date(Date.now() + TRANSLATION_LOCK_WAIT_MS) };
  }
  try {
    return await translateWaiting(dependencies, translator, { businessId, callId, entityId });
  } finally {
    await lock?.release().catch(() => undefined);
  }
}

/** Translates and saves what a call or conversation has waiting, for the job that holds its lock. */
async function translateWaiting(dependencies: Dependencies, translator: ConversationTranslator, input: { businessId: string; callId: string | undefined; entityId: string }): Promise<JobResult> {
  const { businessId, callId, entityId } = input;
  if (callId) {
    const pending = await loadCallTranslationInput(dependencies.domain, { businessId, callId });
    if (!pending) return { status: "skipped", entityId };
    const result = await translateAndRecord(dependencies, translator, pending, { businessId, callId, conversationId: pending.conversationId }, { timeoutMs: JOB_REQUEST_TIMEOUT_MS });
    const translations = callTurnTranslations(pending, result);
    if (translations.turns.length) await saveCallTranslations(dependencies.domain, { businessId, callId, ...translations });
    // Only the category: the provider's error can repeat what was said.
    if (result.failure) throw new Error(`The call's translation failed (${result.failure}).`);
    return { status: "completed", entityId };
  }
  const pending = await loadConversationTranslationInput(dependencies.domain, { businessId, conversationId: entityId });
  if (!pending) return { status: "skipped", entityId };
  const result = await translateAndRecord(dependencies, translator, pending, { businessId, conversationId: entityId }, { timeoutMs: JOB_REQUEST_TIMEOUT_MS });
  if (result.turns.length) await saveMessageTranslations(dependencies.domain, { businessId, conversationId: entityId, targetLocale: pending.targetLocale, turns: result.turns });
  return { status: result.turns.length ? "completed" : "skipped", entityId };
}
