import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RequestStore } from '../service/request-store.mjs';
import { createRequestServers } from '../service/http.mjs';
import { validateRequest } from '../.test-build/request-policy.js';

function requestUnix(socketPath, path, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode,
          headers: { get: (name) => res.headers[name.toLowerCase()] ?? null },
          text: async () => raw,
          json: async () => JSON.parse(raw),
        });
      });
    });
    req.on('error', reject);
    if (body !== null && body !== undefined) req.write(String(body));
    req.end();
  });
}

const realm={id:'arcane',visible:true,availability:'active',acceptWhitelistRequests:true,editions:['Java'],accessPolicy:{emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'}};
const input={realmId:'arcane',edition:'Java',username:'Player_1',reason:'<script>test</script>'};
const siteOrigin='https://site.example.test';
const adminOrigin='https://admin.example.test';
const ownerLogin='owner@example.test';
async function setup(t,adapters={}) {
  let clock=100000000, policy=[realm];
  const validate=x=>validateRequest(x,policy);
  const store=new RequestStore(':memory:',validate,()=>clock);
  const emails=[],members=new Set(),calls=[];
  let failMail=false,failAdd=false,blockAdd=null;
  const {publicServer,privateServer}=createRequestServers({
    store,validate,siteOrigin,adminOrigin,ownerLogin,ownerRecipient:'owner@example.test',now:()=>clock,verificationSecret:'test-only-verification-secret-at-least-32-bytes',
    mail:{send:async m=>{emails.push(m);if(failMail)throw Error('mail');return true;}},
    membership:{
      hasMember:async r=>members.has(r.username),
      addMember:async r=>{calls.push(r);if(blockAdd)await blockAdd;if(failAdd)throw Error('transport');members.add(r.username);},
    },
    eligibility:adapters.eligibility,identity:adapters.identity,
  });
  const dir = mkdtempSync(join(tmpdir(), 'realms-http-'));
  const adminSocket = join(dir, 'admin.sock');
  publicServer.listen(0, '127.0.0.1');
  await once(publicServer, 'listening');
  privateServer.listen(adminSocket);
  await once(privateServer, 'listening');
  t.after(async()=>{for(const s of [publicServer,privateServer])await new Promise(resolve=>s.close(resolve));store.close();rmSync(dir,{recursive:true,force:true});});
  const pub='http://127.0.0.1:'+publicServer.address().port;
  const send=(data=input,origin=siteOrigin)=>fetch(pub+'/requests',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(data)});
  const verify=(id,code,origin=siteOrigin)=>fetch(pub+'/requests/'+id+'/verify',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({code})});
  const resend=(id,origin=siteOrigin)=>fetch(pub+'/requests/'+id+'/resend',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{}'});
  const get=(path,login=ownerLogin)=>requestUnix(adminSocket,path,{headers:{'tailscale-user-login':login}});
  const post=(path,csrf,origin=adminOrigin,login=ownerLogin)=>requestUnix(adminSocket,path,{method:'POST',headers:{origin,'tailscale-user-login':login,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrf}).toString()});
  const id=()=>store.listReviewable().items[0].id;
  const csrf=async(path,action)=>{const html=await (await get(path)).text();const match=html.match(new RegExp('action="'+path+'/'+action+'"><input type="hidden" name="csrf" value="([^"]+)"'));assert.ok(match);return match[1];};
  return {pub,adminSocket,store,send,verify,resend,get,post,id,csrf,emails,members,calls,advance:ms=>clock+=ms,setPolicy:value=>policy=[value],disable:()=>policy=[{...realm,acceptWhitelistRequests:false}],failMail:()=>failMail=true,failAdd:()=>failAdd=true,block:p=>blockAdd=p};
}

test('public intake, fixed email, separate private review, and deliberate approval',async t=>{
  const x=await setup(t);
  assert.equal((await x.send({...input,edition:'Bedrock'})).status,400);
  assert.equal((await x.send({...input,username:'Name;op'})).status,400);
  assert.equal((await x.send(input,'https://evil.example.test')).status,403);
  const created=await x.send();
  assert.equal(created.status,202);
  assert.equal(created.headers.get('access-control-allow-origin'),siteOrigin);
  assert.deepEqual(await created.json(),{status:'pending_approval'});
  assert.equal((await x.send({...input,username:'player_1'})).status,202);
  assert.equal(x.emails.length,1);
  assert.equal(x.emails[0].to,ownerLogin);
  const path='/requests/'+x.id();
  assert.ok(x.emails[0].text.includes(adminOrigin+path));
  assert.equal((await fetch(x.pub+path,{headers:{'tailscale-user-login':ownerLogin}})).status,404);
  assert.equal((await x.get(path,'not-owner')).status,403);
  const reviewResponse=await x.get(path);
  assert.equal(reviewResponse.headers.get('referrer-policy'),'strict-origin');
  const review=await reviewResponse.text();
  assert.ok(review.includes('&lt;script&gt;test&lt;/script&gt;'));
  assert.equal((await x.get(path+'/approve')).status,405);
  assert.equal(x.calls.length,0);
  const token=await x.csrf(path,'approve');
  assert.equal((await x.post(path+'/approve',token,'https://evil.example.test')).status,403);
  assert.equal((await x.post(path+'/approve',token,'null')).status,403);
  assert.equal((await x.post(path+'/approve',token,adminOrigin,'not-owner')).status,403);
  assert.equal((await x.post(path+'/reject',token)).status,403);
  assert.equal((await x.post(path+'/approve','invalid')).status,403);
  assert.equal((await x.post(path+'/approve',token)).status,200);
  assert.equal(x.store.get(path.split('/')[2]).state,'applied');
  assert.equal(x.calls.length,1);
  assert.equal((await x.post(path+'/approve',token)).status,409);
  assert.equal(x.calls.length,1);
});

