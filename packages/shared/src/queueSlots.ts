// The worker's queues whose slots a setting names
// (docs/architecture/overview.md#know-the-worker-queues): the replies to
// texts, the translations, the call summaries and the survey answers each
// have a queue of their own, and one copy of the worker runs as many of each
// at once as its setting says.

type Environment = Readonly<Record<string, string | undefined>>;

/** A setting for a queue's slots: its variable, the number it means when unset, and the most it may be. */
export type QueueSlotsSetting = { name: string; fallback: number; max: number };

/**
 * A queue's slots as the worker reads them when it starts: a whole number from
 * 1 to the setting's most; unset or empty means its fallback. Throws on
 * anything else, naming the setting, so a mistake stops the worker rather
 * than read as another number.
 */
export function queueSlots(setting: QueueSlotsSetting, env: Environment): number {
  const raw = env[setting.name]?.trim();
  if (!raw) return setting.fallback;
  const value = Number(raw);
  if (/^\d+$/.test(raw) && value >= 1 && value <= setting.max) return value;
  throw new Error(`${setting.name} must be a whole number from 1 to ${setting.max}, or unset for ${setting.fallback}, not "${raw}".`);
}

/** What's wrong with a queue's slots setting, if anything, so the worker can refuse to start and say so. */
export function queueSlotsErrors(setting: QueueSlotsSetting, env: Environment): string[] {
  try {
    queueSlots(setting, env);
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

/**
 * How many call summaries one copy of the worker writes at once, on the
 * call-summaries queue that only they use, unless
 * AI_CALL_SUMMARIES_CONCURRENCY says otherwise. Each holds its slot while the
 * model writes the summary and translates the call beside it, mostly waiting
 * on the AI provider, so a slot costs little of the worker's processor.
 */
export const CALL_SUMMARIES_CONCURRENCY_DEFAULT = 8;

/**
 * The most AI_CALL_SUMMARIES_CONCURRENCY may be. A summary and the call's
 * translation go to the model side by side, so 50 summaries can be 100
 * requests in flight, and each one's reading and saving shares the worker's
 * database pool.
 */
export const CALL_SUMMARIES_CONCURRENCY_MAX = 50;

const CALL_SUMMARIES_SLOTS = { name: "AI_CALL_SUMMARIES_CONCURRENCY", fallback: CALL_SUMMARIES_CONCURRENCY_DEFAULT, max: CALL_SUMMARIES_CONCURRENCY_MAX };

/**
 * AI_CALL_SUMMARIES_CONCURRENCY, which the worker reads as it starts, as a
 * whole number from 1 to 50; unset or empty means 8. Throws on anything else,
 * naming the setting, so a mistake stops the worker rather than read as
 * another number.
 */
export function callSummariesConcurrency(env: Environment = process.env): number {
  return queueSlots(CALL_SUMMARIES_SLOTS, env);
}

/** What's wrong with AI_CALL_SUMMARIES_CONCURRENCY, if anything, so the worker can refuse to start and say so. */
export function callSummariesConcurrencyErrors(env: Environment): string[] {
  return queueSlotsErrors(CALL_SUMMARIES_SLOTS, env);
}

/**
 * How many survey calls' answers one copy of the worker reads at once, on the
 * survey-answers queue that only they use, unless
 * AI_SURVEY_ANSWERS_CONCURRENCY says otherwise. Each holds its slot while the
 * model reads the call, up to 45 s, mostly waiting on the AI provider.
 */
export const SURVEY_ANSWERS_CONCURRENCY_DEFAULT = 8;

/**
 * The most AI_SURVEY_ANSWERS_CONCURRENCY may be: 50 readings are 50 requests
 * in flight on the summaries' model, beside the summaries' own, and each
 * one's reading and saving shares the worker's database pool.
 */
export const SURVEY_ANSWERS_CONCURRENCY_MAX = 50;

const SURVEY_ANSWERS_SLOTS = { name: "AI_SURVEY_ANSWERS_CONCURRENCY", fallback: SURVEY_ANSWERS_CONCURRENCY_DEFAULT, max: SURVEY_ANSWERS_CONCURRENCY_MAX };

/**
 * AI_SURVEY_ANSWERS_CONCURRENCY, which the worker reads as it starts, as a
 * whole number from 1 to 50; unset or empty means 8. Throws on anything else,
 * naming the setting, so a mistake stops the worker rather than read as
 * another number.
 */
export function surveyAnswersConcurrency(env: Environment = process.env): number {
  return queueSlots(SURVEY_ANSWERS_SLOTS, env);
}

/** What's wrong with AI_SURVEY_ANSWERS_CONCURRENCY, if anything, so the worker can refuse to start and say so. */
export function surveyAnswersConcurrencyErrors(env: Environment): string[] {
  return queueSlotsErrors(SURVEY_ANSWERS_SLOTS, env);
}
