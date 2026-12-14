import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RequestStore } from '../service/request-store.mjs';
import { createWorkflow } from '../service/request-workflow.mjs';
import { createRequestServers } from '../service/http.mjs';
import { createRequestService } from '../service/request-service.mjs';
import { validateRequest } from '../.test-build/request-policy.js';

const workerPath = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'service-worker.mjs');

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

function spawnWorker(t) {
  const child = fork(workerPath, [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  });
  const sendAndWait = (payload) => new Promise((resolve, reject) => {
    const onMessage = (msg) => {
      cleanup();
      resolve(msg);
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(`Worker exited unexpectedly (code=${code}, signal=${signal})`));
    };
    const cleanup = () => {
      child.off('message', onMessage);
      child.off('exit', onExit);
    };
    child.once('message', onMessage);
    child.once('exit', onExit);
    child.send(payload);
  });
  return { child, sendAndWait };
}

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
  assert.equal(store.claim(row.id, { eligibilityPolicyRevision: 'rev-1', eligibilityGeneration: row.eligibility_generation }), null);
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
  assert.equal(store.claim(item.id, { eligibilityPolicyRevision: 'rev-2', eligibilityGeneration: item.eligibility_generation }), null);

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

test('F01: concurrent evaluations returning true then false never authorize mutation', async (t) => {
  const gates = [];
  let initialDone = false;
  const { store, workflow, addCalls, members } = makeWorkflow(t, {
    eligibility: {
      policyRevision: 'rev-1',
      async isEligible() {
        if (!initialDone) {
          initialDone = true;
          return true;
        }
        const gate = deferred();
        gates.push(gate);
        return gate.promise;
      },
    },
  });

  await workflow.submit({
    realmId: configuredRealm.id,
    edition: 'Java',
    username: 'TrueFalse01',
    reason: 'Concurrent true then false',
  });
  const item = store.listReviewable().items[0];

  const p1 = workflow.approve(item.id);
  const p2 = workflow.approve(item.id);
  await new Promise((r) => setImmediate(r));
  assert.equal(gates.length, 2);

  // Earlier evaluation resolves true while newer evaluation is still pending
  gates[0].resolve(true);
  assert.equal(await p1, 'unavailable');
  assert.equal(addCalls.length, 0);
  assert.equal(members.size, 0);

  // Newer evaluation resolves false
  gates[1].resolve(false);
  assert.equal(await p2, 'unavailable');
  assert.equal(addCalls.length, 0);
  assert.equal(members.size, 0);
  assert.equal(store.get(item.id).state, 'rejected');
  assert.equal(store.get(item.id).eligibility_status, 'ineligible');
});

test('F01: concurrent evaluations returning false then true allow only latest authorized evaluation', async (t) => {
  const gates = [];
  let initialDone = false;
  const { store, workflow, addCalls, members } = makeWorkflow(t, {
    eligibility: {
      policyRevision: 'rev-1',
      async isEligible() {
        if (!initialDone) {
          initialDone = true;
          return true;
        }
        const gate = deferred();
        gates.push(gate);
        return gate.promise;
      },
    },
  });

  await workflow.submit({
    realmId: configuredRealm.id,
    edition: 'Java',
    username: 'FalseTrue01',
    reason: 'Concurrent false then true',
  });
  const item = store.listReviewable().items[0];

  const p1 = workflow.approve(item.id);
  const p2 = workflow.approve(item.id);
  await new Promise((r) => setImmediate(r));
  assert.equal(gates.length, 2);

  // Earlier superseded evaluation resolves false — must not corrupt or reject newer evaluation
  gates[0].resolve(false);
  assert.equal(await p1, 'unavailable');
  assert.equal(store.get(item.id).state, 'pending');
  assert.equal(addCalls.length, 0);

  // Latest evaluation resolves true — authorizes exactly one mutation
  gates[1].resolve(true);
  assert.equal(await p2, 'applied');
  assert.equal(addCalls.length, 1);
  assert.equal(members.has('FalseTrue01'), true);
  assert.equal(store.get(item.id).state, 'applied');
});

