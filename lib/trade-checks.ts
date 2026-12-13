import { titles } from './group-checks';
export const isJob = (task: string) => task === 'job' || task.endsWith('-job');
export const checks: Record<string, string> = {
  ...Object.fromEntries(Object.entries(titles).map(([k, v]) => [k, v[0]])),
  job: 'Completed job • work and sign-off',
  workforce: 'Worker credentials and supervision',
  insurance: 'Insurance and exclusions',
  risk: 'Risk and control review',
  incident: 'Incident response review',
  complaint: 'Complaint and outcome review',
  continuity: 'Continuity exercise',
} as const;
export type Check = keyof typeof checks;
export function period(task: Check, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Sydney',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const val = (k: string) => Number(parts.find((p) => p.type === k)?.value);
  const d = new Date(Date.UTC(val('year'), val('month') - 1, val('day')));
  if (isJob(task)) return 'per-job';
  if (task === 'risk' || task.endsWith('-risk')) {
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }
  if (task === 'continuity')
    return d.getUTCFullYear() + '-Q' + (Math.floor(d.getUTCMonth() / 3) + 1);
  return d.toISOString().slice(0, 7);
}
