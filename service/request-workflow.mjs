import {createEmailVerification} from './email-verification.mjs';

// Dependency-injected orchestration. Production adapters and credentials are supplied
// only by a separately qualified runtime entrypoint.
export function createWorkflow({
  store,validate,mail,membership,ownerRecipient,adminOrigin,now=Date.now,
  verificationSecret,eligibility,identity,
}) {
  if(!ownerRecipient||typeof mail?.send!=='function'||
     typeof membership?.hasMember!=='function'||typeof membership?.addMember!=='function')
    throw new Error('All private adapters and fixed recipient are required.');
  const verification=verificationSecret
    ?createEmailVerification({store,mail,secret:verificationSecret,now})
    :null;

  async function notifyOwner(id) {
    const row=store.get(id);
    if(!row||row.notification==='sent')return;
    const link=new URL('/requests/'+id,adminOrigin).href;
    let accepted=false;
    try {
      accepted=await mail.send({
        to:ownerRecipient,
        subject:'WhiteTree Realms — whitelist request',
        text:'World: '+row.realm_id+'\nEdition: '+row.edition+
          '\nUsername: '+row.username+
          (row.email_verified_at&&row.applicant_email?'\nVerified email: '+row.applicant_email:'')+
          '\nReason: '+row.reason+'\nReview privately: '+link,
      })===true;
    } catch {/* Durable request remains available for private review. */}
    store.recordNotification(id,accepted?'sent':'failed');
  }

  async function apply(id) {
    const request=store.claim(id);
    if(!request)return 'unavailable';
    const target={realmId:request.realmId,edition:request.edition,username:request.username,reason:request.reason};
    let outcome='failed';
    try {
      const existing=await membership.hasMember(target);
      if(existing===true)outcome='applied';
      else if(existing===false) {
        outcome='uncertain';
        try {await membership.addMember(target);} catch {/* Verify actual membership below. */}
        if(await membership.hasMember(target)===true)outcome='applied';
      }
    } catch {/* Preserve failed-before-mutation or uncertain-after-mutation. */}
    if(!store.finish(id,outcome))throw new Error('Claim state changed.');
    return outcome;
  }

  async function advance(id) {
    const row=store.get(id);
    if(!row||row.state!=='pending')return 'unavailable';
    if(row.email_verification_required===1&&row.email_verified_at===null)return 'verification_required';
    let request;
    try {
      request=validate({
        realmId:row.realm_id,edition:row.edition,username:row.username,reason:row.reason,
        ...(row.applicant_email?{email:row.applicant_email}:{}),
      });
    } catch {
      store.reject(id);
      return 'policy_changed';
    }
    if(request.approvalMode!==row.approval_mode||request.eligibilityMode!==row.eligibility_mode||
       request.emailVerification!==(row.email_verification_required?'required':'disabled')) {
      store.reject(id);
      return 'policy_changed';
    }
    if(request.eligibilityMode==='configured') {
      if(typeof eligibility?.isEligible!=='function') {
        const claimed=store.claim(id);
        if(claimed)store.finish(id,'failed');
        return 'eligibility_unavailable';
      }
      try {
        if(await eligibility.isEligible(request)!==true) {
          store.reject(id);
          return 'ineligible';
        }
      } catch {
        const claimed=store.claim(id);
        if(claimed)store.finish(id,'failed');
        return 'unavailable';
      }
    }
    if(request.approvalMode==='manual') {
      await notifyOwner(id);
      return 'pending_approval';
    }
    if(typeof identity?.isBound!=='function') {
      const claimed=store.claim(id);
      if(claimed)store.finish(id,'failed');
      return 'automatic_unavailable';
    }
    try {
      if(await identity.isBound(request)!==true) {
        store.reject(id);
        return 'identity_required';
      }
    } catch {
      const claimed=store.claim(id);
      if(claimed)store.finish(id,'failed');
      return 'unavailable';
    }
    return apply(id);
  }

  return {
    async submit(input) {
      const request=validate(input);
      if(request.emailVerification==='required'&&!verification)
        return {status:'verification_unavailable'};
      if(request.eligibilityMode==='configured'&&typeof eligibility?.isEligible!=='function')
        return {status:'eligibility_unavailable'};
      if(request.approvalMode==='automatic'&&typeof identity?.isBound!=='function')
        return {status:'automatic_unavailable'};
      const created=store.submit(request);
      if(created.result!=='created')return {status:created.result};
      if(request.emailVerification==='required') {
        const sent=await verification.send(created.id,request.email);
        return {
          status:sent==='sent'?'verification_required':'verification_delivery_failed',
          requestId:created.id,
        };
      }
      return {status:await advance(created.id)};
    },
    async verifyEmail(id,code) {
      if(!verification)return {status:'verification_unavailable'};
      const result=verification.verify(id,code);
      if(result!=='verified')return {status:result};
      return {status:await advance(id)};
    },
    async resendEmail(id) {
      if(!verification)return {status:'verification_unavailable'};
      const row=store.get(id);
      if(!row||!row.applicant_email)return {status:'unavailable'};
      const result=await verification.send(id,row.applicant_email);
      return {status:result==='sent'?'verification_sent':result};
    },
    async approve(id) {
      const row=store.get(id);
      if(!row||row.approval_mode!=='manual')return 'unavailable';
      return apply(id);
    },
    reject(id) {
      const row=store.get(id);
      if(!row||row.approval_mode!=='manual')return 'unavailable';
      return store.reject(id)?'rejected':'unavailable';
    },
    async reconcile(id) {
      const row=store.get(id);
      if(!row||row.state!=='uncertain')return 'unavailable';
      const request=validate({
        realmId:row.realm_id,edition:row.edition,username:row.username,reason:row.reason,
        ...(row.applicant_email?{email:row.applicant_email}:{}),
      });
      let confirmed=false;
      try {
        confirmed=await membership.hasMember({
          realmId:request.realmId,edition:request.edition,username:request.username,reason:request.reason,
        })===true;
      } catch {/* Remain uncertain. */}
      return confirmed&&store.confirmUncertain(id)?'applied':'uncertain';
    },
  };
}
