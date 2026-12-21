import { randomUUID } from "node:crypto";

import { createRedisConnection } from "@lobbystack/jobs";
import type Redis from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createTranslationLocks, translationLockKey } from "./translationLocks";

// The locks that let one job at a time translate a call or conversation,
// against a real Redis, as CI's database job runs it (REDIS_TEST_URL). Each
// copy of the worker has its own connection, as `first` and `second` do here.
const testUrl = process.env.REDIS_TEST_URL;
const prefix = `lobbystack:translation-lock-test:${randomUUID()}`;
const wait = async (ms: number) => await new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(Boolean(testUrl))("the translation locks in Redis", () => {
  let first: Redis;
  let second: Redis;
  const extra: Redis[] = [];

  beforeAll(() => {
    first = createRedisConnection({ url: testUrl!, prefix });
    second = createRedisConnection({ url: testUrl!, prefix });
  });

  afterEach(async () => {
    for (const connection of extra.splice(0)) connection.disconnect();
    const keys = await first.keys(`${prefix}:*`);
    if (keys.length) await first.del(...keys);
  });

  afterAll(async () => {
    await Promise.all([first.quit(), second.quit()]);
  });

  it("gives a conversation to one job at a time, whichever copy of the worker asks", async () => {
    const onFirst = createTranslationLocks(first, { prefix });
    const onSecond = createTranslationLocks(second, { prefix });
    const conversation = `conversation:${randomUUID()}`;

    const lock = await onFirst.take(conversation);
    expect(lock).not.toBeNull();
    // Taken: neither the other copy nor another job of the same copy gets it.
    expect(await onSecond.take(conversation)).toBeNull();
    expect(await onFirst.take(conversation)).toBeNull();
    // Another conversation is nobody's yet, and a call of the same id is another subject.
    const other = await onSecond.take(`conversation:${randomUUID()}`);
    const call = await onSecond.take(conversation.replace("conversation:", "call:"));
    expect(other).not.toBeNull();
    expect(call).not.toBeNull();

    await lock!.release();
    const next = await onSecond.take(conversation);
    expect(next).not.toBeNull();
    await Promise.all([next!.release(), other!.release(), call!.release()]);
    expect(await first.keys(`${prefix}:*`)).toEqual([]);
  });

  it("keeps a lock for as long as its job runs, however long the model takes", async () => {
    const holder = createTranslationLocks(first, { prefix, lifetimeMs: 800 });
    const waiting = createTranslationLocks(second, { prefix, lifetimeMs: 800 });
    const conversation = `conversation:${randomUUID()}`;

    const lock = await holder.take(conversation);
    expect(lock).not.toBeNull();
    // Three lifetimes on, the job still runs and still holds its conversation.
    for (let checks = 0; checks < 3; checks += 1) {
      await wait(800);
      expect(await waiting.take(conversation)).toBeNull();
    }
    await lock!.release();
    const next = await waiting.take(conversation);
    expect(next).not.toBeNull();
    await next!.release();
  });

  it("frees a lock whose job died with its copy of the worker, once its lifetime has run out", async () => {
    // The copy that dies has a connection of its own, which goes with it.
    const dying = createRedisConnection({ url: testUrl!, prefix });
    extra.push(dying);
    const conversation = `conversation:${randomUUID()}`;
    expect(await createTranslationLocks(dying, { prefix, lifetimeMs: 800 }).take(conversation)).not.toBeNull();
    dying.disconnect();

    const survivor = createTranslationLocks(second, { prefix, lifetimeMs: 800 });
    expect(await survivor.take(conversation)).toBeNull();
    await wait(1_100);
    const lock = await survivor.take(conversation);
    expect(lock).not.toBeNull();
    await lock!.release();
  });

  it("never frees or extends a lock another job took over after its own ran out", async () => {
    const stalled = createTranslationLocks(first, { prefix, lifetimeMs: 800 });
    const other = createTranslationLocks(second, { prefix, lifetimeMs: 800 });
    const conversation = `conversation:${randomUUID()}`;
    const old = await stalled.take(conversation);
    expect(old).not.toBeNull();
    // The first job stalled past its lock's lifetime, as Redis would have dropped it, and another job took the conversation.
    await first.del(translationLockKey(conversation, prefix));
    const taken = await other.take(conversation);
    expect(taken).not.toBeNull();

    // The stalled job's renewals, and its release when it ends, leave the other job's lock alone.
    await wait(400);
    await old!.release();
    expect(await stalled.take(conversation)).toBeNull();
    // It is still the other job's to release.
    await taken!.release();
    expect(await first.exists(translationLockKey(conversation, prefix))).toBe(0);
  });

  it("lets go of a lock held for longer than any translation takes", async () => {
    const hung = createTranslationLocks(first, { prefix, lifetimeMs: 800, maxHoldMs: 1_200 });
    const conversation = `conversation:${randomUUID()}`;
    const lock = await hung.take(conversation);
    expect(lock).not.toBeNull();
    // Past its first lifetime the lock still lives, renewed.
    await wait(1_000);
    expect(await second.exists(translationLockKey(conversation, prefix))).toBe(1);
    // Past the longest hold its renewals stop, and the lock runs out a lifetime later.
    await wait(1_300);
    expect(await second.exists(translationLockKey(conversation, prefix))).toBe(0);
    await lock!.release();
  });

  it("keeps each deployment's locks apart by its Redis prefix", async () => {
    const conversation = `conversation:${randomUUID()}`;
    const here = await createTranslationLocks(first, { prefix }).take(conversation);
    const elsewhere = await createTranslationLocks(second, { prefix: `${prefix}:other` }).take(conversation);
    expect(here).not.toBeNull();
    expect(elsewhere).not.toBeNull();
    expect(translationLockKey(conversation, prefix)).toBe(`${prefix}:translation-lock:${conversation}`);
    await Promise.all([here!.release(), elsewhere!.release()]);
  });
});
