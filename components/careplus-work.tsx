'use client';
import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth/auth-context';
import { groups, titles } from '@/lib/group-checks';
import { isJob, checks, type Check } from '@/lib/trade-checks';
type Item = { task: Check; slot: string; status: string };
export function CareplusWork() {
  const { user, role } = useAuth();
  const [items, setItems] = useState<Item[]>([]),
    [task, select] = useState<Check>('job'),
    [msg, set] = useState(''),
    [busy, lock] = useState(false);
  const [group, choose] = useState('');
  const allowed = role === 'business_owner';
  async function call(body?: object) {
    const res = await fetch('/api/careplus/work?group=' + group, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + (await user!.getIdToken()),
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) throw Error(json.error || 'Unable to load evidence.');
    return json;
  }
  useEffect(() => {
    let active = true;
    if (user && allowed)
      call()
        .then((j) => {
          if (active) setItems(j.items);
        })
        .catch((e) => {
          if (active) set(e.message);
        });
    return () => {
      active = false;
    };
  }, [user, allowed, group]);
  if (!user || !allowed) return null;
  const current = items.find((i) => i.task === task);
  return (
    <details className="mb-5 rounded-xl border p-5">
      <summary className="cursor-pointer font-semibold">
        Job evidence and recurring compliance checks
      </summary>
      <p className="my-3 text-sm">
        Suggested internal schedule in Sydney time. Review risks weekly, continuity quarterly and
        other checks monthly. Record urgent issues immediately through the incident or complaint
        form.
      </p>
      <div className="border rounded p-3"><strong>Training visit and PDF</strong><p>One simulation per business per UTC day. Uses a fictional match and sends a labelled test file. No appointment, participant contact, consent, claim or invoice. Rehearse stopping when a person withdraws consent.</p>
{(['start','finish'] as const).map(practice=><button className="my-2 rounded border p-2" type="button" disabled={busy} key={practice} onClick={async()=>{lock(true);set('Checking delivery…');try{set((await call({practice})).message)}catch(e){set(e instanceof Error?e.message:'Check delivery.')}finally{lock(false)}}}>{practice==='start'?'Start training visit':'Finish training visit and send PDF'}</button>)}</div>
      <button
        type="button"
        className="my-2 rounded border p-2"
        disabled={busy}
        onClick={async () => {
          lock(true);
          set('Checking CarePlus…');
          try {
            set((await call({ deliveryTest: true })).message);
          } catch (e) {
            set(e instanceof Error ? e.message : 'Test failed');
          } finally {
            lock(false);
          }
        }}
      >
        Test CarePlus delivery
      </button>
      <p className="text-sm">
        Saves a labelled connection test only. No job or compliance check is signed off. One test
        per UTC day.
      </p>
      <label className="block font-medium">
        Registration group
        <select
          className="block w-full rounded border p-2"
          disabled={busy}
          value={group}
          onChange={(e) => {
            const g = e.target.value;
            choose(g);
            setItems([]);
            select(g ? g + '-job' : 'job');
            set('');
          }}
        >
          <option value="">Shared business checks</option>
          {Object.entries(groups).map(([c, v]) => (
            <option key={c} value={c}>
              {c} · {v[0]}
            </option>
          ))}
        </select>
      </label>
      <p className="text-sm">
        Choose each group you deliver. Selection does not confirm registration. Complete shared
        checks separately.
      </p>
      {items.map((i) => (
        <button
          type="button"
          key={i.task}
          className="block py-1 text-left underline"
          disabled={busy}
          onClick={() => {
            select(i.task);
            set('');
          }}
        >
          {checks[i.task]} · {i.slot} · {i.status}
        </button>
      ))}
      <form
        key={task}
        className="mt-4 grid gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget,
            d = new FormData(form);
          lock(true);
          set('');
          try {
            const r = await call({
              task,
              slot: current?.slot || 'per-job',
              jobId: d.get('job'),
              reference: d.get('ref'),
              finding: d.get('finding'),
              signedOff: d.has('sign'),
              followUp: d.has('follow'),
            });
            set(
              (r.existing ? 'Already submitted. New entries were not saved. ' : '') +
                (r.recorded
                  ? 'Recorded in CarePlus for review.'
                  : 'Trade delivery status · ' + r.status + '. Check the outbox for a receipt.'),
            );
            if (!r.existing) form.reset();
            setItems((await call()).items);
          } catch (err) {
            set(err instanceof Error ? err.message : 'Check the outbox before retrying.');
          } finally {
            lock(false);
          }
        }}
      >
        <select
          disabled={busy}
          aria-label="Evidence type"
          className="rounded border p-2"
          value={task}
          onChange={(e) => select(e.target.value as Check)}
        >
          {Object.entries(checks)
            .filter(([k]) => (group ? k.startsWith(group + '-') : !k.includes('-')))
            .map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
        </select>
        {titles[task] && <p className="rounded bg-teal-50 p-3">{titles[task][1]}</p>}
        {isJob(task) && (
          <input
            required
            className="rounded border p-2"
            aria-label="Completed job ID"
            name="job"
            placeholder="Completed Trade job ID"
          />
        )}
        <small>
          Send only internal references and de-identified findings. Photos remain in Trade. CarePlus
          records the photo counts, manager ID and sign-off time.
        </small>
        <input
          className="rounded border p-2"
          name="ref"
          aria-label="Evidence reference"
          required
          minLength={3}
          maxLength={120}
          placeholder="Evidence file or checklist reference"
        />
        <textarea
          className="rounded border p-2"
          name="finding"
          aria-label="What was checked and the outcome"
          required
          minLength={10}
          maxLength={800}
          placeholder="What was checked and the outcome"
        />
        <label>
          <input type="checkbox" name="follow" /> Follow-up required
        </label>
        <label>
          <input type="checkbox" required name="sign" /> I reviewed this work and confirm this
          record can be sent to CarePlus.
        </label>
        <button
          className="rounded-lg bg-teal-800 p-3 text-white disabled:opacity-50"
          disabled={busy || !items.length || (!!current && current.status !== 'Due')}
        >
          Record evidence in CarePlus
        </button>
      </form>
      <p role="status">{msg}</p>
    </details>
  );
}
