import { createConnection } from 'node:net';
import { createRequestService } from '../../service/request-service.mjs';
import { validateRequest } from '../../.test-build/request-policy.js';

const manualRealm = {
  id: 'arcane-manual',
  visible: true,
  availability: 'active',
  acceptWhitelistRequests: true,
  editions: ['Java'],
  accessPolicy: {
    emailVerification: 'disabled',
    approvalMode: 'manual',
    eligibilityMode: 'manual_review',
  },
};

const siteOrigin = 'https://site.example.test';
const adminOrigin = 'https://admin.example.test';
const ownerLogin = 'owner@example.test';

let service = null;
let started = null;
const members = new Set();
const addCalls = [];

function canConnectUnix(socketPath) {
  return new Promise((resolve) => {
    const socket = createConnection(socketPath);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

process.on('message', async (msg) => {
  try {
    if (msg.type === 'start') {
      for (const name of msg.initialMembers ?? []) members.add(name);
      const events = [];
      let recoveredCountSeen = null;
      const validate = (input) => validateRequest(input, [manualRealm]);
      service = createRequestService({
        dbPath: msg.dbPath,
        validate,
        siteOrigin,
        adminOrigin,
        ownerLogin,
        ownerRecipient: ownerLogin,
        privateListen: msg.privateSocket,
        mail: { async send() { return true; } },
        membership: {
          async hasMember(target) { return members.has(target.username); },
          async addMember(target) { addCalls.push(target); members.add(target.username); },
        },
        onRecovered(count) {
          recoveredCountSeen = count;
          events.push({ event: 'recovered', count });
        },
      });

      const listeningBeforeStart = await canConnectUnix(msg.privateSocket);
      started = await service.start();
      const listeningAfterStart = await canConnectUnix(msg.privateSocket);
      process.send({
        type: 'started',
        pid: process.pid,
        recoveredCount: started.recoveredCount,
        recoveredCountSeen,
        events,
        listeningBeforeStart,
        listeningAfterStart,
        publicPort: started.publicServer.address().port,
        privateSocket: started.privateServer.address(),
      });
      return;
    }

    if (msg.type === 'persist_applying') {
      const created = started.store.submit({
        realmId: manualRealm.id,
        edition: 'Java',
        username: msg.username,
        reason: 'Subprocess crash recovery test',
      });
      if (created.result !== 'created') {
        throw new Error('Expected created, got ' + created.result);
      }
      const claimed = started.store.claim(created.id);
      if (!claimed) throw new Error('Expected claim to succeed');
      process.send({
        type: 'persisted_applying',
        id: created.id,
        state: started.store.get(created.id).state,
      });
      return;
    }

    if (msg.type === 'add_member_external') {
      members.add(msg.username);
      process.send({ type: 'member_added_external', username: msg.username });
      return;
    }

    if (msg.type === 'get_state') {
      process.send({
        type: 'state',
        row: started.store.get(msg.id),
        addCallsCount: addCalls.length,
      });
      return;
    }

    if (msg.type === 'stop') {
      if (service) await service.stop();
      process.send({ type: 'stopped' });
      process.exit(0);
    }
  } catch (error) {
    process.send({ type: 'error', message: error?.message ?? String(error) });
    if (msg.type === 'start') process.exit(1);
  }
});
