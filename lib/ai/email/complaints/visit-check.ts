import { clockLabel, dateLabel } from "../hours";
import { findComplaintJob, type ComplaintJob } from "./find-job";

/**
 * Does the visit a customer complains about match the records? Pure.
 *
 * "The technician was late" only makes sense for a visit that has happened. When the customer's only booking or
 * inspection is still ahead of us, the complaint and the records disagree, so Sophie asks which visit they mean
 * (the fixed "complaint_which_visit" reply) and opens no case yet. Once they name the visit, the same email path
 * finds it and opens the case as usual.
 */

export type UpcomingVisit = {
  code: string;
  kind: "booking" | "inspection";
  /** YYYY-MM-DD in the business time zone; null when no day is set yet. */
  date: string | null;
  /** "09:00"–"11:00" when the booking has a window. */
  startTime: string | null;
  endTime: string | null;
};

export type VisitCheck =
  /** One visit matches: open the case as usual. */
  | { outcome: "proceed" }
  /** The records show only a visit still to come: ask which visit, open no case. */
  | { outcome: "which_visit"; upcoming: UpcomingVisit[] };

/** `visitDate` is the confirmed visit day. `date` (when the request was made) says nothing about the visit. */
type InspectionRecord = { code: string; status: string; date: number | null; visitDate?: string | null; startTime?: string | null; endTime?: string | null };

const DONE_STATUSES = new Set(["completed", "cancelled", "canceled", "declined", "rejected", "closed", "missed"]);
const OPEN_JOB = new Set(["awaiting", "scheduled", "ongoing"]);

function localDay(at: number, timeZone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
  } catch {
    return null;
  }
}

export function checkComplaintVisit(input: {
  jobRef: string | null;
  jobs: readonly ComplaintJob[];
  inspections: readonly InspectionRecord[];
  now: number;
  timeZone: string;
}): VisitCheck {
  const found = findComplaintJob({ jobRef: input.jobRef, jobs: input.jobs, now: input.now, timeZone: input.timeZone });
  // One visit already happened and matches: nothing to ask. Two or more: the owner picks, as before.
  if (found.outcome === "one" || found.reason === "several") return { outcome: "proceed" };

  const today = localDay(input.now, input.timeZone);
  if (!today) return { outcome: "proceed" };

  const upcoming: UpcomingVisit[] = [];
  for (const job of input.jobs) {
    if (!OPEN_JOB.has(job.status) || !job.date || job.date <= today) continue;
    upcoming.push({ code: job.code, kind: "booking", date: job.date, startTime: job.startTime, endTime: job.endTime });
  }
  for (const inspection of input.inspections) {
    if (DONE_STATUSES.has(inspection.status.toLowerCase())) continue;
    // Not yet happened: a confirmed day still ahead, or still waiting for a time. A visit with no day on record that
    // isn't waiting for one is left out: we can't say it hasn't happened.
    const date = inspection.visitDate ?? null;
    if (date !== null ? date <= today : inspection.status.toLowerCase() !== "pending") continue;
    upcoming.push({ code: inspection.code, kind: "inspection", date, startTime: inspection.startTime ?? null, endTime: inspection.endTime ?? null });
  }
  if (upcoming.length === 0) return { outcome: "proceed" };

  upcoming.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  return { outcome: "which_visit", upcoming: upcoming.slice(0, 3) };
}

/** "INS-REQ 8IIYJZ1D0, booked for Thursday 17 December, 10 am to 11 am". Only what the records say. */
export function upcomingVisitSentence(visit: UpcomingVisit): string {
  const when = visit.date ? `booked for ${dateLabel(visit.date)}` : "still waiting for a time";
  const window = visit.startTime && visit.endTime ? `, ${clockLabel(visit.startTime)} to ${clockLabel(visit.endTime)}` : "";
  return `${visit.code}, ${when}${window}`;
}
