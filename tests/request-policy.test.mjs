import test from 'node:test';
import assert from 'node:assert/strict';
import { realms } from '../.test-build/registry.js';
import { eligibleEditions, eligibleRealms, validateRequest, requestEditions } from '../.test-build/request-policy.js';

const fixture = {id:'synthetic', name:'Synthetic', visible:true, availability:'active', acceptWhitelistRequests:true, editions:['Java','Bedrock']};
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

test('launch policy allows only enrolled Java worlds', () => {
  assert.deepEqual(eligibleRealms(realms,requestEditions).map(r=>r.id),['arcane-homestead-lite']);
  assert.deepEqual(validateRequest(payload,[java]),payload);
  assert.equal(validateRequest({...payload,reason:undefined},[java]).reason,'');
  for (const data of [{...payload,edition:'Bedrock'},{...payload,realmId:'unknown'},{...payload,username:'x;op Player'},
    {...payload,username:'Name\n'}, {...payload,username:'ab'}, {...payload,username:'x'.repeat(17)}, {...payload,reason:'x'.repeat(241)},
    {...payload,reason:'bad\nline'}, {...payload,command:'op'}, {...payload,target:'https://example.invalid'}])
    assert.throws(()=>validateRequest(data,[fixture]));
  for (const r of [{...fixture,acceptWhitelistRequests:false},{...fixture,visible:false},{...fixture,availability:'inactive'},bedrock])
    assert.throws(()=>validateRequest(payload,[r]));
});