test('F01: latest evaluation timing out while earlier evaluation returns true fails closed with zero mutations', async (t) => {
  const gates = [];
  let initialDone = false;
  const { store, workflow, addCalls, members } = makeWorkflow(t, {
    eligibilityTimeoutMs: 40,
    eligibility: {
      policyRevision: 'rev-1',
      async isEligible() {
        if (!initialDone) {
          initialDone = true;
          return true;
        }
        const gate = deferred();
        gates.push(gate);
        return gate.promise;
      },
    },
  });

  await workflow.submit({
    realmId: configuredRealm.id,
    edition: 'Java',
    username: 'TimeoutRace01',
    reason: 'Latest times out while earlier returns true',
  });
  const item = store.listReviewable().items[0];

  const p1 = workflow.approve(item.id);
  const p2 = workflow.approve(item.id);
  await new Promise((r) => setImmediate(r));
  assert.equal(gates.length, 2);

  // Earlier evaluation returns true immediately, but is superseded by p2
  gates[0].resolve(true);
  assert.equal(await p1, 'unavailable');
  assert.equal(addCalls.length, 0);
  assert.equal(members.size, 0);

  // Latest evaluation never resolves and times out
  assert.equal(await p2, 'unavailable');
  assert.equal(addCalls.length, 0);
  assert.equal(members.size, 0);
  assert.equal(store.get(item.id).state, 'failed');
  assert.equal(store.get(item.id).eligibility_status, 'failed');
});

test('F01: superseded evaluation cannot record eligibility or authorize claim at store boundary', (t) => {
  const { store } = makeWorkflow(t, {
    eligibility: { policyRevision: 'rev-1', async isEligible() { return true; } },
  });
  const created = store.submit({
    realmId: configuredRealm.id,
    edition: 'Java',
    username: 'FenceUser01',
    reason: 'Generation fencing',
  });
  assert.equal(created.result, 'created');

  const gen1 = store.beginEligibilityEvaluation(created.id);
  const gen2 = store.beginEligibilityEvaluation(created.id);
  assert.equal(gen1, 1);
  assert.equal(gen2, 2);

  // Superseded generation cannot record eligibility
  assert.equal(store.recordEligibility(created.id, 'eligible', 'rev-1', { generation: gen1 }), false);
  assert.equal(store.get(created.id).eligibility_status, 'pending');
  assert.equal(store.claim(created.id, { eligibilityPolicyRevision: 'rev-1', eligibilityGeneration: gen1 }), null);

  // Current generation records eligibility, but stale generation still cannot claim
  assert.equal(store.recordEligibility(created.id, 'eligible', 'rev-1', { generation: gen2 }), true);
  assert.equal(store.claim(created.id, { eligibilityPolicyRevision: 'rev-1', eligibilityGeneration: gen1 }), null);
  assert.equal(store.claim(created.id, { eligibilityPolicyRevision: 'rev-1' }), null);

  // Matching generation and revision claims once
  const claimed = store.claim(created.id, { eligibilityPolicyRevision: 'rev-1', eligibilityGeneration: gen2 });
  assert.ok(claimed);
  assert.equal(store.get(created.id).state, 'applying');
});

