import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { RequestStore } from '../service/request-store.mjs';
import { validateRequest } from '../.test-build/request-policy.js';

const realm = {id:'synthetic',visible:true,availability:'active',acceptWhitelistRequests:true,editions:['Java'],accessPolicy:{emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'}};
const payload = {realmId:realm.id,edition:'Java',username:'Example_1',reason:'Friend'};
const DAY = 86_400_000;
const RETENTION = 30 * DAY;
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'realms-requests-'));
  const path = join(dir,'requests.sqlite');
  let now = 100000000;
  let policy = [realm];
  const validate = input=>validateRequest(input,policy);
  const clock = ()=>now;
  const store = new RequestStore(path,validate,clock);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  return {store,path,validate,clock,now:()=>now,advance:ms=>{now+=ms;},setPolicy:value=>{policy=[value];},disable:()=>{policy=[{...realm,acceptWhitelistRequests:false}];}};
}

test('durable requests, notification failure and duplicate suppression', t=>{
  const {store,path,validate,clock}=setup(t);
  const created=store.submit(payload);
  assert.equal(created.result,'created');
  assert.equal(store.get(created.id).state,'pending');
  assert.equal(store.submit({...payload,username:'example_1'}).result,'duplicate');
  assert.equal(store.recordNotification(created.id,'failed'),true);
  const second=new RequestStore(path,validate,clock);
  try {
    assert.equal(second.get(created.id).notification,'failed');
    assert.equal(second.recordNotification(created.id,'sent'),true);
    assert.equal(second.recordNotification(created.id,'failed'),false);
    assert.deepEqual(second.claim(created.id),{...payload,emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'});
    assert.equal(store.claim(created.id),null);
    assert.equal(second.reject(created.id),false);
    assert.equal(second.finish(created.id,'applied'),true);
    assert.equal(store.finish(created.id,'applied'),false);
    assert.equal(store.get(created.id).state,'applied');
  } finally {second.close();}
});

test('historical approval does not permanently suppress a new administrator-reviewed request',t=>{
  const {store}=setup(t);
  const first=store.submit(payload).id;
  assert.deepEqual(store.claim(first),{...payload,emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'});
  assert.equal(store.finish(first,'applied'),true);
  const second=store.submit(payload);
  assert.equal(second.result,'created');
  assert.notEqual(second.id,first);
  assert.equal(store.submit({...payload,username:'example_1'}).result,'duplicate');
});

test('policy changes, rejection, expiration and uncertain recovery deny execution',t=>{
  const {store,advance,disable}=setup(t);
  const a=store.submit(payload).id;
  assert.equal(store.reject(a),true);
  assert.equal(store.claim(a),null);
  const b=store.submit(payload).id;
  advance(86400000);
  assert.equal(store.claim(b),null);
  assert.equal(store.get(b).state,'expired');
  const c=store.submit(payload).id;
  assert.deepEqual(store.claim(c),{...payload,emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'});
  assert.equal(store.recoverInterrupted(),1);
  assert.equal(store.get(c).state,'uncertain');
  assert.equal(store.claim(c),null);
  assert.equal(store.submit(payload).result,'duplicate');
  const d=store.submit({...payload,username:'Another'}).id;
  disable();
  assert.throws(()=>store.claim(d));
  assert.equal(store.get(d).state,'pending');
  assert.throws(()=>store.submit({...payload,username:'Third'}));
});

test('global intake cap survives another connection and rolls over',t=>{
  const {store,path,validate,clock,advance}=setup(t);
  for(let i=0;i<10;i++) assert.equal(store.submit({...payload,username:'Player'+i}).result,'created');
  const second=new RequestStore(path,validate,clock);
  try {
    assert.equal(second.submit({...payload,username:'Player10'}).result,'rate_limited');
    advance(600001);
    assert.equal(second.submit({...payload,username:'Player10'}).result,'created');
  } finally {second.close();}
});

test('review queue paginates all unresolved records and filters expired pending rows in SQL',t=>{
  const {store,advance}=setup(t);
  advance(86400001);
  for(let i=0;i<101;i++){
    if(i>0 && i%50===0) advance(86400001);
    else if(i>0 && i%10===0) advance(600001);
    const username='Player_'+i;
    const created=store.submit({...payload,username});
    assert.equal(created.result,'created');
    assert.deepEqual(store.claim(created.id),{...payload,username,emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'});
    store.recoverInterrupted();
  }
  const expiredPending = randomUUID();
  const now = store.now();
  store.db.prepare(
    "INSERT INTO requests (id,realm_id,edition,username,username_key,reason,created_at,expires_at,state,notification) " +
    "VALUES (?,?,?,?,?,?,?,?,'pending','failed')"
  ).run(expiredPending,realm.id,'Java','Expired_1','expired_1','',now-100,now-1);
  assert.equal(store.get(expiredPending).state,'pending');
  const page1=store.listReviewable();
  assert.equal(store.get(expiredPending).state,'expired');
  assert.ok(Number.isSafeInteger(store.get(expiredPending).finished_at));
  assert.equal(page1.items.length,100);
  assert.ok(page1.nextCursor);
  const page2=store.listReviewable({before:page1.nextCursor});
  assert.equal(page2.items.length,1);
  assert.equal(page2.nextCursor,null);
  assert.equal(new Set([...page1.items,...page2.items].map(row=>row.id)).size,101);
  assert.ok(![...page1.items,...page2.items].some(row=>row.id===expiredPending));
  assert.throws(()=>store.listReviewable({before:{createdAt:1,id:'invalid'}}));
});


test('terminal retention starts at final transition, not request creation',t=>{
  const {store,advance,now}=setup(t);
  const id=store.submit({...payload,username:'Retention_1'}).id;
  assert.deepEqual(store.claim(id),{...payload,username:'Retention_1',emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'});
  advance(20*DAY);
  assert.equal(store.finish(id,'applied'),true);
  const finishedAt=now();
  assert.equal(store.get(id).finished_at,finishedAt);
  advance(RETENTION-1);
  assert.equal(store.maintain().deleted,0);
  assert.ok(store.get(id));
  advance(1);
  assert.equal(store.maintain().deleted,1);
  assert.equal(store.get(id),undefined);
});

test('rejected, failed and expired records are purged while unresolved work is retained',t=>{
  const {store,advance,now}=setup(t);
  const rejected=store.submit({...payload,username:'Reject_1'}).id;
  assert.equal(store.reject(rejected),true);
  assert.equal(store.get(rejected).finished_at,now());

  const failed=store.submit({...payload,username:'Failed_1'}).id;
  assert.deepEqual(store.claim(failed),{...payload,username:'Failed_1',emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'});
  advance(2*DAY);
  assert.equal(store.finish(failed,'failed'),true);
  assert.equal(store.get(failed).finished_at,now());

  const expired=store.submit({...payload,username:'Expired_1'}).id;
  advance(DAY+1);
  store.maintain();
  const expiredAt=now();
  assert.equal(store.get(expired).state,'expired');
  assert.equal(store.get(expired).finished_at,expiredAt);

  const uncertain=store.submit({...payload,username:'Uncertain_1'}).id;
  assert.deepEqual(store.claim(uncertain),{...payload,username:'Uncertain_1',emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'});
  assert.equal(store.recoverInterrupted(),1);
  assert.equal(store.get(uncertain).finished_at,null);

  const applying=store.submit({...payload,username:'Applying_1'}).id;
  assert.deepEqual(store.claim(applying),{...payload,username:'Applying_1',emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'});

  advance(RETENTION-1);
  assert.equal(store.maintain().deleted,2);
  assert.equal(store.get(rejected),undefined);
  assert.equal(store.get(failed),undefined);
  assert.ok(store.get(expired));
  assert.equal(store.maintain().deleted,0);
  advance(1);
  assert.equal(store.maintain().deleted,1);
  assert.equal(store.get(expired),undefined);
  assert.equal(store.get(uncertain).state,'uncertain');
  assert.equal(store.get(applying).state,'applying');
});

test('uncertain requests start retention only after membership reconciliation',t=>{
  const {store,advance,now}=setup(t);
  const id=store.submit({...payload,username:'Reconcile_1'}).id;
  assert.deepEqual(store.claim(id),{...payload,username:'Reconcile_1',emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'});
  store.recoverInterrupted();
  advance(40*DAY);
  assert.equal(store.maintain().deleted,0);
  assert.equal(store.get(id).state,'uncertain');
  assert.equal(store.get(id).finished_at,null);
  assert.equal(store.confirmUncertain(id),true);
  assert.equal(store.get(id).state,'applied');
  assert.equal(store.get(id).finished_at,now());
  advance(RETENTION);
  assert.equal(store.maintain().deleted,1);
  assert.equal(store.get(id),undefined);
});

test('legacy terminal rows receive a one-time 30-day migration grace period',t=>{
  const dir=mkdtempSync(join(tmpdir(),'realms-legacy-'));
  const path=join(dir,'requests.sqlite');
  const id=randomUUID();
  const legacy=new DatabaseSync(path);
  legacy.exec([
    'CREATE TABLE requests (',
    'id TEXT PRIMARY KEY, realm_id TEXT NOT NULL, edition TEXT NOT NULL,',
    'username TEXT NOT NULL, username_key TEXT NOT NULL, reason TEXT NOT NULL,',
    'created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,',
    'state TEXT NOT NULL, notification TEXT NOT NULL',
    ');',
  ].join('\n'));
  legacy.prepare(
    "INSERT INTO requests (id,realm_id,edition,username,username_key,reason,created_at,expires_at,state,notification) " +
    "VALUES (?,?,?,?,?,?,?,?,'applied','sent')"
  ).run(id,realm.id,'Java','Legacy_1','legacy_1','',1,2);
  legacy.close();

  let now=100000000;
  const store=new RequestStore(path,input=>input,()=>now);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  assert.equal(store.get(id).finished_at,now);
  assert.equal(store.maintain().deleted,0);
  now+=RETENTION-1;
  assert.equal(store.maintain().deleted,0);
  now+=1;
  assert.equal(store.maintain().deleted,1);
  assert.equal(store.get(id),undefined);
});


test('unverified email requests cannot be reviewed or claimed until a one-time code is verified',t=>{
  const required={...realm,accessPolicy:{emailVerification:'required',approvalMode:'manual',eligibilityMode:'manual_review'}};
  const dir=mkdtempSync(join(tmpdir(),'realms-email-'));
  const path=join(dir,'requests.sqlite');
  let now=100000000;
  const validate=input=>validateRequest(input,[required]);
  const store=new RequestStore(path,validate,()=>now);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const request=validate({...payload,email:'Player@Example.test'});
  const id=store.submit(request).id;
  assert.equal(store.get(id).applicant_email,'player@example.test');
  assert.equal(store.get(id).email_verification_required,1);
  assert.equal(store.listReviewable().items.length,0);
  assert.equal(store.claim(id),null);
  const good='a'.repeat(64),bad='b'.repeat(64);
  assert.equal(store.issueEmailVerification(id,'player@example.test',good,now),'issued');
  assert.equal(store.issueEmailVerification(id,'player@example.test',good,now),'cooldown');
  assert.equal(store.verifyEmailVerification(id,bad,now),'invalid');
  assert.equal(store.get(id).email_verification_attempts,1);
  now+=60001;
  assert.equal(store.issueEmailVerification(id,'player@example.test',good,now),'issued');
  assert.equal(store.verifyEmailVerification(id,good,now),'verified');
  assert.equal(store.verifyEmailVerification(id,good,now),'already_verified');
  assert.equal(store.listReviewable().items.length,1);
  assert.equal(store.claim(id).email,'player@example.test');
});

test('email-disabled requests neither collect nor persist applicant email',t=>{
  const {store}=setup(t);
  assert.throws(()=>store.submit({...payload,email:'person@example.test'}));
  const id=store.submit(payload).id;
  assert.equal(store.get(id).applicant_email,null);
  assert.equal(store.get(id).email_verification_required,0);
});

test('email verification cannot outlive the 24-hour request window',t=>{
  const required={...realm,accessPolicy:{emailVerification:'required',approvalMode:'manual',eligibilityMode:'manual_review'}};
  const dir=mkdtempSync(join(tmpdir(),'realms-email-expiry-'));
  const path=join(dir,'requests.sqlite');
  let now=100000000;
  const validate=input=>validateRequest(input,[required]);
  const store=new RequestStore(path,validate,()=>now);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const id=store.submit(validate({...payload,email:'player@example.test'})).id;
  assert.equal(store.issueEmailVerification(id,'player@example.test','a'.repeat(64),now),'issued');
  now+=DAY+1;
  assert.equal(store.verifyEmailVerification(id,'a'.repeat(64),now),'expired');
  assert.equal(store.get(id).state,'expired');
});


test('eligibility policy changes invalidate existing requests before approval',t=>{
  const {store,setPolicy}=setup(t);
  const id=store.submit(payload).id;
  assert.equal(store.get(id).eligibility_mode,'manual_review');
  setPolicy({...realm,accessPolicy:{...realm.accessPolicy,eligibilityMode:'configured'}});
  assert.equal(store.claim(id),null);
  assert.equal(store.get(id).state,'pending');
});
