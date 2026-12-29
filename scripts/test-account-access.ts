import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
// @ts-expect-error Runtime supports hooks; app typings target Node 20.
import { registerHooks } from "node:module";

// The saved profile must match the token: same role and business.
const owner={role:"owner",businessId:"tenant-a"};
const state={ user:{...owner} as Record<string,unknown>,customer:undefined as Record<string,unknown>|undefined,
  business:{isActive:true} as Record<string,unknown>|undefined, revocationChecked:false };
(globalThis as typeof globalThis & { __accountAccessFixture:typeof state }).__accountAccessFixture=state;
const fixture=`
exports.adminAuth={verifyIdToken:async(token,revoked)=>{
 globalThis.__accountAccessFixture.revocationChecked=revoked;
 if(token!=='fixture-token')throw Error('invalid');return {uid:'fixture-user',role:'owner',businessId:'tenant-a'};
}};
exports.adminDb={collection:name=>({doc:()=>({get:async()=>({data:()=>{
 const s=globalThis.__accountAccessFixture;return name==='users'?s.user:name==='customers'?s.customer:s.business;
}})})})};`;
const directory=mkdtempSync(join(tmpdir(),"trade-account-access-"));
const path=join(directory,"firebase.cjs");writeFileSync(path,fixture);
const hook=registerHooks({resolve(specifier:string,context:unknown,next:(specifier:string,context:unknown)=>unknown){
  return specifier==="@/lib/firebase/admin"?{url:pathToFileURL(path).href,format:"commonjs",shortCircuit:true}:next(specifier,context);
}});

test("real shared token verifier checks revocation and current account/tenant state",async(t)=>{
  t.after(()=>{hook.deregister();rmSync(directory,{recursive:true,force:true});});
  const {verifyAccountIdToken}=await import("../lib/auth/account-access");
  assert.equal((await verifyAccountIdToken("fixture-token")).uid,"fixture-user");
  assert.equal(state.revocationChecked,true);
  state.user={...owner,disabled:true};await assert.rejects(verifyAccountIdToken("fixture-token"));
  // A token kept after moving to another business, or after a role change, is refused.
  state.user={...owner,businessId:"tenant-b"};await assert.rejects(verifyAccountIdToken("fixture-token"),/membership/);
  state.user={...owner,role:"staff"};await assert.rejects(verifyAccountIdToken("fixture-token"),/membership/);
  state.user=undefined as unknown as Record<string,unknown>;await assert.rejects(verifyAccountIdToken("fixture-token"),/membership/);
  state.user={...owner};state.customer={status:"suspended"};await assert.rejects(verifyAccountIdToken("fixture-token"));
  state.customer=undefined;state.business={status:"suspended"};await assert.rejects(verifyAccountIdToken("fixture-token"));
  state.business=undefined;await assert.rejects(verifyAccountIdToken("fixture-token"));
  state.business={isActive:true,status:"active"};assert.equal((await verifyAccountIdToken("fixture-token")).uid,"fixture-user");
  await assert.rejects(verifyAccountIdToken("invalid-token"));
});
