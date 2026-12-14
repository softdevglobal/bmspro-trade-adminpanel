import {PDFDocument,StandardFonts} from 'pdf-lib';
import {createHash} from 'node:crypto';
import {adminDb} from '@/lib/firebase/admin';
import {uploadCareplusEvidenceFile} from '@/lib/onboarding/services/upload';
import {enqueueCareplusJobCompleted,enqueueCareplusRecord} from './enqueue';
import {CAREPLUS_CUSTOMER_MAPPINGS_COLLECTION, CAREPLUS_OUTBOX_COLLECTION} from './constants';
import {fetchCareplusReceipt} from './client';
import {FieldValue} from 'firebase-admin/firestore';
export async function trainingVisit(businessId:string,provider:string,uid:string,finish:boolean){
 const today=Date.now();
 const refFor=(date:number)=>createHash('sha256').update(JSON.stringify([businessId,provider,new Date(date).toISOString().slice(0,10)])).digest('hex').slice(0,24);
 let ref=refFor(today);
 if(finish){
  const all=adminDb.collection('careplus_training_visits');
  const current=await all.doc('training-'+ref).get();
  if(!current.exists){
   const previous=refFor(today-86400000);
   const last=(await all.doc('training-'+previous).get()).data();
   if(!last||last.uid!==uid||last.provider!==provider||last.businessId!==businessId||!Number.isFinite(last.started)||today-last.started>86400000)return {message:'Start a training visit before finishing.'};
   ref=previous;
  }
 }
 const id='training-'+ref,customerId='demo-'+ref,participant='simulation-'+ref;
 const visits=adminDb.collection('careplus_training_visits').doc(id),link=adminDb.collection(CAREPLUS_CUSTOMER_MAPPINGS_COLLECTION).doc(businessId+'_'+customerId);
 const v=await adminDb.runTransaction(async tx=>{
 const current=(await tx.get(visits)).data();
 if(!current){
 if(finish||(await tx.get(link)).exists)throw Error('Start a fresh test.');
 tx.create(link,{businessId,bmsCustomerId:customerId,bmsCustomerName:'TRAINING ONLY',careplusParticipantId:participant,status:'active',mappingRevision:1,verifiedBy:uid,verifiedAt:FieldValue.serverTimestamp(),training:true});
 tx.create(visits,{businessId,provider,uid,started:Date.now(),training:true,status:'started'});
 return null;
 }
 if(current.uid!==uid||current.provider!==provider||current.businessId!==businessId)throw Error('Different owner.');
 if(!finish)return null;
 const ended=current.ended||Date.now();
 if(!current.ended)tx.update(visits,{ended,status:'completed'});
 return {started:current.started as number,ended:ended as number};
 });
 if(!v)return {message:'Training visit ready. Rehearse a request to stop, then finish to test delivery.'};
 const box=adminDb.collection(CAREPLUS_OUTBOX_COLLECTION);
 const job=await enqueueCareplusJobCompleted({businessId,id,bookingCode:null,serviceName:'Simulation only',customRequest:null,customerId,assignedTo:null,visitStartedAt:v.started,visitEndedAt:v.ended});
 const sent=(await box.doc('visit-v1-'+id).get()).data();
 if(sent?.status!=='sent')return {message:'Training visit status: '+(sent?.status||job)+'. Check delivery before attaching.'};
 const eventId='bms-'+id+'-evidence.attached-v1';
 if(!(await box.doc(eventId).get()).exists){
 const pdf=await PDFDocument.create(),page=pdf.addPage([595,842]),font=await pdf.embedFont(StandardFonts.Helvetica);
 pdf.setTitle('Training only - visit delivery check');
 const lines=['TRAINING ONLY     /     BMS PRO TRADE + CAREPLUS','Visit and attachment delivery check','Simulation only. No personal care, billing, signature or claim.', 'Reference: '+id,'Start (UTC): '+new Date(v.started).toISOString(),'Finish (UTC): '+new Date(v.ended).toISOString(),'Scenario: A person asks to stop during assistance.','Practice prompt: Stop, check safety and privacy, ask what they prefer.','This file verifies delivery only. It is not proof of care or worker competence.'];
 lines.forEach((l,i)=>page.drawText(l,{font,size:i===1?21:11,x:46,y:775-i*52}));
 const up=await uploadCareplusEvidenceFile(Buffer.from(await pdf.save()),'application/pdf',{businessId,filename:'TEST-'+id+'.pdf'});
 if(!up.ok)return {message:'Visit sent. '+up.error};
 await enqueueCareplusRecord({businessId,eventId,eventType:'evidence.attached',occurredAt:new Date(v.ended).toISOString(),source:{recordId:id,jobId:id,revision:1,staffId:uid},record:{title:'TEST · Training visit attachment '+ref,filename:up.filename,fileUrl:up.fileUrl,sha256:up.sha256,byteSize:up.byteSize,category:'Audit evidence'}},id);
 }
 const stored=(await box.doc(eventId).get()).data();
 if(!stored?.careplusRecordId)return {message:'Visit sent. File: '+(stored?.lastErrorCode||stored?.status||'check the outbox')};
 const receipt=await fetchCareplusReceipt({businessId,eventId});
 if(receipt.eventId!==eventId||receipt.careplusRecordId!==stored.careplusRecordId||receipt.status!=='pending_review')return {message:'Check the attachment receipt in CarePlus.'};
 await visits.update({receipt:receipt.careplusRecordId,status:'received'});
 return {message:'Visit sent and attachment verified in CarePlus. Training reference '+id+'. Review the PDF in Documents.'};
}
