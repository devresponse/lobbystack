// The worker's queues whose slots a setting names
// (docs/architecture/overview.md#know-the-worker-queues): the replies to texts
// and the translations each have a queue of their own, and one copy of the
// worker runs as many of each at once as its setting says.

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