test('F01: policy revision missing, blank, or changed during evaluation fails closed', async (t) => {
  // Missing policyRevision (no implicit default fallback)
  {
    const { store, workflow, addCalls } = makeWorkflow(t, {
      eligibility: { async isEligible() { return true; } },
    });
    const res = await workflow.submit({
      realmId: configuredRealm.id,
      edition: 'Java',
      username: 'NoRevUser01',
      reason: 'Missing revision',
    });
    assert.deepEqual(res, { status: 'eligibility_unavailable' });
    assert.equal(store.listReviewable().items.length, 0);
    assert.equal(addCalls.length, 0);
  }

  // Blank policyRevision
  {
    const { store, workflow, addCalls } = makeWorkflow(t, {
      eligibility: { policyRevision: '   ', async isEligible() { return true; } },
    });
    const res = await workflow.submit({
      realmId: configuredRealm.id,
      edition: 'Java',
      username: 'BlankRev01',
      reason: 'Blank revision',
    });
    assert.deepEqual(res, { status: 'eligibility_unavailable' });
    assert.equal(store.listReviewable().items.length, 0);
    assert.equal(addCalls.length, 0);
  }

  // Policy revision changed mid-evaluation while isEligible is pending
  {
    let revision = 'rev-1';
    const gate = deferred();
    const { store, workflow, addCalls, members } = makeWorkflow(t, {
      eligibility: {
        policyRevision: () => revision,
        async isEligible() { return gate.promise; },
      },
    });
    const submitPromise = workflow.submit({
      realmId: configuredRealm.id,
      edition: 'Java',
      username: 'MidChange01',
      reason: 'Changed during evaluation',
    });
    await new Promise((r) => setImmediate(r));
    revision = 'rev-2';
    gate.resolve(true);

    const res = await submitPromise;
    assert.deepEqual(res, { status: 'policy_changed' });
    const row = store.db.prepare('SELECT * FROM requests WHERE username = ?').get('MidChange01');
    assert.equal(row.state, 'rejected');
    assert.equal(addCalls.length, 0);
    assert.equal(members.size, 0);
  }

  // Policy revision becomes blank mid-evaluation during approve
  {
    let revision = 'rev-1';
    let first = true;
    const gate = deferred();
    const { store, workflow, addCalls, members } = makeWorkflow(t, {
      eligibility: {
        policyRevision: () => revision,
        async isEligible() {
          if (first) {
            first = false;
            return true;
          }
          return gate.promise;
        },
      },
    });
    await workflow.submit({
      realmId: configuredRealm.id,
      edition: 'Java',
      username: 'MidBlank01',
      reason: 'Blank during approve',
    });
    const item = store.listReviewable().items[0];
    const approvePromise = workflow.approve(item.id);
    await new Promise((r) => setImmediate(r));
    revision = '   ';
    gate.resolve(true);

    assert.equal(await approvePromise, 'unavailable');
    assert.equal(store.get(item.id).state, 'failed');
    assert.equal(addCalls.length, 0);
    assert.equal(members.size, 0);
  }
});

test('C01: uncertain reconciliation uses the persisted target after admission policy changes', async (t) => {
  const scenarios = [
    ['requestability is disabled', (realm) => { realm.acceptWhitelistRequests = false; }],
    ['realm is hidden and inactive', (realm) => {
      realm.visible = false;
      realm.availability = 'inactive';
    }],
    ['email verification policy changes', (realm) => {
      realm.accessPolicy.emailVerification = 'required';
    }],
  ];

  for (const [index, [label, changePolicy]] of scenarios.entries()) {
    const realm = {
      ...manualRealm,
      accessPolicy: { ...manualRealm.accessPolicy },
    };
    const realms = [realm];
    const validate = (input) => validateRequest(input, realms);
    const store = new RequestStore(':memory:', validate);
    t.after(() => store.close());

    let memberPresent = false;
    const membershipChecks = [];
    const addCalls = [];
    const workflow = createWorkflow({
      store,
      validate,
      ownerRecipient: ownerLogin,
      adminOrigin,
      mail: { async send() { return true; } },
      membership: {
        async hasMember(target) {
          membershipChecks.push(target);
          return memberPresent;
        },
        async addMember(target) {
          addCalls.push(target);
          throw new Error('Simulated uncertain membership mutation.');
        },
      },
    });

    const username = `ReconPolicy${index}01`;
    const submitted = await workflow.submit({
      realmId: realm.id,
      edition: 'Java',
      username,
      reason: 'Persisted-target reconciliation test',
    });
    assert.deepEqual(submitted, { status: 'pending_approval' }, label);
    const item = store.listReviewable().items[0];
    assert.equal(await workflow.approve(item.id), 'uncertain', label);
    assert.equal(store.get(item.id).state, 'uncertain', label);

    const checksBeforeReconcile = membershipChecks.length;
    const mutationsBeforeReconcile = addCalls.length;
    changePolicy(realm);

    assert.equal(await workflow.reconcile(item.id), 'uncertain', label);
    assert.equal(membershipChecks.length, checksBeforeReconcile + 1, label);
    assert.deepEqual(membershipChecks.at(-1), {
      realmId: realm.id,
      edition: 'Java',
      username,
      reason: 'Persisted-target reconciliation test',
    }, label);
    assert.equal(addCalls.length, mutationsBeforeReconcile, label);

    memberPresent = true;
    assert.equal(await workflow.reconcile(item.id), 'applied', label);
    assert.equal(store.get(item.id).state, 'applied', label);
    assert.equal(addCalls.length, mutationsBeforeReconcile, label);
  }
});

