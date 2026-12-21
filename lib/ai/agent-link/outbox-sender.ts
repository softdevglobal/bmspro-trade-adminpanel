import { sendAgentLinkEvent } from "@/lib/ai/agent-link/report";
import type { OutboxSender } from "@/lib/ai/agent-link/outbox";
import { sendSalesEvent } from "@/lib/sales/product-events";

/** Signs a stored outbox body now and sends it to the right Command Center endpoint. Never throws. */
export const outboxSender: OutboxSender = (kind, body) => (kind === "sales-event" ? sendSalesEvent(body) : sendAgentLinkEvent(body));
