type Receipt = { sessionId: string; action: "connected" | "heartbeat" | "close"; elapsedMs: number } | { sessionId: string; action: "reply"; responseId: string };
export type OwnerUsageReporter = ReturnType<typeof createOwnerUsageReporter>;

/** No speech or message contents leave the browser through the usage endpoint. */
export function createOwnerUsageReporter(options: {
  sessionId: string;
  mode: "voice" | "chat";
  send: (receipt: Receipt) => Promise<void>;
  onError: () => void;
  clock?: () => number;
}) {
  const clock = options.clock ?? (() => performance.now());
  let connectedAt: number | null = null;
  let closed = false;
  const replies = new Set<string>();
  const elapsedMs = () => connectedAt === null ? 0 : Math.min(600_000, Math.max(0, Math.floor(clock() - connectedAt)));
  function deliver(receipt: Receipt) {
    // Retrying the exact receipt is safe: voice totals only increase and response
    // IDs are unique. The next voice heartbeat also repairs any earlier failure.
    void (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try { await options.send(receipt); return; }
        catch { if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 500)); }
      }
      options.onError();
    })();
  }
  return {
    connected() {
      if (closed || connectedAt !== null) return;
      connectedAt = clock();
      if (options.mode === "voice") deliver({ sessionId: options.sessionId, action: "connected", elapsedMs: 0 });
    },
    heartbeat() {
      if (!closed && connectedAt !== null && options.mode === "voice") deliver({ sessionId: options.sessionId, action: "heartbeat", elapsedMs: elapsedMs() });
    },
    reply(responseId: string | undefined) {
      if (closed || connectedAt === null || options.mode !== "chat" || !responseId || replies.has(responseId)) return;
      replies.add(responseId);
      deliver({ sessionId: options.sessionId, action: "reply", responseId });
    },
    close() {
      if (closed) return;
      closed = true;
      if (connectedAt !== null && options.mode === "voice") deliver({ sessionId: options.sessionId, action: "close", elapsedMs: elapsedMs() });
    },
  };
}