test('mail failure remains reviewable; reject and expired confirmations do not mutate',async t=>{
  const x=await setup(t);
  x.failMail();
  assert.equal((await x.send()).status,202);
  const id=x.id(),path='/requests/'+id;
  assert.equal(x.store.get(id).notification,'failed');
  assert.ok((await (await x.get('/')).text()).includes('email failed'));
  const expired=await x.csrf(path,'approve');
  x.advance(600001);
  assert.equal((await x.post(path+'/approve',expired)).status,403);
  assert.equal((await x.post(path+'/reject',await x.csrf(path,'reject'))).status,200);
  assert.equal(x.store.get(id).state,'rejected');
  assert.equal(x.calls.length,0);
});

test('concurrent approvals claim once; ambiguous mutation reconciles read-only',async t=>{
  const x=await setup(t);
  await x.send();
  const id=x.id(),path='/requests/'+id,token=await x.csrf(path,'approve');
  let release;
  x.block(new Promise(resolve=>release=resolve));
  x.failAdd();
  const first=x.post(path+'/approve',token);
  try {
    for(let i=0;i<100&&x.calls.length===0;i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(x.calls.length,1);
    assert.equal((await x.post(path+'/approve',token)).status,409);
  } finally {release();}
  assert.equal((await first).status,200);
  assert.equal(x.store.get(id).state,'uncertain');
  const readToken=await x.csrf(path,'reconcile');
  assert.equal((await x.post(path+'/reconcile',readToken)).status,200);
  assert.equal(x.store.get(id).state,'uncertain');
  x.members.add(input.username);
  assert.equal((await x.post(path+'/reconcile',await x.csrf(path,'reconcile'))).status,200);
  assert.equal(x.store.get(id).state,'applied');
  assert.ok(Number.isSafeInteger(x.store.get(id).finished_at));
  assert.equal(x.calls.length,1);
});

test('policy disabled after submission blocks approval; public routes reject other methods',async t=>{
  const x=await setup(t);
  assert.equal((await fetch(x.pub+'/requests',{headers:{origin:siteOrigin}})).status,405);
  await x.send();
  const id=x.id(),path='/requests/'+id,token=await x.csrf(path,'approve');
  x.disable();
  assert.equal((await x.post(path+'/approve',token)).status,409);
  assert.equal(x.store.get(id).state,'pending');
  assert.equal(x.calls.length,0);
});

test('private review queue exposes older unresolved records through keyset pagination',async t=>{
  const x=await setup(t);
  const insert=x.store.db.prepare(
    "INSERT INTO requests (id,realm_id,edition,username,username_key,reason,created_at,expires_at,state,notification) " +
    "VALUES (?,?,?,?,?,?,?,?,'uncertain','failed')"
  );
  for(let i=0;i<101;i++){
    const username='Player_'+i;
    insert.run(randomUUID(),'arcane','Java',username,username.toLowerCase(),'',
      100000000+i,100000000+i+86400000);
  }
  const first=await x.get('/');
  const firstHtml=await first.text();
  const next=firstHtml.match(/href="[^"]*before=([A-Za-z0-9_-]+)"/);
  assert.ok(next,'first page should expose an older-requests link');
  assert.equal((firstHtml.match(/<li>/g)||[]).length,100);
  const second=await x.get('/?before='+next[1]);
  const secondHtml=await second.text();
  assert.equal((secondHtml.match(/<li>/g)||[]).length,1);
  assert.ok(secondHtml.includes('Newest requests'));
  assert.equal((await x.get('/?before=not-a-valid-cursor')).status,400);
});


test('required email verification gates manual review and owner notification',async t=>{
  const required={...realm,accessPolicy:{emailVerification:'required',approvalMode:'manual',eligibilityMode:'manual_review'}};
  const x=await setup(t);x.setPolicy(required);
  const response=await x.send({...input,email:'Player@Example.test'});
  assert.equal(response.status,202);
  const result=await response.json();
  assert.equal(result.status,'verification_required');
  assert.equal(x.store.get(result.requestId).applicant_email,'player@example.test');
  assert.equal(x.store.listReviewable().items.length,0);
  assert.equal(x.emails.length,1);
  assert.equal(x.emails[0].to,'player@example.test');
  const code=x.emails[0].text.match(/\b(\d{6})\b/)[1];
  assert.equal((await x.verify(result.requestId,'000000')).status,400);
  const verified=await x.verify(result.requestId,code);
  assert.equal(verified.status,202);
  assert.deepEqual(await verified.json(),{status:'pending_approval'});
  assert.equal(x.emails.length,2);
  assert.equal(x.emails[1].to,ownerLogin);
  assert.ok(x.emails[1].text.includes('Verified email: player@example.test'));
  assert.equal(x.store.listReviewable().items.length,1);
});

test('email verification is bounded, one-time and resends respect cooldown',async t=>{
  const required={...realm,accessPolicy:{emailVerification:'required',approvalMode:'manual',eligibilityMode:'manual_review'}};
  const x=await setup(t);x.setPolicy(required);
  const response=await x.send({...input,email:'Player@Example.test'});
  const {requestId}=await response.json();
  assert.equal((await x.resend(requestId)).status,429);
  for(let i=0;i<5;i++) {
    const bad=await x.verify(requestId,'999999');
    assert.ok([400,429].includes(bad.status));
  }
  assert.equal(x.store.get(requestId).email_verification_attempts,5);
  x.advance(60_001);
  assert.equal((await x.resend(requestId)).status,202);
  assert.equal(x.store.get(requestId).email_verification_attempts,0);
  const latest=x.emails.at(-1).text.match(/\b(\d{6})\b/)[1];
  assert.equal((await x.verify(requestId,latest)).status,202);
  assert.equal((await x.verify(requestId,latest)).status,409);
});

test('automatic mode fails closed without eligibility and identity adapters',async t=>{
  const automatic={...realm,accessPolicy:{emailVerification:'disabled',approvalMode:'automatic',eligibilityMode:'configured'}};
  const x=await setup(t);x.setPolicy(automatic);
  const response=await x.send(input);
  assert.equal(response.status,503);
  assert.equal(x.store.listReviewable().items.length,0);
  assert.equal(x.calls.length,0);
});


test('automatic approval requires both configured eligibility and bound Minecraft identity',async t=>{
  const automatic={...realm,accessPolicy:{emailVerification:'disabled',approvalMode:'automatic',eligibilityMode:'configured'}};
  const x=await setup(t,{
    eligibility:{policyRevision:'rev-1',isEligible:async request=>request.realmId==='arcane'},
    identity:{isBound:async request=>request.username==='Player_1'},
  });
  x.setPolicy(automatic);
  const response=await x.send(input);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{status:'applied'});
  assert.equal(x.store.get(x.store.db.prepare('SELECT id FROM requests').get().id).state,'applied');
  assert.equal(x.calls.length,1);
  assert.equal(x.emails.length,0);
});

