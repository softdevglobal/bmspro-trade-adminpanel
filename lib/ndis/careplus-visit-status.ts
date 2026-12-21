import 'server-only';

import type { BookingDetail } from '@/lib/bookings/types';
import { enqueueCareplusRecord } from '@/lib/integrations/careplus/enqueue';
import { deliverCareplusOutboxEvent, retryCareplusOutboxEvent } from '@/lib/integrations/careplus/outbox';
import { adminDb } from '@/lib/firebase/admin';
import { CAREPLUS_OUTBOX_COLLECTION } from '@/lib/integrations/careplus/constants';
import { JOBS_COLLECTION } from '@/lib/bookings/types';

/** Send only job schedule and status. Participant and worker details stay in Trade. */
export async function enqueueNdisVisitStatus(booking: BookingDetail, status: 'scheduled' | 'completed' | 'cancelled' | 'missed' | 'deleted') {
  const groupCode = booking.ndisScope?.groupCode;
  if (booking.ndisScope?.serviceScope !== 'ndis' || !groupCode) return;
  const event = {
    eventId: `ndis-visit-${booking.id}-${status}-v2${status === 'scheduled' ? `-${booking.scheduledSlot?.date || new Date().toISOString().slice(0, 10)}` : ''}`,
    eventType: 'ndis.visit.status',
    businessId: booking.businessId,
    jobId: booking.id,
    groupCode,
    status,
    visitDate: booking.scheduledSlot?.date || new Date().toISOString().slice(0, 10),
    visitTime: booking.scheduledStartTime || booking.scheduledSlot?.startTime || '',
    jobTitle: booking.serviceName || 'NDIS visit',
    bookingCode: booking.bookingCode || '',
    occurredAt: new Date().toISOString(),
  };
  const result = await enqueueCareplusRecord(event as unknown as Parameters<typeof enqueueCareplusRecord>[0], booking.id);
  if (result === 'exists') {
    const existing = await adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(event.eventId).get();
    if (existing.data()?.status === 'sent' && existing.data()?.processingStatus === 'processed') return;
    await retryCareplusOutboxEvent(event.eventId);
    await deliverCareplusOutboxEvent(event.eventId, { ignoreBackoff: true });
  }
}

export async function reconcileDeletedNdisVisits(businessId: string, existingJobIds: Set<string>) {
  const refs: { jobId: string; rawBody: string }[] = [];
  const snapshot = await adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).where('businessId', '==', businessId).get();
  for (const doc of snapshot.docs) {
    const data = doc.data();
    if (data.eventType === 'ndis.visit.status' && typeof data.jobId === 'string' && typeof data.rawBody === 'string' && !existingJobIds.has(data.jobId)) refs.push({ jobId: data.jobId, rawBody: data.rawBody });
  }
  const latest = new Map(refs.map(row => [row.jobId, row]));
  for (const row of latest.values()) {
    try {
      const current = await adminDb.collection(JOBS_COLLECTION).doc(row.jobId).get();
      if (current.exists) continue;
      const original = JSON.parse(row.rawBody) as { groupCode?: string; visitDate?: string; visitTime?: string; jobTitle?: string; bookingCode?: string };
      if (!/^\d{4}$/.test(original.groupCode || '') || !/^\d{4}-\d{2}-\d{2}$/.test(original.visitDate || '')) continue;
      const event = { eventId: `ndis-visit-${row.jobId}-deleted-v2`, eventType: 'ndis.visit.status', businessId, jobId: row.jobId, groupCode: original.groupCode, status: 'deleted', visitDate: original.visitDate, visitTime: original.visitTime || '', jobTitle: original.jobTitle || 'NDIS visit', bookingCode: original.bookingCode || '', occurredAt: new Date().toISOString() };
      const result = await enqueueCareplusRecord(event as unknown as Parameters<typeof enqueueCareplusRecord>[0], row.jobId);
      if (result === 'exists') {
        const existing = await adminDb.collection(CAREPLUS_OUTBOX_COLLECTION).doc(event.eventId).get();
        if (existing.data()?.status !== 'sent' || existing.data()?.processingStatus !== 'processed') {
          await retryCareplusOutboxEvent(event.eventId);
          await deliverCareplusOutboxEvent(event.eventId, { ignoreBackoff: true });
        }
      }
    } catch (error) {
      console.error('[careplus] deleted visit reconciliation failed', error);
    }
  }
}
