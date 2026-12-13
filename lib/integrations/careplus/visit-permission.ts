import {adminDb} from '@/lib/firebase/admin';
import {listCareplusCustomerMappings} from './mapping';
export async function permittedVisit(business:string,participant:string,when:number,customer?:string){
 if(!business||!participant||!Number.isFinite(when))return false;
 const m=(await adminDb.collection('careplus_integrations').doc(business).get()).data();
 const from=m?.visitSyncFrom?.toMillis?.();
 if(!m||m.status!=='active'||!from||when<from||when>Date.now()+60000)return false;
 const matches=(await listCareplusCustomerMappings(business)).filter(x=>x.status==='active'&&x.careplusParticipantId===participant);
 return matches.length===1&&!!matches[0].verifiedAt&&matches[0].verifiedAt<=when&&(!customer||matches[0].bmsCustomerId===customer);
}
