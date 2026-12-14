import {createEmailVerification} from './email-verification.mjs';

const DEFAULT_ADAPTER_TIMEOUT_MS = 5000;

function currentEligibilityRevision(eligibility, request) {
  if (!eligibility || typeof eligibility.isEligible !== 'function') return null;
  let rev;
  try {
    rev = typeof eligibility.policyRevision === 'function'
      ? eligibility.policyRevision(request)
      : eligibility.policyRevision;
  } catch {
    return null;
  }
  if (typeof rev !== 'string' || !rev.trim()) return null;
  return rev.trim();
}

async function runWithTimeout(fn, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Adapter check timed out.')), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Dependency-injected orchestration. Production adapters and credentials are supplied
// only by a separately qualified runtime entrypoint.
export function createWorkflow({
  store,validate,mail,membership,ownerRecipient,adminOrigin,now=Date.now,
  verificationSecret,eligibility,identity,
  eligibilityTimeoutMs=DEFAULT_ADAPTER_TIMEOUT_MS,
  identityTimeoutMs=DEFAULT_ADAPTER_TIMEOUT_MS,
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

  async function evaluateEligibility(id, request, { expectedRevision = null } = {}) {
    const generation = store.beginEligibilityEvaluation(id);
    if (!generation) return { ok: false, status: 'unavailable' };
    const revBefore = currentEligibilityRevision(eligibility, request);
    if (!revBefore) {
      store.recordEligibility(id, 'failed', null, { generation });
      return { ok: false, status: 'eligibility_unavailable' };
    }
    if (expectedRevision !== null && revBefore !== expectedRevision) {
      store.reject(id, { allowPendingEligibility: true, eligibilityGeneration: generation });
      return { ok: false, status: 'policy_changed' };
    }
    let eligible;
    try {
      eligible = await runWithTimeout(() => eligibility.isEligible(request), eligibilityTimeoutMs);
    } catch {
      store.recordEligibility(id, 'failed', revBefore, { generation });
      return { ok: false, status: 'unavailable' };
    }
    if (eligible === false) {
      store.recordEligibility(id, 'ineligible', revBefore, { generation });
      return { ok: false, status: 'ineligible' };
    }
    if (eligible !== true) {
      store.recordEligibility(id, 'failed', revBefore, { generation });
      return { ok: false, status: 'unavailable' };
    }
    const revAfter = currentEligibilityRevision(eligibility, request);
    if (!revAfter) {
      store.recordEligibility(id, 'failed', null, { generation });
      return { ok: false, status: 'eligibility_unavailable' };
    }
    if (revAfter !== revBefore || (expectedRevision !== null && revAfter !== expectedRevision)) {
      store.reject(id, { allowPendingEligibility: true, eligibilityGeneration: generation });
      return { ok: false, status: 'policy_changed' };
    }
    if (!store.recordEligibility(id, 'eligible', revAfter, { generation }))
      return { ok: false, status: 'unavailable' };
    return { ok: true, revision: revAfter, generation };
  }

  async function apply(id, { eligibilityPolicyRevision = null, eligibilityGeneration = null } = {}) {
    const request=store.claim(id, { eligibilityPolicyRevision, eligibilityGeneration });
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
      store.reject(id, { allowPendingEligibility: true });
      return 'policy_changed';
    }
    if(request.approvalMode!==row.approval_mode||request.eligibilityMode!==row.eligibility_mode||
       request.emailVerification!==(row.email_verification_required?'required':'disabled')) {
      store.reject(id, { allowPendingEligibility: true });
      return 'policy_changed';
    }
    let eligibilityPolicyRevision = null;
    let eligibilityGeneration = null;
    if(request.eligibilityMode==='configured') {
      const check = await evaluateEligibility(id, request);
      if(!check.ok) return check.status;
      eligibilityPolicyRevision = check.revision;
      eligibilityGeneration = check.generation;
    }
    if(request.approvalMode==='manual') {
      await notifyOwner(id);
      return 'pending_approval';
    }
    if(typeof identity?.isBound!=='function') {
      store.failPending(id, { eligibilityGeneration });
      return 'automatic_unavailable';
    }
    let bound;
    try {
      bound = await runWithTimeout(() => identity.isBound(request), identityTimeoutMs);
    } catch {
      store.failPending(id, { eligibilityGeneration });
      return 'unavailable';
    }
    if(bound===false) {
      store.reject(id, { allowPendingEligibility: true, eligibilityGeneration });
      return 'identity_required';
    }
    if(bound!==true) {
      store.failPending(id, { eligibilityGeneration });
      return 'unavailable';
    }
    if(request.eligibilityMode==='configured') {
      const currentRev = currentEligibilityRevision(eligibility, request);
      if(!currentRev) {
        store.failPending(id, { eligibilityGeneration });
        return 'eligibility_unavailable';
      }
      if(currentRev !== eligibilityPolicyRevision) {
        store.reject(id, { allowPendingEligibility: true, eligibilityGeneration });
        return 'policy_changed';
      }
    }
    return apply(id, { eligibilityPolicyRevision, eligibilityGeneration });
  }

  return {
    async submit(input) {
      const request=validate(input);
      if(request.emailVerification==='required'&&!verification)
        return {status:'verification_unavailable'};
      if(request.eligibilityMode==='configured'&&!currentEligibilityRevision(eligibility, request))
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
      if(!row||row.state!=='pending'||row.approval_mode!=='manual')return 'unavailable';
      if(row.email_verification_required===1&&row.email_verified_at===null)return 'unavailable';
      if(row.eligibility_mode==='configured') {
        if(row.eligibility_status!=='eligible'||row.eligibility_checked_at===null||!row.eligibility_policy_revision)
          return 'unavailable';
        const request=validate({
          realmId:row.realm_id,edition:row.edition,username:row.username,reason:row.reason,
          ...(row.applicant_email?{email:row.applicant_email}:{}),
        });
        if(request.approvalMode!==row.approval_mode||request.eligibilityMode!==row.eligibility_mode||
           request.emailVerification!==(row.email_verification_required?'required':'disabled'))
          return 'unavailable';
        const check=await evaluateEligibility(id, request, { expectedRevision: row.eligibility_policy_revision });
        if(!check.ok)return 'unavailable';
        return apply(id, { eligibilityPolicyRevision: check.revision, eligibilityGeneration: check.generation });
      }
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
