import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RequestStore } from '../service/request-store.mjs';
import { validateRequest } from '../.test-build/request-policy.js';

const realm = {id:'synthetic',visible:true,availability:'active',acceptWhitelistRequests:true,editions:['Java']};
const payload = {realmId:realm.id,edition:'Java',username:'Example_1',reason:'Friend'};
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'realms-requests-'));
  const path = join(dir,'requests.sqlite');
  let now = 100000000;
  let policy = [realm];
  const validate = input=>validateRequest(input,policy);
  const clock = ()=>now;
  const store = new RequestStore(path,validate,clock);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  return {store,path,validate,clock,advance:ms=>{now+=ms;},disable:()=>{policy=[{...realm,acceptWhitelistRequests:false}];}};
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
    assert.deepEqual(second.claim(created.id),payload);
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
  assert.deepEqual(store.claim(first),payload);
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
  assert.deepEqual(store.claim(c),payload);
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
    assert.deepEqual(store.claim(created.id),{...payload,username});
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
  assert.equal(page1.items.length,100);
  assert.ok(page1.nextCursor);
  const page2=store.listReviewable({before:page1.nextCursor});
  assert.equal(page2.items.length,1);
  assert.equal(page2.nextCursor,null);
  assert.equal(new Set([...page1.items,...page2.items].map(row=>row.id)).size,101);
  assert.ok(![...page1.items,...page2.items].some(row=>row.id===expiredPending));
  assert.throws(()=>store.listReviewable({before:{createdAt:1,id:'invalid'}}));
});
