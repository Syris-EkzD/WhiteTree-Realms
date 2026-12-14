import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { RequestStore } from './request-store.mjs';
import { createRequestServers } from './http.mjs';

const activeLocks = new Set();

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function acquireExclusiveLock(dbPath) {
  if (dbPath === ':memory:') return () => {};
  const lockPath = resolve(dbPath) + '.lock';
  if (activeLocks.has(lockPath))
    throw new Error('Request service database lock is already held.');

  const tryCreate = () => {
    const fd = openSync(lockPath, 'wx', 0o600);
    try {
      writeFileSync(fd, String(process.pid) + '\n', 'utf8');
    } finally {
      closeSync(fd);
    }
  };

  try {
    tryCreate();
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    let existingPid = NaN;
    try {
      existingPid = Number.parseInt(readFileSync(lockPath, 'utf8').trim(), 10);
    } catch { /* Treat unreadable lock as held unless clearly stale. */ }
    if (isProcessAlive(existingPid))
      throw new Error('Request service database lock is already held.');
    try { unlinkSync(lockPath); } catch { /* Race handled by retry below. */ }
    tryCreate();
  }

  activeLocks.add(lockPath);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeLocks.delete(lockPath);
    try { unlinkSync(lockPath); } catch { /* Already removed. */ }
  };
}

async function listen(server, target) {
  if (typeof target === 'string') {
    server.listen(target);
  } else if (target && typeof target.path === 'string') {
    server.listen(target.path);
  } else {
    const host = target?.host ?? '127.0.0.1';
    const port = target?.port ?? 0;
    server.listen(port, host);
  }
  await once(server, 'listening');
}

async function closeServer(server) {
  if (!server || !server.listening) return;
  await new Promise((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
}

// Single-process composition root for the M4 request service.
// Enforces exclusive database ownership and runs interrupted-operation recovery
// exactly once before either HTTP listener begins accepting requests.
export function createRequestService(options) {
  const {
    dbPath,
    validate,
    now = Date.now,
    publicListen = { host: '127.0.0.1', port: 0 },
    privateListen = { host: '127.0.0.1', port: 0 },
    onRecovered,
    ...serverOptions
  } = options;

  if (typeof dbPath !== 'string' || !dbPath.trim())
    throw new Error('Database path is required.');

  let releaseLock = null;
  let store = null;
  let publicServer = null;
  let privateServer = null;
  let running = false;

  async function cleanup() {
    const pub = publicServer;
    const priv = privateServer;
    const currentStore = store;
    const unlock = releaseLock;
    publicServer = null;
    privateServer = null;
    store = null;
    releaseLock = null;
    running = false;
    await closeServer(pub);
    await closeServer(priv);
    if (currentStore) currentStore.close();
    if (unlock) unlock();
  }

  return {
    async start() {
      if (running) throw new Error('Request service is already running.');
      releaseLock = acquireExclusiveLock(dbPath);
      try {
        store = new RequestStore(dbPath, validate, now);
        const recoveredCount = store.recoverInterrupted();
        if (typeof onRecovered === 'function') onRecovered(recoveredCount);
        const servers = createRequestServers({ ...serverOptions, store, validate, now });
        publicServer = servers.publicServer;
        privateServer = servers.privateServer;
        await listen(publicServer, publicListen);
        await listen(privateServer, privateListen);
        running = true;
        return { store, publicServer, privateServer, recoveredCount };
      } catch (error) {
        await cleanup();
        throw error;
      }
    },
    async stop() {
      await cleanup();
    },
  };
}
