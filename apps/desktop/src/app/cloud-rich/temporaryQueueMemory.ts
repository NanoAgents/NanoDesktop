/**
 * The temporary queues this run keeps in memory: a queue whose storage
 * cannot be reached or used holds its session ids here for the rest of the
 * run (`desktopRichPort.ts`, `storageTemporaryQueue`).
 *
 * Memory holds the account's queue just as storage does, so the one
 * authority that erases the account's stored cloud values erases it too: the
 * host-verified cleanup of an explicit sign-out (`forgetCloudStorage`,
 * ADR-084) forgets what every queue of this run holds for that account's
 * locations. Nothing else forgets it: a sign-out whose owner the host cannot
 * name leaves it for the account's next entry in this run, as it leaves the
 * stored queue. This module imports nothing, so the sign-out's chunk gains
 * no other chunk.
 */

/** One queue's memory: the model's key (`{location}:{agent}`) to its session ids. */
export type TemporaryQueueMemory = Map<string, readonly string[]>;

const memories = new Set<TemporaryQueueMemory>();

/** The memory of one queue, known to the account's cleanup. */
export function temporaryQueueMemory(): TemporaryQueueMemory {
  const memory: TemporaryQueueMemory = new Map();
  memories.add(memory);
  return memory;
}

/**
 * Forgets, in every queue of this run, the ids kept for each location
 * `belongs` names (the location part of the model's key). Every other
 * location's ids stay.
 */
export function forgetTemporaryQueueMemory(belongs: (location: string) => boolean): void {
  for (const memory of memories) {
    for (const key of [...memory.keys()]) {
      const separator = key.lastIndexOf(':');
      if (separator > 0 && belongs(key.slice(0, separator))) memory.delete(key);
    }
  }
}
