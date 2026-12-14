import type {Realm} from './registry.js';
import {eligibleEditions,eligibleRealms,requestEditions,validateRequest,type Edition} from './request-policy.js';

function option(value:string,label:string):HTMLOptionElement {
  const node=document.createElement('option');node.value=value;node.textContent=label;return node;
}

export function renderRequestForm(
  host:HTMLElement,entries:readonly Realm[],supported:readonly Edition[]=requestEditions,apiOrigin:string|null=null,
) {
  host.replaceChildren();
  let apiBase:string|null=null;
  if(apiOrigin) {
    try {const url=new URL(apiOrigin);if(url.protocol==='https:'&&url.origin===apiOrigin)apiBase=url.origin;}
    catch {/* Unavailable until valid deployment configuration. */}
  }
  const worlds=eligibleRealms(entries,supported);
  const note=document.createElement('p');
  note.textContent=worlds.length
    ?apiBase?'Request access from the administrator.':'Online access requests are not available yet. Contact the administrator to join.'
    :'No worlds are currently accepting access requests.';
  note.setAttribute('role','status');host.append(note);
  if(!worlds.length)return;

  const form=document.createElement('form');
  let currentEdition:Edition|null=null,sending=false,pendingVerificationId:string|null=null,completed=false;
  const world=document.createElement('select');world.id='request-world';
  world.append(...worlds.map(realm=>option(realm.id,realm.name)));
  const worldLabel=document.createElement('label');worldLabel.htmlFor=world.id;worldLabel.textContent='World';
  const editions=document.createElement('div');
  const usernameLabel=document.createElement('label');usernameLabel.htmlFor='request-username';
  const username=document.createElement('input');username.id='request-username';username.autocomplete='off';username.required=true;
  const emailWrap=document.createElement('div');
  const emailLabel=document.createElement('label');emailLabel.htmlFor='request-email';emailLabel.textContent='Email address';
  const email=document.createElement('input');email.id='request-email';email.type='email';email.autocomplete='email';email.maxLength=254;
  emailWrap.append(emailLabel,email);
  const reasonLabel=document.createElement('label');reasonLabel.htmlFor='request-reason';reasonLabel.textContent='Reason for joining (optional)';
  const reason=document.createElement('textarea');reason.id='request-reason';reason.maxLength=240;
  const codeWrap=document.createElement('div');codeWrap.hidden=true;
  const codeLabel=document.createElement('label');codeLabel.htmlFor='request-verification-code';codeLabel.textContent='Email verification code';
  const code=document.createElement('input');code.id='request-verification-code';code.inputMode='numeric';code.autocomplete='one-time-code';code.maxLength=6;
  codeWrap.append(codeLabel,code);
  const submit=document.createElement('button');submit.type='submit';submit.disabled=!apiBase;submit.textContent=apiBase?'Request access':'Requests unavailable';
  const resend=document.createElement('button');resend.type='button';resend.hidden=true;resend.disabled=!apiBase;resend.textContent='Resend verification code';
  const originalControls=[world,username,email,reason,submit];
  function lockOriginal(locked:boolean) {for(const control of originalControls)control.disabled=locked||!apiBase;}
  function setEdition(edition:Edition) {
    currentEdition=edition;username.value='';
    usernameLabel.textContent=edition==='Java'?'Minecraft username':'Xbox gamertag';
    if(edition==='Java')username.maxLength=16;else username.removeAttribute('maxlength');
  }
  function changeWorld() {
    const realm=worlds.find(entry=>entry.id===world.value);if(!realm)return;
    const allowed=eligibleEditions(realm,supported);editions.replaceChildren();reason.value='';email.value='';
    const emailRequired=realm.accessPolicy.emailVerification==='required';
    if(emailRequired&&!emailWrap.isConnected)form.insertBefore(emailWrap,reasonLabel);
    if(!emailRequired&&emailWrap.isConnected)emailWrap.remove();
    email.required=emailRequired;
    const first=allowed[0];if(!first)return;
    if(allowed.length===1) {
      const fixed=document.createElement('p');fixed.textContent='Edition: '+first;editions.append(fixed);
    } else {
      const label=document.createElement('label');label.htmlFor='request-edition';label.textContent='Edition';
      const selector=document.createElement('select');selector.id=label.htmlFor;
      selector.append(...allowed.map(edition=>option(edition,edition)));
      selector.addEventListener('change',()=>{const selected=allowed.find(edition=>edition===selector.value);if(selected)setEdition(selected);});
      editions.append(label,selector);
    }
    setEdition(first);
  }
  async function post(path:string,payload:Record<string,string>={}) {
    if(!apiBase)throw new Error('Unavailable');
    const response=await fetch(apiBase+path,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),
      credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000),
    });
    const data=await response.json().catch(()=>({status:'unavailable'}));
    return {response,data};
  }
  function finish(message:string) {
    completed=true;note.textContent=message;lockOriginal(true);code.disabled=true;resend.disabled=true;submit.disabled=true;
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(!apiBase||sending||completed)return;
    sending=true;submit.disabled=true;resend.disabled=true;
    try {
      if(pendingVerificationId) {
        const {response,data}=await post('/requests/'+pendingVerificationId+'/verify',{code:code.value.trim()});
        if(response.ok&&data.status==='pending_approval')finish('Email verified. Your request is awaiting administrator approval; access is not yet granted.');
        else if(response.ok&&data.status==='applied')finish('Your access has been approved. You can now join the server.');
        else if(data.status==='invalid')note.textContent='That code is incorrect. Check it and try again.';
        else if(data.status==='expired')note.textContent='That code expired. Request a new one.';
        else if(data.status==='locked')note.textContent='Too many incorrect codes. Wait for the cooldown, then request a new code.';
        else if(data.status==='already_verified')finish('Your email is already verified. Contact the administrator if your request is still pending.');
        else note.textContent='Verification could not be completed. Contact the administrator if this continues.';
        return;
      }
      const realm=worlds.find(entry=>entry.id===world.value);if(!realm||!currentEdition)return;
      const validated=validateRequest({
        realmId:world.value,edition:currentEdition,username:username.value,reason:reason.value,
        ...(realm.accessPolicy.emailVerification==='required'?{email:email.value}:{}),
      },entries);
      const request={realmId:validated.realmId,edition:validated.edition,username:validated.username,reason:validated.reason,
        ...(validated.email?{email:validated.email}:{})};
      note.textContent='Submitting…';
      const {response,data}=await post('/requests',request);
      if(data.status==='verification_required'||data.status==='verification_delivery_failed') {
        pendingVerificationId=data.requestId;codeWrap.hidden=false;resend.hidden=false;code.required=true;
        lockOriginal(true);
        note.textContent=data.status==='verification_required'
          ?'We sent a verification code to your email. Enter it below; it expires in 10 minutes.'
          :'We could not confirm email delivery. Request another code after the cooldown.';
        return;
      }
      if(data.status==='pending_approval')finish('Request received. Await administrator review; access is not yet granted.');
      else if(data.status==='applied')finish('Your access has been approved. You can now join the server.');
      else if(data.status==='ineligible')finish('This request does not meet the configured eligibility requirements.');
      else if(data.status==='identity_required')finish('Your Minecraft identity must be linked before automatic access can be granted. Contact the administrator.');
      else if(response.status===429)note.textContent='Too many requests. Try again later.';
      else if(data.status==='already_received')finish('A request for this account is already recorded. Contact the administrator if you need help.');
      else note.textContent='Request could not be confirmed. The service may be unavailable.';
    } catch {note.textContent='Request could not be confirmed. Check your details or contact the administrator.';}
    finally {
      sending=false;
      if(!completed) {
        if(!pendingVerificationId)submit.disabled=!apiBase;
        if(pendingVerificationId&&!codeWrap.hidden){code.disabled=false;resend.disabled=false;submit.disabled=false;}
      }
    }
  });
  resend.addEventListener('click',async()=>{
    if(!apiBase||!pendingVerificationId||sending||completed)return;
    sending=true;resend.disabled=true;
    try {
      const {response,data}=await post('/requests/'+pendingVerificationId+'/resend');
      if(response.ok&&data.status==='verification_sent')note.textContent='A new verification code has been sent.';
      else if(data.status==='cooldown')note.textContent='Please wait 60 seconds between code requests.';
      else if(data.status==='rate_limited')finish('The verification resend limit was reached. Please contact the administrator.');
      else note.textContent='A new code could not be sent. Try again later.';
    } catch {note.textContent='The verification service is unavailable.';}
    finally {sending=false;if(!completed)resend.disabled=false;}
  });
  world.addEventListener('change',changeWorld);
  form.append(worldLabel,world,editions,usernameLabel,username,reasonLabel,reason,codeWrap,submit,resend);
  host.append(form);changeWorld();lockOriginal(false);
}