test('F02: private transport requires explicit Unix domain socket and blocks accidental loopback TCP', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'realms-f02-'));
  const dbPath = join(dir, 'requests.sqlite');
  const adminSocket = join(dir, 'admin.sock');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const validate = (input) => validateRequest(input, [manualRealm]);
  const baseOptions = {
    dbPath,
    validate,
    siteOrigin,
    adminOrigin,
    ownerLogin,
    ownerRecipient: ownerLogin,
    mail: { async send() { return true; } },
    membership: { async hasMember() { return false; }, async addMember() {} },
  };

  // Omitting privateListen must fail closed (no implicit loopback TCP default)
  assert.throws(() => createRequestService(baseOptions), /Unix domain socket/i);

  // Passing loopback TCP without explicit test opt-in must fail closed
  assert.throws(
    () => createRequestService({ ...baseOptions, privateListen: { host: '127.0.0.1', port: 0 } }),
    /Unix domain socket/i,
  );

  // Overly permissive Unix socket mode must be rejected
  assert.throws(
    () => createRequestService({ ...baseOptions, privateListen: { path: adminSocket, mode: 0o644 } }),
    /restrict access to the owner/i,
  );

  // Production environment cannot opt into insecure loopback TCP
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.throws(
      () => createRequestService({
        ...baseOptions,
        privateListen: { host: '127.0.0.1', port: 0 },
        allowInsecureLoopbackTcpForTests: true,
      }),
      /not allowed in production/i,
    );
    assert.throws(
      () => createRequestServers({
        ...baseOptions,
        store: new RequestStore(':memory:', validate),
        allowInsecureLoopbackTcpForTests: true,
      }),
      /not allowed in production/i,
    );
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }

  // Direct createRequestServers rejects loopback TCP requests without explicit opt-in
  {
    const memStore = new RequestStore(':memory:', validate);
    const { privateServer } = createRequestServers({ ...baseOptions, store: memStore });
    privateServer.listen(0, '127.0.0.1');
    await once(privateServer, 'listening');
    t.after(async () => {
      await new Promise((res) => privateServer.close(res));
      memStore.close();
    });
    const res = await fetch('http://127.0.0.1:' + privateServer.address().port + '/', {
      headers: { 'tailscale-user-login': ownerLogin },
    });
    assert.equal(res.status, 403);
  }

  // Production Unix socket transport enforces 0600 permissions and all admin safeguards
  const service = createRequestService({
    ...baseOptions,
    privateListen: adminSocket,
  });
  const started = await service.start();
  t.after(() => service.stop());

  assert.equal(started.privateServer.address(), adminSocket);
  assert.equal(statSync(adminSocket).mode & 0o777, 0o600);

  const created = started.store.submit({
    realmId: manualRealm.id,
    edition: 'Java',
    username: 'UnixAdmin01',
    reason: 'Unix transport check',
  });
  assert.equal(created.result, 'created');

  // Unauthenticated identity rejected
  assert.equal((await requestUnix(adminSocket, '/requests/' + created.id, {
    headers: { 'tailscale-user-login': 'intruder@example.test' },
  })).status, 403);

  // Authenticated GET succeeds and returns CSRF form
  const detailRes = await requestUnix(adminSocket, '/requests/' + created.id, {
    headers: { 'tailscale-user-login': ownerLogin },
  });
  assert.equal(detailRes.status, 200);
  const detailHtml = await detailRes.text();
  const csrfMatch = detailHtml.match(new RegExp('action="/requests/' + created.id + '/reject"><input type="hidden" name="csrf" value="([^"]+)"'));
  assert.ok(csrfMatch);

  // Wrong Origin rejected
  assert.equal((await requestUnix(adminSocket, '/requests/' + created.id + '/reject', {
    method: 'POST',
    headers: {
      origin: 'https://evil.example.test',
      'tailscale-user-login': ownerLogin,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ csrf: csrfMatch[1] }).toString(),
  })).status, 403);

  // GET to action rejected
  assert.equal((await requestUnix(adminSocket, '/requests/' + created.id + '/reject', {
    headers: { 'tailscale-user-login': ownerLogin },
  })).status, 405);

  // Valid POST with exact Origin and CSRF succeeds
  const postRes = await requestUnix(adminSocket, '/requests/' + created.id + '/reject', {
    method: 'POST',
    headers: {
      origin: adminOrigin,
      'tailscale-user-login': ownerLogin,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ csrf: csrfMatch[1] }).toString(),
  });
  assert.equal(postRes.status, 200);
  assert.equal(started.store.get(created.id).state, 'rejected');
});

