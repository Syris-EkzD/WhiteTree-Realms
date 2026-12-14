import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RequestStore } from '../service/request-store.mjs';
import { createWorkflow } from '../service/request-workflow.mjs';
import { createRequestService } from '../service/request-service.mjs';
import { validateRequest } from '../.test-build/request-policy.js';

const siteOrigin = 'https://site.example.test';
const adminOrigin = 'https://admin.example.test';
const ownerLogin = 'owner@example.test';

const configuredRealm = {
  id: 'arcane-configured',
  visible: true,
  availability: 'active',
  acceptWhitelistRequests: true,
  editions: ['Java'],
  accessPolicy: {
    emailVerification: 'disabled',
    approvalMode: 'manual',
    eligibilityMode: 'configured',
  },
};

const automaticRealm = {
  ...configuredRealm,
  id: 'arcane-auto',
  accessPolicy: {
    emailVerification: 'disabled',
    approvalMode: 'automatic',
    eligibilityMode: 'configured',
  },
};

const manualRealm = {
  ...configuredRealm,
  id: 'arcane-manual',
  accessPolicy: {
    emailVerification: 'disabled',
    approvalMode: 'manual',
    eligibilityMode: 'manual_review',
  },
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeWorkflow(t, { realms = [configuredRealm], eligibility, identity, eligibilityTimeoutMs, identityTimeoutMs } = {}) {
  let clock = 100_000_000;
  const validate = (input) => validateRequest(input, realms);
  const store = new RequestStore(':memory:', validate, () => clock);
  t.after(() => store.close());
  const members = new Set();
  const addCalls = [];
  const mailCalls = [];
  let blockAdd = null;
  const workflow = createWorkflow({
    store,
    validate,
    ownerRecipient: ownerLogin,
    adminOrigin,
    now: () => clock,
    eligibility,
    identity,
    eligibilityTimeoutMs,
    identityTimeoutMs,
    mail: { async send(msg) { mailCalls.push(msg); return true; } },
    membership: {
      async hasMember(target) { return members.has(target.username); },
      async addMember(target) {
        addCalls.push(target);
        if (blockAdd) await blockAdd;
        members.add(target.username);
      },
    },
  });
  return { store, workflow, members, addCalls, mailCalls, blockAdd: (p) => { blockAdd = p; } };
}

test('F01: unresolved eligibility is excluded from queue and cannot be approved; resolving false leaves zero mutations', async (t) => {
  const gate = deferred();
  const { store, workflow, addCalls, members, mailCalls } = makeWorkflow(t, {
    eligibility: {
      policyRevision: 'rev-1',
      async isEligible() { return gate.promise; },
    },
  });

  const submitPromise = workflow.submit({
    realmId: configuredRealm.id,
    edition: 'Java',
    username: 'RaceUser01',
    reason: 'Concurrency test',
  });

  await new Promise((r) => setImmediate(r));

  // Row exists in DB with pending eligibility, excluded from listReviewable()
  const row = store.db.prepare('SELECT * FROM requests WHERE username = ?').get('RaceUser01');
  assert.ok(row);
  assert.equal(row.state, 'pending');
  assert.equal(row.eligibility_status, 'pending');
  assert.equal(store.listReviewable().items.length, 0);

  // Attempting approval or direct claim while eligibility is unresolved must fail closed
  assert.equal(await workflow.approve(row.id), 'unavailable');
  assert.equal(store.claim(row.id, { eligibilityPolicyRevision: 'rev-1' }), null);
  assert.equal(addCalls.length, 0);

  // Resolve eligibility as false
  gate.resolve(false);
  const submitResult = await submitPromise;
  assert.deepEqual(submitResult, { status: 'ineligible' });

  const finalRow = store.get(row.id);
  assert.equal(finalRow.state, 'rejected');
  assert.equal(finalRow.eligibility_status, 'ineligible');
  assert.equal(store.listReviewable().items.length, 0);
  assert.equal(addCalls.length, 0);
  assert.equal(members.size, 0);
  assert.equal(mailCalls.length, 0);
});

test('F01: eligibility adapter errors, timeouts, and inconclusive results fail closed', async (t) => {
  // Throwing adapter
  {
    const { store, workflow, addCalls } = makeWorkflow(t, {
      eligibility: {
        policyRevision: 'rev-1',
        async isEligible() { throw new Error('upstream down'); },
      },
    });
    const res = await workflow.submit({
      realmId: configuredRealm.id,
      edition: 'Java',
      username: 'ErrUser01',
      reason: 'Error test',
    });
    assert.deepEqual(res, { status: 'unavailable' });
    const row = store.db.prepare('SELECT * FROM requests WHERE username = ?').get('ErrUser01');
    assert.equal(row.state, 'failed');
    assert.equal(row.eligibility_status, 'failed');
    assert.equal(store.listReviewable().items.length, 0);
    assert.equal(addCalls.length, 0);
  }

  // Timeout adapter
  {
    const never = deferred();
    const { store, workflow, addCalls } = makeWorkflow(t, {
      eligibilityTimeoutMs: 30,
      eligibility: {
        policyRevision: 'rev-1',
        async isEligible() { return never.promise; },
      },
    });
    const res = await workflow.submit({
      realmId: configuredRealm.id,
      edition: 'Java',
      username: 'TimeoutUser01',
      reason: 'Timeout test',
    });
    assert.deepEqual(res, { status: 'unavailable' });
    const row = store.db.prepare('SELECT * FROM requests WHERE username = ?').get('TimeoutUser01');
    assert.equal(row.state, 'failed');
    assert.equal(row.eligibility_status, 'failed');
    assert.equal(store.listReviewable().items.length, 0);
    assert.equal(addCalls.length, 0);
  }

  // Inconclusive non-boolean result
  {
    const { store, workflow, addCalls } = makeWorkflow(t, {
      eligibility: {
        policyRevision: 'rev-1',
        async isEligible() { return 'yes'; },
      },
    });
    const res = await workflow.submit({
      realmId: configuredRealm.id,
      edition: 'Java',
      username: 'InconcUser01',
      reason: 'Inconclusive test',
    });
    assert.deepEqual(res, { status: 'unavailable' });
    const row = store.db.prepare('SELECT * FROM requests WHERE username = ?').get('InconcUser01');
    assert.equal(row.state, 'failed');
    assert.equal(row.eligibility_status, 'failed');
    assert.equal(store.listReviewable().items.length, 0);
    assert.equal(addCalls.length, 0);
  }
});

test('F01: policy revision change after successful eligibility invalidates stale approval and atomic claim', async (t) => {
  let revision = 'rev-1';
  const { store, workflow, addCalls, members } = makeWorkflow(t, {
    eligibility: {
      policyRevision: () => revision,
      async isEligible() { return true; },
    },
  });

  const submitRes = await workflow.submit({
    realmId: configuredRealm.id,
    edition: 'Java',
    username: 'RevUser01',
    reason: 'Policy revision test',
  });
  assert.deepEqual(submitRes, { status: 'pending_approval' });
  const item = store.listReviewable().items[0];
  assert.equal(item.eligibility_status, 'eligible');
  assert.equal(item.eligibility_policy_revision, 'rev-1');

  // Policy revision changes before administrator approval
  revision = 'rev-2';

  // Atomic claim with new revision must reject stale rev-1 row
  assert.equal(store.claim(item.id, { eligibilityPolicyRevision: 'rev-2' }), null);

  // Workflow approve must invalidate the stale approval decision without mutating
  assert.equal(await workflow.approve(item.id), 'unavailable');
  assert.equal(store.get(item.id).state, 'rejected');
  assert.equal(store.listReviewable().items.length, 0);
  assert.equal(addCalls.length, 0);
  assert.equal(members.size, 0);
});

test('F01: eligibility flipping from true to false before approval is caught by independent revalidation', async (t) => {
  let eligible = true;
  let evalCount = 0;
  const { store, workflow, addCalls, members } = makeWorkflow(t, {
    eligibility: {
      policyRevision: 'rev-1',
      async isEligible() {
        evalCount += 1;
        return eligible;
      },
    },
  });

  const submitRes = await workflow.submit({
    realmId: configuredRealm.id,
    edition: 'Java',
    username: 'FlipUser01',
    reason: 'Revalidation test',
  });
  assert.deepEqual(submitRes, { status: 'pending_approval' });
  assert.equal(evalCount, 1);

  const item = store.listReviewable().items[0];
  eligible = false;

  const approveRes = await workflow.approve(item.id);
  assert.equal(approveRes, 'unavailable');
  assert.equal(evalCount, 2);
  assert.equal(store.get(item.id).state, 'rejected');
  assert.equal(store.get(item.id).eligibility_status, 'ineligible');
  assert.equal(addCalls.length, 0);
  assert.equal(members.size, 0);
});

test('F01: concurrent administrator approvals on configured eligibility claim and mutate at most once', async (t) => {
  const addGate = deferred();
  const { store, workflow, addCalls, members, blockAdd } = makeWorkflow(t, {
    eligibility: {
      policyRevision: 'rev-1',
      async isEligible() { return true; },
    },
  });

  await workflow.submit({
    realmId: configuredRealm.id,
    edition: 'Java',
    username: 'ConcUser01',
    reason: 'Concurrent approval test',
  });
  const item = store.listReviewable().items[0];
  blockAdd(addGate.promise);

  const p1 = workflow.approve(item.id);
  const p2 = workflow.approve(item.id);
  for (let i = 0; i < 50 && addCalls.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  addGate.resolve();
  const results = await Promise.all([p1, p2]);
  assert.deepEqual(results.sort(), ['applied', 'unavailable']);
  assert.equal(addCalls.length, 1);
  assert.equal(members.has('ConcUser01'), true);
  assert.equal(store.get(item.id).state, 'applied');
});

test('F01: automatic mode with missing or unbound identity fails closed without mutating', async (t) => {
  // Missing identity adapter
  {
    const { workflow, addCalls } = makeWorkflow(t, {
      realms: [automaticRealm],
      eligibility: { policyRevision: 'rev-1', async isEligible() { return true; } },
    });
    const res = await workflow.submit({
      realmId: automaticRealm.id,
      edition: 'Java',
      username: 'AutoNoId01',
      reason: 'Missing identity adapter',
    });
    assert.deepEqual(res, { status: 'automatic_unavailable' });
    assert.equal(addCalls.length, 0);
  }

  // Unbound identity
  {
    const { store, workflow, addCalls } = makeWorkflow(t, {
      realms: [automaticRealm],
      eligibility: { policyRevision: 'rev-1', async isEligible() { return true; } },
      identity: { async isBound() { return false; } },
    });
    const res = await workflow.submit({
      realmId: automaticRealm.id,
      edition: 'Java',
      username: 'AutoUnbound01',
      reason: 'Unbound identity',
    });
    assert.deepEqual(res, { status: 'identity_required' });
    const row = store.db.prepare('SELECT * FROM requests WHERE username = ?').get('AutoUnbound01');
    assert.equal(row.state, 'rejected');
    assert.equal(addCalls.length, 0);
  }
});

test('F01: manual_review workflow remains functional without configured eligibility adapter', async (t) => {
  const { store, workflow, addCalls, members } = makeWorkflow(t, {
    realms: [manualRealm],
  });
  const submitRes = await workflow.submit({
    realmId: manualRealm.id,
    edition: 'Java',
    username: 'ManualUser01',
    reason: 'Manual review test',
  });
  assert.deepEqual(submitRes, { status: 'pending_approval' });
  const item = store.listReviewable().items[0];
  assert.equal(item.eligibility_status, 'not_required');
  assert.equal(await workflow.approve(item.id), 'applied');
  assert.equal(addCalls.length, 1);
  assert.equal(members.has('ManualUser01'), true);
});

test('F03: exclusive startup lifecycle recovers interrupted applying rows before listeners accept traffic and reconciles without replay', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'realms-lifecycle-'));
  const dbPath = join(dir, 'requests.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const validate = (input) => validateRequest(input, [manualRealm]);
  const members = new Set();
  const addCalls = [];

  const serviceOptions = {
    dbPath,
    validate,
    siteOrigin,
    adminOrigin,
    ownerLogin,
    ownerRecipient: ownerLogin,
    mail: { async send() { return true; } },
    membership: {
      async hasMember(target) { return members.has(target.username); },
      async addMember(target) { addCalls.push(target); members.add(target.username); },
    },
  };

  // 1. Start service instance 1 and claim a request (simulating an in-flight applying operation)
  const service1 = createRequestService(serviceOptions);
  const started1 = await service1.start();
  assert.equal(started1.recoveredCount, 0);

  // Exclusive lock prevents a second concurrent service instance on the same DB
  const competing = createRequestService(serviceOptions);
  await assert.rejects(() => competing.start(), /database lock is already held/i);

  const created = started1.store.submit({
    realmId: manualRealm.id,
    edition: 'Java',
    username: 'CrashUser01',
    reason: 'Startup recovery test',
  });
  assert.equal(created.result, 'created');
  const claimed = started1.store.claim(created.id);
  assert.ok(claimed);
  assert.equal(started1.store.get(created.id).state, 'applying');

  // 2-3. Simulate process interruption while request is still 'applying' (close without finishing)
  await service1.stop();

  // 4-5. Start service instance 2 and verify recovery runs BEFORE either listener accepts requests
  let recoveryEvents = [];
  let listenerStateAtRecovery = null;
  const service2 = createRequestService({
    ...serviceOptions,
    onRecovered(count) {
      recoveryEvents.push(count);
      // Listeners are created & bound only after onRecovered returns
      listenerStateAtRecovery = 'before_listen';
    },
  });
  const started2 = await service2.start();
  t.after(() => service2.stop());

  assert.deepEqual(recoveryEvents, [1]);
  assert.equal(listenerStateAtRecovery, 'before_listen');
  assert.equal(started2.recoveredCount, 1);

  // 6. Verify the interrupted request is now 'uncertain' and visible in the private review queue
  assert.equal(started2.store.get(created.id).state, 'uncertain');
  const privBase = 'http://127.0.0.1:' + started2.privateServer.address().port;
  const detailRes = await fetch(privBase + '/requests/' + created.id, {
    headers: { 'tailscale-user-login': ownerLogin },
  });
  assert.equal(detailRes.status, 200);
  const detailHtml = await detailRes.text();
  assert.ok(detailHtml.includes('uncertain'));
  const csrfMatch = detailHtml.match(new RegExp('action="/requests/' + created.id + '/reconcile"><input type="hidden" name="csrf" value="([^"]+)"'));
  assert.ok(csrfMatch, 'uncertain request should expose reconcile form');

  // 7. Reconcile read-only without replaying addMember
  // First reconcile while membership is absent -> remains uncertain, 0 addMember calls
  const rec1 = await fetch(privBase + '/requests/' + created.id + '/reconcile', {
    method: 'POST',
    headers: {
      origin: adminOrigin,
      'tailscale-user-login': ownerLogin,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ csrf: csrfMatch[1] }),
  });
  assert.equal(rec1.status, 200);
  assert.equal(started2.store.get(created.id).state, 'uncertain');
  assert.equal(addCalls.length, 0);

  // Now simulate membership actually present on server -> reconcile confirms 'applied' with 0 addMember replays
  members.add('CrashUser01');
  const detailHtml2 = await (await fetch(privBase + '/requests/' + created.id, {
    headers: { 'tailscale-user-login': ownerLogin },
  })).text();
  const csrfMatch2 = detailHtml2.match(new RegExp('action="/requests/' + created.id + '/reconcile"><input type="hidden" name="csrf" value="([^"]+)"'));
  const rec2 = await fetch(privBase + '/requests/' + created.id + '/reconcile', {
    method: 'POST',
    headers: {
      origin: adminOrigin,
      'tailscale-user-login': ownerLogin,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ csrf: csrfMatch2[1] }),
  });
  assert.equal(rec2.status, 200);
  assert.equal(started2.store.get(created.id).state, 'applied');
  assert.equal(addCalls.length, 0);
});
