import "server-only";
import { getProviderConcurrencyLimit, getProviderIdFromModel } from "./routing";

type QueuedWaiter = { limit: number; grant: () => void };
type Slot = { active: number; queue: Set<QueuedWaiter> };
// Shared by sub-agent groups in this runtime. A fallback reserves its own
// provider, never a slot on the provider from the previous attempt.
const slots = new Map<string, Slot>();

export async function reserveProviderRequest(
  model: string,
  signal: AbortSignal,
  opts?: { readOnly?: boolean }
): Promise<() => void> {
  signal.throwIfAborted();
  const id = getProviderIdFromModel(model);
  const limit = getProviderConcurrencyLimit(model, opts);
  const slot: Slot = slots.get(id) ?? { active: 0, queue: new Set() };
  slots.set(id, slot);
  if (slot.active < limit) {
    slot.active++;
  } else {
    await new Promise<void>((resolve, reject) => {
      const waiter: QueuedWaiter = {
        limit,
        grant: () => {
          signal.removeEventListener("abort", cancel);
          resolve();
        },
      };
      const cancel = () => {
        slot.queue.delete(waiter);
        if (slot.active === 0 && slot.queue.size === 0) {
          slots.delete(id);
        }
        reject(signal.reason ?? new Error("Sub-agent request aborted in queue"));
      };
      slot.queue.add(waiter);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    slot.active = Math.max(0, slot.active - 1);
    for (const waiter of Array.from(slot.queue)) {
      if (slot.active < waiter.limit) {
        slot.queue.delete(waiter);
        slot.active++;
        waiter.grant();
      }
    }
    if (slot.active === 0 && slot.queue.size === 0) {
      slots.delete(id);
    }
  };
}
