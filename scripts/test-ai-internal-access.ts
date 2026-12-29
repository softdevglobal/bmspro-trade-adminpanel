import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Runtime supports hooks; app typings target Node 20.
import { registerHooks } from "node:module";
import { mkdtempSync,writeFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const state={ role:"owner",profile:{role:"owner",businessId:"tenant-a"} as Record<string,unknown>|undefined,
  business:{isActive:true,ownerUid:"owner-a"} as Record<string,unknown>,runs:0,aiPackage:true };
(globalThis as typeof globalThis & {__internalAiFixture:typeof state}).__internalAiFixture=state;
const folder=mkdtempSync(join(tmpdir(),"trade-internal-ai-")),path=join(folder,"fixture.cjs");
writeFileSync(path,`
exports.requireBusinessMember=async req=>req.headers.get('authorization')==='Bearer fixture'
 ? {ok:true,uid:'owner-a',businessId:'tenant-a',role:globalThis.__internalAiFixture.role}
 : {ok:false,status:401,error:'Sign in.'};
exports.adminDb={collection:name=>({doc:()=>({get:async()=>({data:()=>name==='users'?globalThis.__internalAiFixture.profile:globalThis.__internalAiFixture.business})})})};
exports.hasActiveAiPackage=async()=>globalThis.__internalAiFixture.aiPackage;
exports.listOverdueInvoices=async auth=>{globalThis.__internalAiFixture.runs++;return {businessId:auth.businessId};};
exports.notifyOverdueInvoice=async()=>{throw Error('not under test');};
exports.draftAcceptedQuotationInvoice=async()=>{throw Error('not under test');};
`);
const replaced=new Set(["@/lib/firebase/admin","@/lib/ai/package-access","@/lib/onboarding/server","@/lib/ai/mcp/tools/invoice.tools","@/lib/ai/mcp/tools/overdue-invoice.tools"]);
const hook=registerHooks({resolve(specifier:string,context:unknown,next:(specifier:string,context:unknown)=>unknown){
  return replaced.has(specifier)?{url:pathToFileURL(path).href,format:"commonjs",shortCircuit:true}:next(specifier,context);
}});
const request=()=>new Request("http://localhost/api/ai/internal-mcp",{method:"POST",headers:{
  Authorization:"Bearer fixture","Content-Type":"application/json",Accept:"application/json, text/event-stream",
},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"list_overdue_invoices",arguments:{}}})});

test("internal invoice tools reject stale roles, tenant switches and lost ownership before execution",async(t)=>{
  t.after(()=>{hook.deregister();rmSync(folder,{recursive:true,force:true});});
  const {POST}=await import("../app/api/ai/internal-mcp/route");
  for(const profile of [undefined,{role:"staff",businessId:"tenant-a"},{role:"owner",businessId:"tenant-b"},
    {role:"owner",businessId:"tenant-a",disabled:true}]) {
    state.profile=profile;assert.equal((await POST(request())).status,403);
  }
  state.profile={role:"owner",businessId:"tenant-a"};state.business.ownerUid="another-owner";
  assert.equal((await POST(request())).status,403);assert.equal(state.runs,0);
  state.business.ownerUid="owner-a";
  // A current owner still needs an active AI package with minutes left.
  state.aiPackage=false;assert.equal((await POST(request())).status,403);assert.equal(state.runs,0);
  state.aiPackage=true;
  const response=await POST(request());assert.equal(response.status,200);
  assert.equal((await response.json()).result.isError,undefined);assert.equal(state.runs,1);
  state.role="admin";state.profile={role:"admin",businessId:"tenant-a"};
  assert.equal((await POST(request())).status,200);assert.equal(state.runs,2);
  state.role="staff";state.profile={role:"staff",businessId:"tenant-a"};
  assert.equal((await POST(request())).status,403);assert.equal(state.runs,2);
});