test('automatic mode rejects an unbound identity without touching the whitelist',async t=>{
  const automatic={...realm,accessPolicy:{emailVerification:'disabled',approvalMode:'automatic',eligibilityMode:'configured'}};
  const x=await setup(t,{
    eligibility:{policyRevision:'rev-1',isEligible:async()=>true},
    identity:{isBound:async()=>false},
  });
  x.setPolicy(automatic);
  const response=await x.send(input);
  assert.equal(response.status,400);
  assert.deepEqual(await response.json(),{status:'identity_required'});
  assert.equal(x.calls.length,0);
  assert.equal(x.store.get(x.store.db.prepare('SELECT id FROM requests').get().id).state,'rejected');
});


test('configured eligibility is checked before manual approval',async t=>{
  const configured={...realm,accessPolicy:{emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'configured'}};
  const x=await setup(t,{eligibility:{policyRevision:'rev-1',isEligible:async request=>request.realmId==='arcane'}});
  x.setPolicy(configured);
  const response=await x.send(input);
  assert.equal(response.status,202);
  assert.deepEqual(await response.json(),{status:'pending_approval'});
  assert.equal(x.emails.length,1);
  assert.equal(x.store.listReviewable().items.length,1);
});

test('configured eligibility rejection prevents manual review and notification',async t=>{
  const configured={...realm,accessPolicy:{emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'configured'}};
  const x=await setup(t,{eligibility:{policyRevision:'rev-1',isEligible:async()=>false}});
  x.setPolicy(configured);
  const response=await x.send(input);
  assert.equal(response.status,400);
  assert.deepEqual(await response.json(),{status:'ineligible'});
  assert.equal(x.emails.length,0);
  assert.equal(x.calls.length,0);
  assert.equal(x.store.listReviewable().items.length,0);
});

test('configured eligibility fails closed when no eligibility adapter exists',async t=>{
  const configured={...realm,accessPolicy:{emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'configured'}};
  const x=await setup(t);x.setPolicy(configured);
  const response=await x.send(input);
  assert.equal(response.status,503);
  assert.equal(x.emails.length,0);
  assert.equal(x.store.listReviewable().items.length,0);
});
