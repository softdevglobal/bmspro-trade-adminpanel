import assert from "node:assert/strict";
import test from "node:test";
import { ownerPhoneToolDefinitions,parseOwnerPhoneTool } from "../lib/ai/calls/owner-phone-tools";
test("saved phone destinations cannot unlock any private owner tool",()=>{
  assert.deepEqual(ownerPhoneToolDefinitions(),[]);
  for(const name of ["list_missed_calls","list_invoices","get_day_activity","get_daily_summary","get_sophie_call_summaries","get_notified_inspection","confirm_owner_change"])
    assert.equal(parseOwnerPhoneTool(name,{ownerVerified:true,businessId:"business-a"}),null);
});