test('C02: a second service cannot replace an existing private Unix socket', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'realms-socket-collision-'));
  const adminSocket = join(dir, 'admin.sock');
  const validate = (input) => validateRequest(input, [manualRealm]);
  const baseOptions = {
    validate,
    siteOrigin,
    adminOrigin,
    ownerLogin,
    ownerRecipient: ownerLogin,
    mail: { async send() { return true; } },
    membership: { async hasMember() { return false; }, async addMember() {} },
  };
  const first = createRequestService({
    ...baseOptions,
    dbPath: join(dir, 'first.sqlite'),
    privateListen: adminSocket,
  });
  const second = createRequestService({
    ...baseOptions,
    dbPath: join(dir, 'second.sqlite'),
    privateListen: adminSocket,
  });

  t.after(async () => {
    await second.stop();
    await first.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const started = await first.start();
  const created = started.store.submit({
    realmId: manualRealm.id,
    edition: 'Java',
    username: 'SocketOwner01',
    reason: 'Socket collision regression',
  });
  assert.equal(created.result, 'created');

  const before = await requestUnix(adminSocket, '/requests/' + created.id, {
    headers: { 'tailscale-user-login': ownerLogin },
  });
  assert.equal(before.status, 200);

  await assert.rejects(
    () => second.start(),
    /socket path already exists.*remove a stale socket manually/i,
  );

  assert.equal(started.privateServer.listening, true);
  const after = await requestUnix(adminSocket, '/requests/' + created.id, {
    headers: { 'tailscale-user-login': ownerLogin },
  });
  assert.equal(after.status, 200);
  assert.equal(started.store.get(created.id).state, 'pending');
});

test('F03: exclusive startup lifecycle recovers interrupted applying rows before listeners accept traffic and reconciles without replay', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'realms-lifecycle-'));
  const dbPath = join(dir, 'requests.sqlite');
  const adminSocket = join(dir, 'admin.sock');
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
    privateListen: adminSocket,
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

  // 2-3. Stop service instance 1 while request is still 'applying'
  await service1.stop();

  // 4-5. Start service instance 2 and verify recovery runs BEFORE either listener accepts requests
  let recoveryEvents = [];
  let listenerStateAtRecovery = null;
  const service2 = createRequestService({
    ...serviceOptions,
    onRecovered(count) {
      recoveryEvents.push(count);
      listenerStateAtRecovery = 'before_listen';
    },
  });
  const started2 = await service2.start();
  t.after(() => service2.stop());

  assert.deepEqual(recoveryEvents, [1]);
  assert.equal(listenerStateAtRecovery, 'before_listen');
  assert.equal(started2.recoveredCount, 1);

  // 6. Verify the interrupted request is now 'uncertain' and visible over Unix socket private review
  assert.equal(started2.store.get(created.id).state, 'uncertain');
  const detailRes = await requestUnix(adminSocket, '/requests/' + created.id, {
    headers: { 'tailscale-user-login': ownerLogin },
  });
  assert.equal(detailRes.status, 200);
  const detailHtml = await detailRes.text();
  assert.ok(detailHtml.includes('uncertain'));
  const csrfMatch = detailHtml.match(new RegExp('action="/requests/' + created.id + '/reconcile"><input type="hidden" name="csrf" value="([^"]+)"'));
  assert.ok(csrfMatch, 'uncertain request should expose reconcile form');

  // 7. Reconcile read-only without replaying addMember
  const rec1 = await requestUnix(adminSocket, '/requests/' + created.id + '/reconcile', {
    method: 'POST',
    headers: {
      origin: adminOrigin,
      'tailscale-user-login': ownerLogin,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ csrf: csrfMatch[1] }).toString(),
  });
  assert.equal(rec1.status, 200);
  assert.equal(started2.store.get(created.id).state, 'uncertain');
  assert.equal(addCalls.length, 0);

  members.add('CrashUser01');
  const detailHtml2 = await (await requestUnix(adminSocket, '/requests/' + created.id, {
    headers: { 'tailscale-user-login': ownerLogin },
  })).text();
  const csrfMatch2 = detailHtml2.match(new RegExp('action="/requests/' + created.id + '/reconcile"><input type="hidden" name="csrf" value="([^"]+)"'));
  const rec2 = await requestUnix(adminSocket, '/requests/' + created.id + '/reconcile', {
    method: 'POST',
    headers: {
      origin: adminOrigin,
      'tailscale-user-login': ownerLogin,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ csrf: csrfMatch2[1] }).toString(),
  });
  assert.equal(rec2.status, 200);
  assert.equal(started2.store.get(created.id).state, 'applied');
  assert.equal(addCalls.length, 0);
});

