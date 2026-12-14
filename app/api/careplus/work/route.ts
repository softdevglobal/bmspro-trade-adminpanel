import {trainingVisit} from '@/lib/integrations/careplus/training-visit';
import { fetchCareplusReceipt } from '@/lib/integrations/careplus/client';
import { createHash } from 'node:crypto';
import { requireBusinessMember } from '@/lib/onboarding/server';
import { adminDb } from '@/lib/firebase/admin';
import { checks, isJob, period, type Check } from '@/lib/trade-checks';
import { getCareplusIntegration } from '@/lib/integrations/careplus/mapping';
import { isCareplusSecretConfigured } from '@/lib/integrations/careplus/config';
import { enqueueCareplusRecord } from '@/lib/integrations/careplus/enqueue';
import { deliverCareplusOutboxEvent, retryCareplusOutboxEventForBusiness } from '@/lib/integrations/careplus/outbox';
import { CAREPLUS_OUTBOX_COLLECTION } from '@/lib/integrations/careplus/constants';
const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const key = (business: string, task: Check, slot: string) =>
  'cp-work-' +
  createHash('sha256')
    .update(JSON.stringify([business, task, slot]))
    .digest('hex');
async function run(req: Request) {
  const u = await requireBusinessMember(req);
  if (!u.ok || u.role !== 'owner') return reply({ error: 'Business manager required.' }, 403);
  const business = u.businessId,
    map = await getCareplusIntegration(business);
  if (map?.status !== 'active' || !map.careplusProviderId || !isCareplusSecretConfigured(business))
    return reply({ error: 'Connect and verify CarePlus before recording evidence.' }, 409);
  const now = new Date(),
    box = adminDb.collection(CAREPLUS_OUTBOX_COLLECTION);
  if (req.method === 'GET') {
    const group = new URL(req.url).searchParams.get('group') || '';
    if (group && !Object.hasOwn(checks, group + '-job'))
      return reply({ error: 'Unknown group.' }, 400);
    const items = await Promise.all(
      ([...Object.keys(checks), 'delivery-test'] as Check[])
        .filter((t) => !isJob(t) && (group ? t.startsWith(group + '-') : !t.includes('-')))
        .map(async (task) => {
          const slot = period(task, now),
            row = (await box.doc(key(business, task, slot)).get()).data();
          return { task, slot, status: row?.processingStatus || row?.status || 'Due' };
        }),
    );
    return reply({ items });
  }
  const input = await req.json().catch(() => null);
  if(input?.practice==='start'||input?.practice==='finish'){
    try{return reply(await trainingVisit(business,map.careplusProviderId,u.uid,input.practice==='finish'))}
    catch{return reply({error:'Check the Trade outbox and the test owner before retrying.'},409)}
  }
  if (input?.deliveryTest === true) {
    const eventId = key(
      business,
      'delivery-test',
      map.careplusProviderId + '-' + now.toISOString().slice(0, 10),
    );
    const result = await enqueueCareplusRecord(
      {
        businessId: business,
        eventId,
        eventType: 'integration.test',
        occurredAt: now.toISOString(),
        source: { recordId: eventId, revision: 1, staffId: u.uid },
        record: {
          task: 'delivery-test',
          period: period('delivery-test', now),
          reference: 'TEST-ONLY',
          finding: 'Connection test only.',
          followUp: false,
          signedOff: false,
          before: 0,
          after: 0,
          providerId: map.careplusProviderId,
        },
      },
      eventId,
    );
    let saved = (await box.doc(eventId).get()).data();
    if (result === 'exists' && saved?.status === 'failed') {
      await retryCareplusOutboxEventForBusiness(eventId, business);
      await deliverCareplusOutboxEvent(eventId, { ignoreBackoff: true, mapping: map });
      saved = (await box.doc(eventId).get()).data();
    }
    try {
      const r = await fetchCareplusReceipt({ businessId: business, eventId });
      if (
        r.eventId === eventId &&
        r.status === 'processed' &&
        r.careplusRecordId &&
        r.careplusRecordId === saved?.careplusRecordId
      )
        return reply({
          message: 'Delivery verified by CarePlus read-back · ' + r.careplusRecordId,
        });
    } catch {}
    return reply(
      {
        error:
          'Delivery unverified · ' +
          (saved?.status || result) +
          ' · ' +
          (saved?.lastErrorCode || 'Check connection'),
      },
      409,
    );
  }
  const task = input?.task as Check;
  if (
    typeof task !== 'string' ||
    !Object.hasOwn(checks, task) ||
    input.signedOff !== true ||
    typeof input.followUp !== 'boolean'
  )
    return reply({ error: 'Confirm the task and sign-off.' }, 400);
  const reference = typeof input.reference === 'string' ? input.reference.trim() : '',
    finding = typeof input.finding === 'string' ? input.finding.trim() : '';
  if (
    reference.length < 3 ||
    reference.length > 120 ||
    finding.length < 10 ||
    finding.length > 800 ||
    /https?:\/\//i.test(reference + finding)
  )
    return reply(
      { error: 'Enter a short internal reference and a finding without file URLs.' },
      400,
    );
  const slot = period(task, now);
  if (input.slot !== slot)
    return reply({ error: 'The review period changed. Refresh before signing.' }, 409);
  let jobId: string | undefined,
    before = 0,
    after = 0;
  if (isJob(task)) {
    const id = input.jobId;
    if (typeof id !== 'string' || !/^[-\w]{1,128}$/.test(id))
      return reply({ error: 'Enter the Trade job ID.' }, 400);
    const job = (await adminDb.collection('jobs').doc(id).get()).data();
    if (!job || job.businessId !== business || job.status !== 'completed')
      return reply({ error: 'Select a completed job for this business.' }, 409);
    jobId = id;
    before = Array.isArray(job.beforeImageUrls) ? job.beforeImageUrls.length : 0;
    after = Array.isArray(job.afterImageUrls) ? job.afterImageUrls.length : 0;
  }
  const eventId = key(business, task, jobId || slot);
  const result = await enqueueCareplusRecord(
    {
      businessId: business,
      eventId,
      eventType: 'compliance.completed',
      occurredAt: now.toISOString(),
      source: { recordId: eventId, revision: 1, staffId: u.uid, ...(jobId ? { jobId } : {}) },
      record: {
        task,
        period: slot,
        reference,
        finding,
        followUp: input.followUp,
        signedOff: true,
        before,
        after,
        providerId: map.careplusProviderId,
      },
    },
    jobId || eventId,
  );
  const row = (await box.doc(eventId).get()).data();
  if (!row) return reply({ error: 'Could not queue the evidence. Check the connection.' }, 503);
  return reply({
    existing: result === 'exists',
    status: row.processingStatus || row.status,
    recorded: row.processingStatus === 'pending_review' && !!row.careplusRecordId,
  });
}
export { run as GET, run as POST };
