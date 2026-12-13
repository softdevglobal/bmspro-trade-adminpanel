import {createHash,createHmac} from 'node:crypto';
import {requireBusinessMember} from '@/lib/onboarding/server';
import {adminDb} from '@/lib/firebase/admin';
import {FieldValue} from 'firebase-admin/firestore';
import {getCareplusMasterSecret,getCareplusSecretForBusiness,deriveCareplusBusinessSecret} from '@/lib/integrations/careplus/config';
const reply=(error:string,status=409)=>Response.json({error},{status});
export async function POST(req:Request){
 const a=await requireBusinessMember(req);
 if(!a.ok||a.role!=='owner'||!a.email)return reply('Sign in as the Trade business owner.',403);
 const businessId=a.businessId;
 const master=getCareplusMasterSecret();
 if(!master||deriveCareplusBusinessSecret(master,businessId)!==getCareplusSecretForBusiness(businessId))return reply('Ask support to check signing configuration.',503);
 const {code}=await req.json().catch(()=>({}))||{};
 if(typeof code!=='string'||!/^[\w-]{24}$/.test(code))return reply('Enter a current CarePlus code.',400);
 const business=adminDb.collection('businesses').doc(businessId);
 const links=adminDb.collection('careplus_integrations');
 const ref=links.doc(businessId);
 const b=(await business.get()).data();
 if(!b?.businessName||b.ownerUid!==a.uid)return reply('Only the business owner may connect.',403);
 if((await ref.get()).exists)return reply('A mapping already exists. Ask support to review it.');
 const email=createHash('sha256').update(a.email.trim().toLowerCase()).digest('hex');
 const body=JSON.stringify({businessId,email,name:b.businessName,time:Date.now(),code});
 try{
 const result=await fetch('https://careplus.bmspros.com.au/api/trade-pair',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','x-pair-signature':createHmac('sha256',master).update('trade-pair-v1:'+body).digest('hex')},body,signal:AbortSignal.timeout(12000)});
 const data=await result.json();
 if(!result.ok)return reply(data.error||'Check the owner email and business name.');
 const id=data.provider;
 if(typeof id!=='string'||!/^[\w-]{1,128}$/.test(id))return reply('Invalid response.');
 await adminDb.runTransaction(async tx=>{
 const current=(await tx.get(business)).data();
 const other=await tx.get(links.where('careplusProviderId','==',id));
 if(current?.ownerUid!==a.uid||current.businessName!==b.businessName||(await tx.get(ref)).exists||other.docs.some(d=>d.data().status==='active'))throw Error('Conflict');
 tx.create(ref,{businessId,businessName:b.businessName,careplusProviderId:id,status:'active',mappingRevision:1,verifiedBy:a.uid,verifiedAt:FieldValue.serverTimestamp(),createdAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp(),visitSyncFrom:FieldValue.serverTimestamp()});
 });
 return Response.json({connected:true});
 }catch{return reply('Could not confirm both connections. Refresh and check the link before retrying.')}
}