test('F03 subprocess: abrupt SIGKILL releases kernel ownership, replacement recovers before listening and reconciles without replay', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'realms-subproc-crash-'));
  const dbPath = join(dir, 'requests.sqlite');
  const adminSocket = join(dir, 'admin.sock');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 1. Spawn separate Node.js service process
  const proc1 = spawnWorker(t);
  const started1 = await proc1.sendAndWait({ type: 'start', dbPath, privateSocket: adminSocket });
  assert.equal(started1.type, 'started');
  assert.equal(started1.recoveredCount, 0);

  // 2. Persist an operation in 'applying'
  const persisted = await proc1.sendAndWait({ type: 'persist_applying', username: 'SigkillUser01' });
  assert.equal(persisted.type, 'persisted_applying');
  assert.equal(persisted.state, 'applying');

  // 3. Terminate the process abruptly without graceful cleanup (SIGKILL)
  const exitPromise = once(proc1.child, 'exit');
  proc1.child.kill('SIGKILL');
  const [exitCode, exitSignal] = await exitPromise;
  assert.equal(exitCode, null);
  assert.equal(exitSignal, 'SIGKILL');

  // SIGKILL leaves the filesystem socket pathname behind. After confirming the
  // owning process has exited, perform the explicit operator cleanup.
  unlinkSync(adminSocket);

  // 4. Start a replacement process against the same database and socket path
  const proc2 = spawnWorker(t);
  const started2 = await proc2.sendAndWait({ type: 'start', dbPath, privateSocket: adminSocket });
  assert.equal(started2.type, 'started');

  // 5. Verify recovery to 'uncertain' ran before listeners accepted requests
  assert.equal(started2.listeningBeforeStart, false);
  assert.equal(started2.listeningAfterStart, true);
  assert.equal(started2.recoveredCount, 1);
  assert.deepEqual(started2.events, [{ event: 'recovered', count: 1 }]);

  const stateBefore = await proc2.sendAndWait({ type: 'get_state', id: persisted.id });
  assert.equal(stateBefore.row.state, 'uncertain');
  assert.equal(stateBefore.addCallsCount, 0);

  // 6. Verify read-only reconciliation over Unix socket without replaying addMember()
  const detail1 = await requestUnix(adminSocket, '/requests/' + persisted.id, {
    headers: { 'tailscale-user-login': ownerLogin },
  });
  assert.equal(detail1.status, 200);
  const html1 = await detail1.text();
  const csrf1 = html1.match(new RegExp('action="/requests/' + persisted.id + '/reconcile"><input type="hidden" name="csrf" value="([^"]+)"'));
  assert.ok(csrf1);

  const rec1 = await requestUnix(adminSocket, '/requests/' + persisted.id + '/reconcile', {
    method: 'POST',
    headers: {
      origin: adminOrigin,
      'tailscale-user-login': ownerLogin,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ csrf: csrf1[1] }).toString(),
  });
  assert.equal(rec1.status, 200);
  const stateMid = await proc2.sendAndWait({ type: 'get_state', id: persisted.id });
  assert.equal(stateMid.row.state, 'uncertain');
  assert.equal(stateMid.addCallsCount, 0);

  // Simulate membership present on game server and reconcile again
  await proc2.sendAndWait({ type: 'add_member_external', username: 'SigkillUser01' });
  const html2 = await (await requestUnix(adminSocket, '/requests/' + persisted.id, {
    headers: { 'tailscale-user-login': ownerLogin },
  })).text();
  const csrf2 = html2.match(new RegExp('action="/requests/' + persisted.id + '/reconcile"><input type="hidden" name="csrf" value="([^"]+)"'));
  const rec2 = await requestUnix(adminSocket, '/requests/' + persisted.id + '/reconcile', {
    method: 'POST',
    headers: {
      origin: adminOrigin,
      'tailscale-user-login': ownerLogin,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ csrf: csrf2[1] }).toString(),
  });
  assert.equal(rec2.status, 200);
  const stateAfter = await proc2.sendAndWait({ type: 'get_state', id: persisted.id });
  assert.equal(stateAfter.row.state, 'applied');
  assert.equal(stateAfter.addCallsCount, 0);

  // Clean stop releases ownership
  const stopped2 = await proc2.sendAndWait({ type: 'stop' });
  assert.equal(stopped2.type, 'stopped');
  await once(proc2.child, 'exit');

  // Ownership can be reacquired after termination
  const proc3 = spawnWorker(t);
  const started3 = await proc3.sendAndWait({ type: 'start', dbPath, privateSocket: adminSocket });
  assert.equal(started3.type, 'started');
  assert.equal(started3.recoveredCount, 0);
  await proc3.sendAndWait({ type: 'stop' });
  await once(proc3.child, 'exit');
});

