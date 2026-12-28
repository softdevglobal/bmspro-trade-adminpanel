import assert from "node:assert/strict";
import test from "node:test";
import { accountProfileAllowed, aiMemberProfileAllowed, assertAccountAccess, currentBusinessMember } from "../lib/auth/access-state";
import { POST as phoneBriefing } from "../app/api/ai/callbacks/owner-briefing/route";

const blocked = [{disabled:true},{suspended:true},{isActive:false},{status:"disabled"},{status:"inactive"},
  {status:"suspended"},{activationRequired:true},{mustChangePassword:true},{emailVerificationRequired:true}];
test("current account state blocks stale tokens for every supported suspension/activation field",async()=>{
  for(const state of blocked) {
    assert.equal(accountProfileAllowed(state),false);
    for(const profiles of [[state,undefined],[undefined,state]])
      await assert.rejects(assertAccountAccess({role:"owner",businessId:"tenant-a"},profiles,async()=>({isActive:true})));
  }
  await assert.rejects(assertAccountAccess({role:"pending_owner"},[],async()=>({})));
});
test("tenant links from token and either profile are checked and deduplicated",async()=>{
  for(const state of [{status:"suspended"},{isActive:false},{disabled:true},{suspended:true},undefined]) {
    for(const [claims,profiles] of [
      [{businessId:"tenant-a"},[]], [{},[{businessId:"tenant-a"}]], [{},[undefined,{registeredBusinessId:"tenant-a"}]],
    ] as const) await assert.rejects(assertAccountAccess(claims,[...profiles],async()=>state));
  }
  const reads:string[]=[];
  await assertAccountAccess({businessId:"tenant-a"},[{businessId:"tenant-a"},{registeredBusinessId:"tenant-a"}],async id=>{reads.push(id);return {status:"active",isActive:true};});
  assert.deepEqual(reads,["tenant-a"]);
  for(const id of ["../other","..",42]) await assert.rejects(assertAccountAccess({businessId:id},[],async()=>({})));
});
test("AI roles require current matching membership, not stale owner or tenant claims",()=>{
  const actor={businessId:"tenant-a",role:"owner"};
  assert.equal(aiMemberProfileAllowed(actor,{...actor,isActive:true}),true);
  assert.equal(aiMemberProfileAllowed(actor,{...actor,role:"business_owner"}),true);
  for(const profile of [undefined,{...actor,role:"staff"},{...actor,businessId:"tenant-b"},...blocked.map(state=>({...actor,...state}))])
    assert.equal(aiMemberProfileAllowed(actor,profile),false);
});
test("business access uses the current role and tenant, and rejects old claims",async()=>{
  const profile={businessId:"tenant-a",role:"staff",isActive:true};
  assert.deepEqual(currentBusinessMember({role:"staff",businessId:"tenant-a"},profile),
    {businessId:"tenant-a",role:"staff"});
  for(const claims of [{role:"owner",businessId:"tenant-a"},{role:"staff",businessId:"tenant-b"}]) {
    assert.equal(currentBusinessMember(claims,profile),null);
    await assert.rejects(assertAccountAccess(claims,[profile],async()=>({isActive:true})));
  }
  assert.equal(currentBusinessMember({role:"owner",businessId:"tenant-a"},undefined),null);
  assert.equal(currentBusinessMember({role:"owner",businessId:"tenant-a"},{...profile,role:"owner",disabled:true}),null);
  assert.equal(currentBusinessMember({},profile)?.role,"staff");
});
test("phone briefing route never exposes general private business reports",async()=>{
  for(const route of [phoneBriefing]) {
    const response=route();assert.equal(response.status,403);
    assert.deepEqual(await response.json(),{status:"UNAVAILABLE",code:"OWNER_SIGN_IN_REQUIRED"});
  }
});
