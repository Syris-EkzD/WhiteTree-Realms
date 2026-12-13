import test from 'node:test';
import assert from 'node:assert/strict';
import { realms } from '../.test-build/registry.js';
import { eligibleEditions, eligibleRealms, validateRequest, requestEditions } from '../.test-build/request-policy.js';

const accessPolicy = {emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'};
const fixture = {id:'synthetic', name:'Synthetic', visible:true, availability:'active', acceptWhitelistRequests:true, editions:['Java','Bedrock'],accessPolicy};
const java = {...fixture, editions:['Java']};
const bedrock = {...fixture, editions:['Bedrock']};
const payload = {realmId:fixture.id, edition:'Java', username:'Example_1', reason:'Invited by a friend'};

test('registry drives single and multiple edition choices without special server names', () => {
  assert.deepEqual(eligibleEditions(java,['Java','Bedrock']),['Java']);
  assert.deepEqual(eligibleEditions(bedrock,['Java','Bedrock']),['Bedrock']);
  assert.deepEqual(eligibleEditions(fixture,['Java','Bedrock']),['Java','Bedrock']);
  assert.deepEqual(eligibleEditions(fixture,['Java','Java']),['Java']);
  assert.deepEqual(eligibleEditions(bedrock,requestEditions),[]);
  assert.deepEqual(eligibleRealms([fixture,{...fixture,visible:false},{...fixture,acceptWhitelistRequests:false}],requestEditions),[fixture]);
  assert.deepEqual(eligibleEditions({...fixture,availability:'maintenance'},requestEditions),[]);
});

test('per-realm email and approval policy is derived from trusted registry',()=>{
  const required={...java,accessPolicy:{emailVerification:'required',approvalMode:'manual',eligibilityMode:'manual_review'}};
  const automatic={...java,accessPolicy:{emailVerification:'required',approvalMode:'automatic',eligibilityMode:'configured'}};
  assert.deepEqual(validateRequest({...payload,email:'  Player@Example.test '},[required]),{
    ...payload,email:'player@example.test',emailVerification:'required',approvalMode:'manual',eligibilityMode:'manual_review',
  });
  assert.equal(validateRequest(payload,[java]).emailVerification,'disabled');
  assert.equal(validateRequest(payload,[java]).approvalMode,'manual');
  assert.throws(()=>validateRequest({...payload,email:'player@example.test'},[java]));
  assert.throws(()=>validateRequest({...payload,email:'not-an-email'},[required]));
  assert.equal(validateRequest(payload,[automatic]).approvalMode,'automatic');
});

test('per-realm email and approval policy is derived from trusted registry',()=>{
  const required={...java,accessPolicy:{emailVerification:'required',approvalMode:'manual',eligibilityMode:'manual_review'}};
  const automatic={...java,accessPolicy:{emailVerification:'required',approvalMode:'automatic',eligibilityMode:'configured'}};
  assert.deepEqual(validateRequest({...payload,email:'  Player@Example.test '},[required]),{
    ...payload,email:'player@example.test',emailVerification:'required',approvalMode:'manual',eligibilityMode:'manual_review',
  });
  assert.equal(validateRequest(payload,[java]).emailVerification,'disabled');
  assert.equal(validateRequest(payload,[java]).approvalMode,'manual');
  assert.throws(()=>validateRequest({...payload,email:'player@example.test'},[java]));
  assert.throws(()=>validateRequest({...payload,email:'not-an-email'},[required]));
  assert.equal(validateRequest(payload,[automatic]).approvalMode,'automatic');
});

test('launch policy allows only enrolled Java worlds', () => {
  assert.deepEqual(eligibleRealms(realms,requestEditions).map(r=>r.id),['arcane-homestead-lite']);
  assert.deepEqual(validateRequest(payload,[java]),{...payload,emailVerification:'disabled',approvalMode:'manual',eligibilityMode:'manual_review'});
  assert.equal(validateRequest({...payload,reason:undefined},[java]).reason,'');
  for (const data of [{...payload,edition:'Bedrock'},{...payload,realmId:'unknown'},{...payload,username:'x;op Player'},
    {...payload,username:'Name\n'}, {...payload,username:'ab'}, {...payload,username:'x'.repeat(17)}, {...payload,reason:'x'.repeat(241)},
    {...payload,reason:'bad\nline'}, {...payload,command:'op'}, {...payload,target:'https://example.invalid'}])
    assert.throws(()=>validateRequest(data,[fixture]));
  for (const r of [{...fixture,acceptWhitelistRequests:false},{...fixture,visible:false},{...fixture,availability:'inactive'},bedrock])
    assert.throws(()=>validateRequest(payload,[r]));
});
