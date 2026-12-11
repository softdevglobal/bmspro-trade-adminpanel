"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth/auth-context";
import { AI_PACKAGE_REQUIRED, AI_PACKAGE_ACTIVATION_URL } from "@/lib/ai/package-access-message";

export function AiPackageRequiredNotice() {
  return <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
    <p className="font-semibold">AI package required</p><p className="mt-1">{AI_PACKAGE_REQUIRED}</p>
    <Link href={AI_PACKAGE_ACTIVATION_URL} className="mt-3 inline-flex rounded-lg bg-primary px-4 py-2 font-semibold text-on-primary hover:bg-primary/90">Activate an AI package</Link>
  </div>;
}

export function AiSettingsGate({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [state, setState] = useState<{ uid: string; active?: boolean; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const refresh = useCallback(() => setRetry(value => value + 1), []);
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  useEffect(() => {
    if (!user) return;
    let current = true;
    void (async () => {
      try {
        const response = await fetch("/api/business/ai-package-access", { headers: { Authorization: `Bearer ${await user.getIdToken()}` }, cache: "no-store" });
        const data = await response.json() as { active?: boolean; error?: string };
        if (!response.ok || typeof data.active !== "boolean") throw new Error(data.error ?? "Could not check your AI package.");
        if (current) setState({ uid: user.uid, active: data.active });
      } catch (error) { if (current) setState({ uid: user.uid, error: error instanceof Error ? error.message : "Could not check your AI package." }); }
    })();
    return () => { current = false; };
  }, [user, retry]);
  if (!user || !state || state.uid !== user.uid) return <p role="status" className="text-sm text-on-surface-variant">Checking AI package…</p>;
  if (state.error) return <div role="alert" className="text-sm text-error"><p>{state.error}</p><button type="button" onClick={refresh} className="mt-2 font-semibold underline">Retry</button></div>;
  return state.active ? children : <AiPackageRequiredNotice />;
}
