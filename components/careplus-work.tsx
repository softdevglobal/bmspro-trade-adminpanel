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
  const [testStatus, setTestStatus] = useState('');
  const [testError, setTestError] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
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
    <details className="mb-5 rounded-2xl border border-outline-variant/70 bg-surface-container-lowest p-4 shadow-sm sm:p-5">
      <summary className="cursor-pointer font-headline text-lg font-semibold text-on-surface">
        Job evidence and recurring compliance checks
      </summary>
      <p className="my-3 text-sm">
        Suggested internal schedule in Sydney time. Review risks weekly, continuity quarterly and
        other checks monthly. Record urgent issues immediately through the incident or complaint
        form.
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-primary/20 bg-primary/5 p-4 sm:p-5" aria-labelledby="connection-test-heading">
          <span className="font-body text-xs font-semibold uppercase tracking-wide text-primary">Step 1 · Connection</span>
          <h3 id="connection-test-heading" className="mt-1 font-headline text-lg font-semibold text-on-surface">Check CarePlus delivery</h3>
          <p className="mt-2 font-body text-sm text-on-surface-variant">
            Send one labelled connection test. It does not create a job, participant record or signed compliance evidence.
          </p>
          <button
            type="button"
            className="mt-4 inline-flex min-h-11 items-center justify-center rounded-xl bg-primary px-5 py-2.5 font-body text-sm font-semibold text-on-primary shadow-sm transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-wait disabled:opacity-60"
            disabled={busy || testBusy}
            onClick={async () => {
              setTestBusy(true);
              setTestStatus('Sending the test and checking the CarePlus receipt…');
              setTestError(false);
              try {
                const result = await call({ deliveryTest: true });
                setTestStatus(result.message || 'Test sent. Check the delivery list below.');
              } catch (error) {
                setTestError(true);
                setTestStatus(error instanceof Error ? error.message : 'The connection test failed.');
              } finally {
                setTestBusy(false);
              }
            }}
          >
            {testBusy ? 'Checking delivery…' : 'Send connection test'}
          </button>
          <p className="mt-2 font-body text-xs text-on-surface-variant">One connection test per business per UTC day.</p>
        </section>
        <section className="rounded-2xl border border-outline-variant/70 bg-surface-container-lowest p-4 sm:p-5" aria-labelledby="training-visit-heading">
          <span className="font-body text-xs font-semibold uppercase tracking-wide text-on-surface-variant">Step 2 · Optional practice</span>
          <h3 id="training-visit-heading" className="mt-1 font-headline text-lg font-semibold text-on-surface">Training visit and PDF</h3>
          <p className="mt-2 font-body text-sm text-on-surface-variant">
            Practise with a fictional visit. Start it first, then finish it to send a labelled test PDF. No real appointment, participant contact, claim or invoice is created.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {(['start', 'finish'] as const).map((practice) => (
              <button
                key={practice}
                type="button"
                className="min-h-11 rounded-xl border border-outline-variant bg-surface-container-lowest px-4 py-2.5 font-body text-sm font-semibold text-on-surface transition hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-wait disabled:opacity-60"
                disabled={busy || testBusy}
                onClick={async () => {
                  setTestBusy(true);
                  setTestError(false);
                  setTestStatus(practice === 'start' ? 'Starting the fictional visit…' : 'Finishing the visit and checking the PDF delivery…');
                  try {
                    const result = await call({ practice });
                    setTestStatus(result.message || 'Training visit updated.');
                  } catch (error) {
                    setTestError(true);
                    setTestStatus(error instanceof Error ? error.message : 'The training visit could not be updated.');
                  } finally {
                    setTestBusy(false);
                  }
                }}
              >
                {practice === 'start' ? '1. Start training visit' : '2. Finish and send PDF'}
              </button>
            ))}
          </div>
          <p className="mt-2 font-body text-xs text-on-surface-variant">One simulation per business per UTC day.</p>
        </section>
      </div>
      {testStatus && (
        <p role={testError ? 'alert' : 'status'} className={'mt-3 rounded-xl border px-4 py-3 font-body text-sm ' + (testError ? 'border-red-200 bg-red-50 text-red-800' : 'border-primary/20 bg-primary/5 text-on-surface')}>
          {testStatus}
        </p>
      )}
      <div className="mt-6 border-t border-outline-variant/60 pt-5">
        <h3 className="font-headline text-lg font-semibold text-on-surface">Recurring compliance checks</h3>
        <p className="mt-1 font-body text-sm text-on-surface-variant">Choose a registration group and record a reviewed check when it is due.</p>
      </div>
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
