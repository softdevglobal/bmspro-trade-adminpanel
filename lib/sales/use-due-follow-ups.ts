"use client";

import { useEffect, useState } from "react";

import { useAuth } from "@/lib/auth/auth-context";
import { usePageVisible } from "@/lib/notifications/use-page-visible";

const CHECK_EVERY_MS = 5 * 60_000;
/** Fired by the Sales tab after a follow-up changes, so the badge updates at once. */
export const SALES_FOLLOW_UPS_CHANGED = "bms:sales-follow-ups-changed";

/** Statuses Command Center uses for a follow-up that needs a person now. */
const DUE_STATUSES = new Set(["due", "failed"]);

/**
 * How many Sales follow-ups are due, for the Sales badge in the sidebar. Super admins only; checked every
 * five minutes while the page is visible. Any error leaves the badge as it was: it is a reminder, not data.
 */
export function useDueSalesFollowUps(enabled: boolean): number {
  const { user } = useAuth();
  const visible = usePageVisible();
  const [due, setDue] = useState<{ uid: string; count: number } | null>(null);

  useEffect(() => {
    if (!enabled || !user || !visible) return;
    const activeUser = user;
    const controller = new AbortController();
    function check() {
      void activeUser.getIdToken()
        .then(token => fetch("/api/sales/agent/tasks", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: controller.signal }))
        .then(response => (response.ok ? response.json() : null))
        .then((body: { tasks?: { dueAt?: unknown; status?: unknown }[] } | null) => {
          if (!body || !Array.isArray(body.tasks) || controller.signal.aborted) return;
          const now = Date.now();
          const count = body.tasks.filter(task =>
            DUE_STATUSES.has(String(task.status)) || (typeof task.dueAt === "string" && new Date(task.dueAt).getTime() <= now)).length;
          setDue({ uid: activeUser.uid, count });
        })
        .catch(() => { /* the badge keeps its last value */ });
    }
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    window.addEventListener(SALES_FOLLOW_UPS_CHANGED, check);
    return () => { controller.abort(); clearInterval(timer); window.removeEventListener(SALES_FOLLOW_UPS_CHANGED, check); };
  }, [enabled, user, visible]);

  return enabled && user && due?.uid === user.uid ? due.count : 0;
}