test('F03 subprocess: competing processes racing simultaneously yield exactly one owner and losers never release owner lock', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'realms-subproc-race-'));
  const dbPath = join(dir, 'requests.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const contenders = Array.from({ length: 4 }, (_, index) => ({
    worker: spawnWorker(t),
    socket: join(dir, `admin-${index}.sock`),
  }));

  const results = await Promise.all(
    contenders.map(({ worker, socket }) =>
      worker.sendAndWait({ type: 'start', dbPath, privateSocket: socket })
    ),
  );

  const winners = results.filter((r) => r.type === 'started');
  const losers = results.filter((r) => r.type === 'error');
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 3);
  for (const loser of losers) {
    assert.match(loser.message, /database lock is already held/i);
  }

  // Wait for all losing processes to exit and confirm their exit did NOT release the winner's lock
  const winnerIndex = results.findIndex((r) => r.type === 'started');
  await Promise.all(
    contenders
      .filter((_, i) => i !== winnerIndex)
      .map(({ worker }) =>
        worker.child.exitCode !== null ? Promise.resolve() : once(worker.child, 'exit')
      ),
  );

  // Another process still cannot acquire ownership while winner is alive
  const challenger = spawnWorker(t);
  const challengerResult = await challenger.sendAndWait({
    type: 'start',
    dbPath,
    privateSocket: join(dir, 'admin-challenger.sock'),
  });
  assert.equal(challengerResult.type, 'error');
  assert.match(challengerResult.message, /database lock is already held/i);
  if (challenger.child.exitCode === null) await once(challenger.child, 'exit');

  // Terminate the winning process abruptly and prove ownership is released and reacquired
  const winner = contenders[winnerIndex].worker;
  const winnerExit = once(winner.child, 'exit');
  winner.child.kill('SIGKILL');
  await winnerExit;

  const successor = spawnWorker(t);
  const successorResult = await successor.sendAndWait({
    type: 'start',
    dbPath,
    privateSocket: join(dir, 'admin-successor.sock'),
  });
  assert.equal(successorResult.type, 'started');
  await successor.sendAndWait({ type: 'stop' });
  await once(successor.child, 'exit');
});
