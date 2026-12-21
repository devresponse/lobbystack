import { booleanSettingErrors, liveModelSettingErrors, textRepliesConcurrencyErrors, translationConcurrencyErrors } from "@lobbystack/shared";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Every setting the worker can't read, each named, so it refuses to start and
 * says why: a true/false setting whose value is neither, such as
 * SMTP_SECURE=ssl, used to read as off and say nothing (AUDIT-017), and
 * LIVE_MODEL and the slots of the replies' and the translations' queues
 * (AI_TEXT_REPLIES_CONCURRENCY, AI_TRANSLATION_CONCURRENCY) are read the same way.
 */
export function workerSettingErrors(env: Environment): string[] {
  return [...booleanSettingErrors(env), ...liveModelSettingErrors(env), ...textRepliesConcurrencyErrors(env), ...translationConcurrencyErrors(env)];
}
