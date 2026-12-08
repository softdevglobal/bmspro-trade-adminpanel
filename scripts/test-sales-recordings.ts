import assert from "node:assert/strict";
import test from "node:test";
import { findSalesRecording } from "../lib/sales/recordings";
import { recordingFileForGrant } from "../lib/ai/calls/recordings";

test("Sales recordings reject ambiguous, inbound and wrong-destination CDRs; grants bind to one plan", async () => {
  const original = globalThis.fetch;
  const config = {origin:"https://pbx.example.test",username:"sales-recording-test",secret:"sales-recording-test-secret",trunks:["approved-trunk"]};
  const context = {leadId:"a".repeat(64),planId:"b".repeat(64),callId:"180d0d8f-4e19-43a1-b274-dd88a238b8e3",phone:"+61412345678",callerId:"0359111403",dialPrefix:"",answeredAt:100000,endedAt:120000};
  const row = {call_type:"Outbound",disposition:"ANSWERED",call_to_number:"61412345678",dst_trunk:"approved-trunk",dod_number:"0359111403",timestamp:95,ring_duration:5,talk_duration:20,record_file:"sales-test.wav"};
  let rows:Record<string,unknown>[] = [row];
  globalThis.fetch = async input => new Response(JSON.stringify(String(input).includes("get_token")
    ? {errcode:0,access_token:"test-token",access_token_expire_time:1800}
    : {errcode:0,total_number:rows.length,data:rows}),{headers:{"Content-Type":"application/json"}});
  try {
    const recording = await findSalesRecording(config,context,"sales:one-plan");
    assert.ok(recording);
    assert.equal(recordingFileForGrant(config,"sales:one-plan",recording.grant),"sales-test.wav");
    assert.equal(recordingFileForGrant(config,"sales:another-plan",recording.grant),null);
    for (const candidate of [
      [row,row],
      [{...row,call_to_number:"61499999999"}],
      [{...row,dst_trunk:"another-trunk"}],
      [{...row,dod_number:"0399999999"}],
      [{...row,timestamp:20}],
      [{...row,talk_duration:90}],
      [row,{...row,call_type:"Inbound"}],
      [{...row,record_file:"../private.wav"}],
    ]) {
      rows = candidate;
      assert.equal(await findSalesRecording(config,context,"sales:one-plan"),null);
    }
  } finally { globalThis.fetch = original; }
});
