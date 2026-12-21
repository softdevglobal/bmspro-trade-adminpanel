import assert from "node:assert/strict";
import { test } from "node:test";
import { isCareplusOutboundBodyAllowed, isCareplusOutboundPayloadAllowed } from "../lib/integrations/careplus/outbound-policy";
import { buildOnboardingCareplusPayload } from "../lib/participant-onboarding/careplus-payload";

test("explicit CarePlus records continue to sync", () => {
  for (const eventType of ["incident.captured", "incident.amended", "complaint.captured", "complaint.amended", "risk.captured", "risk.amended", "action.captured", "evidence.attached", "staff.credential.submitted"]) {
    assert.equal(isCareplusOutboundPayloadAllowed({ eventType }), true, eventType);
  }
});

test("Trade actions and ordinary directory updates are paused", () => {
  for (const eventType of ["job.completed", "activity.scheduled", "activity.completed", "activity.amended", "activity.cancelled", "activity.missed", "invoice.sent", "quotation.sent", "directory.participant", "directory.staff", "new.unknown.event"]) {
    assert.equal(isCareplusOutboundPayloadAllowed({ eventType }), false, eventType);
  }
});

test("NDIS visit status references allow cancellation and missed visits without personal details", () => {
  const base = { eventType: 'ndis.visit.status', businessId: 'business-a', jobId: 'job-a', groupCode: '0111', visitDate: '2026-12-16', visitTime: '09:00', jobTitle: 'Home modifications', bookingCode: 'BK 1', occurredAt: '2026-12-16T00:00:00.000Z' };
  for (const status of ['scheduled', 'cancelled', 'missed', 'deleted']) {
    assert.equal(isCareplusOutboundPayloadAllowed({ ...base, status, eventId: `ndis-visit-job-a-${status}-v2` }), true);
  }
  assert.equal(isCareplusOutboundPayloadAllowed({ ...base, status: 'cancelled', eventId: 'ndis-visit-job-a-scheduled-v2' }), false);
  assert.equal(isCareplusOutboundPayloadAllowed({ ...base, status: 'missed', eventId: 'ndis-visit-job-a-missed-v2', customerId: 'person-a' }), false);
});

const onboarding = buildOnboardingCareplusPayload("business-a", {
  id: "participant-a", revision: 2, participantName: "Participant",
  participantReference: "", status: "draft", sections: [],
  createdAt: "2026-10-13T00:00:00.000Z", updatedAt: "2026-10-13T00:00:00.000Z",
});

test("participant onboarding payloads remain allowed", () => {
  assert.equal(isCareplusOutboundPayloadAllowed(onboarding), true);
  assert.equal(isCareplusOutboundBodyAllowed(JSON.stringify(onboarding), "directory.participant"), true);
});

test("ordinary participant updates cannot pass as an onboarding", () => {
  assert.equal(isCareplusOutboundPayloadAllowed({ ...onboarding, eventId: "bms-customer-directory.participant-v1" }), false);
  assert.equal(isCareplusOutboundPayloadAllowed({ ...onboarding, record: { ...onboarding.record, onboardingId: "other" } }), false);
  assert.equal(isCareplusOutboundPayloadAllowed({ ...onboarding, source: { recordId: "other", revision: 2 } }), false);
});

test("queued bodies fail closed for malformed JSON or mismatched event types", () => {
  assert.equal(isCareplusOutboundBodyAllowed("not json"), false);
  assert.equal(isCareplusOutboundBodyAllowed("null"), false);
  assert.equal(isCareplusOutboundBodyAllowed(JSON.stringify(onboarding), "job.completed"), false);
  assert.equal(isCareplusOutboundBodyAllowed(JSON.stringify({ eventType: "activity.completed" })), false);
});

import {verifiedWorker} from '../lib/integrations/careplus/outbound-policy';
test('only a unique active verified worker can be matched at visit time',()=>{
 const row={businessId:'b',id:'1',bmsStaffUid:'u',bmsStaffName:null,careplusStaffId:'c',mappingRevision:1,status:'active' as const,verifiedAt:10,verifiedBy:'owner'};
 assert.equal(verifiedWorker([row],11,'u'),'c');
 assert.equal(verifiedWorker([row],11,undefined,'c'),'c');
 assert.equal(verifiedWorker([row],9,'u'),undefined);
 assert.equal(verifiedWorker([{...row,status:'revoked'}],11,'u'),undefined);
 assert.equal(verifiedWorker([row,{...row,bmsStaffUid:'v'}],11,'u'),undefined);
 const event={eventType:'job.completed',eventId:'visit-v1-j',jobId:'j',customerId:'p',staffId:'c',title:'Completed visit reference'};
 assert.ok(isCareplusOutboundPayloadAllowed(event));
 assert.ok(!isCareplusOutboundPayloadAllowed({...event,notes:'private'}));
 assert.ok(!isCareplusOutboundPayloadAllowed({...event,jobId:'training-j',eventId:'visit-v1-training-j'}));
});
