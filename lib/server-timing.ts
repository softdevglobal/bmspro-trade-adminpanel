/**
 * Server-Timing for one request: how long the sign-in check and the data queries took.
 * Off unless SERVER_TIMING=true. Only step names and durations are sent, never data.
 */
export function serverTimer() {
  const steps: string[] = [];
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
      return process.env.SERVER_TIMING === "true" && steps.length ? { "Server-Timing": steps.join(", ") } : {};
    },
  };
}
