/**
 * The Trade app's owner dashboard figures (R03 LF-07), worked out on the server so the phone no
 * longer downloads every invoice and job to add them up. A line-for-line port of the app's
 * computeTradeDashboardMetrics (bmspro-trade-mobile lib/utils/trade_dashboard_analytics.dart):
 * keep the two in step. Pure, so both are tested against the same records.
 */

type Row = Record<string, unknown>;

export type AppDashboardFigures = {
  totalRevenue: number;
  completedJobs: number;
  avgTicketValue: number;
  staffUtilization: number;
  clientRetention: number;
  /** The seven days ending `today`, oldest first. */
  revenueByDay: { date: string; revenue: number }[];
  serviceBreakdown: { name: string; revenue: number; percentage: number }[];
  topPerformers: { id: string; name: string; revenue: number; services: number }[];
};

const isMap = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);

/** Dart's `value?.toString()`: null stays null, anything else becomes text. */
const str = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

function readAud(raw: unknown): number {
  if (typeof raw === "number") return raw;
  if (typeof raw === "string") {
    const parsed = Number(raw.trim());
    return raw.trim() !== "" && Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function clientKey(data: Row): string {
  if (isMap(data.customer)) {
    const customer = data.customer;
    const email = str(customer.email)?.trim() ?? "";
    if (email) return email.toLowerCase();
    const phone = str(customer.phone)?.trim() ?? "";
    if (phone) return phone;
    const name = str(customer.fullName)?.trim() ?? "";
    if (name) return name.toLowerCase();
  }
  for (const key of ["customerEmail", "clientEmail", "customerUid", "client"]) {
    const value = str(data[key])?.trim() ?? "";
    if (value) return value.toLowerCase();
  }
  return "";
}

function quotationPrice(job: Row): number | null {
  if (!isMap(job.quotation)) return null;
  const aud = readAud(job.quotation.finalPriceAud);
  return aud > 0 ? aud : null;
}

function serviceLabel(data: Row): string {
  // As in the app: serviceName is used only when serviceTitle is missing (an empty title is not).
  const name = str(data.serviceTitle)?.trim() ?? str(data.serviceName)?.trim() ?? null;
  if (name) return name;
  if (isMap(data.customRequest)) {
    const title = str(data.customRequest.title)?.trim() ?? null;
    if (title) return title;
  }
  return "Other";
}

function assignedUid(data: Row): string | null {
  if (isMap(data.assignedTo)) {
    const uid = str(data.assignedTo.uid) ?? "";
    if (uid) return uid;
  }
  return str(data.staffId) ?? str(data.staffAuthUid);
}

/** `YYYY-MM-DD` of `today` minus `back` days, on the calendar (no time zone). */
function dayBefore(today: string, back: number): string {
  const [y, m, d] = today.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d - back));
  return date.toISOString().slice(0, 10);
}

export function isIsoDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return dayBefore(value, 0) === value;
}

/**
 * `invoices` and `jobs` may be every record of the business: only sent invoices and completed
 * jobs count, as in the app. `today` is the phone's local day, so the seven-day chart matches it.
 */
export function computeAppDashboardFigures(input: {
  invoices: readonly Row[];
  jobs: readonly Row[];
  staffCount: number;
  today: string;
}): AppDashboardFigures {
  const revenueByDate = new Map<string, number>();
  for (let i = 6; i >= 0; i -= 1) revenueByDate.set(dayBefore(input.today, i), 0);

  let totalRevenue = 0;
  let invoiceCount = 0;
  const serviceRevenue = new Map<string, number>();
  const clientVisits = new Map<string, number>();

  for (const invoice of input.invoices) {
    if ((str(invoice.status) ?? "") !== "sent") continue;
    const amount = readAud(invoice.finalPriceAud);
    if (amount <= 0) continue;

    totalRevenue += amount;
    invoiceCount += 1;

    const service = serviceLabel(invoice);
    serviceRevenue.set(service, (serviceRevenue.get(service) ?? 0) + amount);

    const invoiceDate = (str(invoice.invoiceDate) ?? "").trim();
    if (invoiceDate && revenueByDate.has(invoiceDate)) {
      revenueByDate.set(invoiceDate, (revenueByDate.get(invoiceDate) ?? 0) + amount);
    }

    const client = clientKey(invoice);
    if (client) clientVisits.set(client, (clientVisits.get(client) ?? 0) + 1);
  }

  let completedJobs = 0;
  const staffIds = new Set<string>();
  const staffPerformance = new Map<string, { name: string; revenue: number; services: number }>();

  for (const job of input.jobs) {
    const status = (str(job.status) ?? "").toLowerCase();
    if (status !== "completed") continue;

    completedJobs += 1;

    const price = quotationPrice(job);
    if (price !== null && invoiceCount === 0) {
      totalRevenue += price;
      const service = serviceLabel(job);
      serviceRevenue.set(service, (serviceRevenue.get(service) ?? 0) + price);
    }

    const assignee = assignedUid(job);
    if (assignee) {
      staffIds.add(assignee);
      const name = isMap(job.assignedTo) ? str(job.assignedTo.name) ?? "Team member" : "Team member";
      if (!staffPerformance.has(assignee)) staffPerformance.set(assignee, { name, revenue: 0, services: 0 });
      const performer = staffPerformance.get(assignee)!;
      performer.services += 1;
      if (price !== null) performer.revenue += price;
    }

    const client = clientKey(job);
    if (client) clientVisits.set(client, (clientVisits.get(client) ?? 0) + 1);
  }

  const avgTicketValue = invoiceCount > 0
    ? totalRevenue / invoiceCount
    : completedJobs > 0 ? totalRevenue / completedJobs : 0;

  let staffUtilization = 0;
  if (staffIds.size > 0 && completedJobs > 0) {
    const capacity = (input.staffCount > 0 ? input.staffCount : staffIds.size) * 40;
    staffUtilization = Math.min(1, Math.max(0, completedJobs / capacity));
  }

  let clientRetention = 0;
  if (clientVisits.size > 0) {
    const returning = [...clientVisits.values()].filter((visits) => visits > 1).length;
    clientRetention = Math.min(1, Math.max(0, returning / clientVisits.size));
  }

  const revenueByDay = [...revenueByDate.keys()].sort().map((date) => ({ date, revenue: revenueByDate.get(date) ?? 0 }));

  const serviceBreakdown: AppDashboardFigures["serviceBreakdown"] = [];
  const totalServiceRevenue = [...serviceRevenue.values()].reduce((sum, value) => sum + value, 0);
  if (totalServiceRevenue > 0) {
    const sorted = [...serviceRevenue.entries()].sort((a, b) => b[1] - a[1]);
    for (const [name, revenue] of sorted.slice(0, 5)) {
      serviceBreakdown.push({ name, revenue, percentage: Math.round((revenue / totalServiceRevenue) * 100) });
    }
  }

  const topPerformers = [...staffPerformance.entries()]
    .map(([id, performer]) => ({ id, ...performer }))
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 5);

  return {
    totalRevenue,
    completedJobs,
    avgTicketValue,
    staffUtilization,
    clientRetention,
    revenueByDay,
    serviceBreakdown,
    topPerformers,
  };
}
