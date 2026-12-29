import { AsyncLocalStorage } from "node:async_hooks";

/** Documents read by the current request, counted only at the places that call countReads. */
const reads = new AsyncLocalStorage<{ count: number }>();

export function countReads(documents: number) {
  const request = reads.getStore();
  if (request) request.count += documents;
}

/**
 * Server-Timing for one request: how long the sign-in check and the data queries took.
 * Off unless SERVER_TIMING=true. Only step names, durations and a read count are sent, never data.
 */
export function serverTimer() {
  const steps: string[] = [];
  const began = performance.now();
  const request = { count: 0 };
  reads.enterWith(request);
  return {
    async time<T>(name: string, run: () => Promise<T>): Promise<T> {
      const started = performance.now();
      try {
        return await run();
      } finally {
        steps.push(`${name};dur=${Math.round(performance.now() - started)}`);
      }
    },
    headers(): Record<string, string> {
      if (process.env.SERVER_TIMING !== "true" || !steps.length) return {};
      const all = [...steps, `total;dur=${Math.round(performance.now() - began)}`, `reads;desc="${request.count}"`];
      return { "Server-Timing": all.join(", ") };
    },
  };
}
