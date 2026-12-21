// One translation at a time for each call or conversation
// (docs/features/translations.md#know-how-translations-keep-out-of-each-others-way).
// Each new message queues a conversation.translate job, and every such job
// translates whatever its conversation still has waiting. Two of them running
// side by side, on one copy of the worker or on two, read the same waiting
// messages, so the model translated those twice and the second save replaced
// the first. A job now locks its conversation before it reads, and unlocks it
// once it has saved; a job that finds the lock taken waits a moment and tries
// again, and then finds only what is still waiting.

import { randomUUID } from "node:crypto";

/** A lock a job holds on a call or conversation: released when its translations are saved, or when it failed. */
export type TranslationLock = { release(): Promise<void> };

/** The locks of every call and conversation, shared by all copies of the worker. */
export type TranslationLocks = {
  /**
   * Locks a call or conversation, named `call:<id>` or `conversation:<id>`,
   * for the job that translates it. Null while another job holds the lock.
   */
  take(subject: string): Promise<TranslationLock | null>;
};

/** What the locks need of Redis, which the worker's own connection has. */
export type TranslationLockStore = {
  set(key: string, value: string, mode: "PX", milliseconds: number, condition: "NX"): Promise<string | null>;
  /** Runs RENEW_TRANSLATION_LOCK or RELEASE_TRANSLATION_LOCK. */
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
};

/**
 * How long a lock lives without a renewal. The job that holds it renews it
 * three times in that time, so a job that died with its copy of the worker
 * frees its conversation this long after, and BullMQ gives the job to another
 * copy about as late.
 */
export const TRANSLATION_LOCK_MS = 30_000;

/**
 * The longest a job renews its lock for. Translating a conversation takes
 * seconds, so a job still at it after this hangs, and the next job goes ahead.
 */
export const TRANSLATION_LOCK_MAX_HOLD_MS = 10 * 60_000;

/** Extends the lock while ARGV[1] still holds it. Returns 0 once it ran out or another job holds it. KEYS[1] is the lock, ARGV[2] its lifetime in milliseconds. */
export const RENEW_TRANSLATION_LOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return 0`;

/** Deletes the lock only while ARGV[1] holds it, so a job never frees a lock another job took over. */
export const RELEASE_TRANSLATION_LOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;

/** The Redis key of a call's or conversation's lock, under the deployment's prefix like its queues. */
export function translationLockKey(subject: string, prefix: string = process.env.REDIS_PREFIX ?? "lobbystack"): string {
  return `${prefix}:translation-lock:${subject}`;
}

/**
 * The locks in Redis, which every copy of the worker reaches. A lock is a key
 * that holds its job's own token and runs out by itself: the job renews it
 * while it translates, and releases it when it ends.
 */
export function createTranslationLocks(store: TranslationLockStore, options: { prefix?: string; lifetimeMs?: number; maxHoldMs?: number } = {}): TranslationLocks {
  const lifetimeMs = options.lifetimeMs ?? TRANSLATION_LOCK_MS;
  const maxHoldMs = options.maxHoldMs ?? TRANSLATION_LOCK_MAX_HOLD_MS;
  return {
    take: async (subject) => {
      const key = translationLockKey(subject, options.prefix);
      const token = randomUUID();
      if (await store.set(key, token, "PX", lifetimeMs, "NX") !== "OK") return null;
      const takenAt = Date.now();
      const renewal = setInterval(() => {
        if (Date.now() - takenAt >= maxHoldMs) {
          clearInterval(renewal);
          return;
        }
        // A renewal that Redis can't take is tried again at the next one, while the lock still lives.
        void store.eval(RENEW_TRANSLATION_LOCK, 1, key, token, lifetimeMs).then((held) => {
          if (held === 0) clearInterval(renewal);
        }).catch(() => undefined);
      }, Math.max(10, Math.floor(lifetimeMs / 3)));
      // The timer never keeps a stopping worker alive.
      renewal.unref();
      return {
        release: async () => {
          clearInterval(renewal);
          await store.eval(RELEASE_TRANSLATION_LOCK, 1, key, token);
        },
      };
    },
  };
}
