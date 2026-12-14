import { chmodSync, lstatSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { RequestStore } from './request-store.mjs';
import { createRequestServers } from './http.mjs';

const activeLocks = new Set();

function canonicalDbPath(dbPath) {
  const resolved = resolve(dbPath);
  try {
    return join(realpathSync(dirname(resolved)), basename(resolved));
  } catch {
    return resolved;
  }
}

function listenNetServer(server, target) {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (error) => {
      server.off('listening', onListening);
      rejectListen(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolveListen();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    if (typeof target === 'string') {
      server.listen(target);
    } else {
      server.listen(target.port, target.host);
    }
  });
}

async function closeServer(server) {
  if (!server || !server.listening) return;
  await new Promise((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
}

// Kernel-managed cross-process database ownership via Linux abstract namespace sockets.
// The kernel releases the binding automatically upon process termination (including SIGKILL),
// and releasing a lock closes only this process's socket without unlinking shared paths.
async function acquireExclusiveLock(dbPath) {
  if (dbPath === ':memory:') return async () => {};
  if (process.platform !== 'linux')
    throw new Error('Exclusive database ownership requires Linux abstract sockets.');

  const canonical = canonicalDbPath(dbPath);
  const digest = createHash('sha256').update(canonical).digest('hex');
  const lockName = '\0wtr-db-lock:' + digest;

  if (activeLocks.has(lockName))
    throw new Error('Request service database lock is already held.');

  const lockServer = createNetServer((socket) => {
    socket.destroy();
  });
  try {
    await listenNetServer(lockServer, lockName);
  } catch (error) {
    if (error?.code === 'EADDRINUSE')
      throw new Error('Request service database lock is already held.');
    throw error;
  }

  lockServer.unref();
  activeLocks.add(lockName);
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    activeLocks.delete(lockName);
    await closeServer(lockServer);
  };
}

function parseUnixTarget(target, { restrictMode = false } = {}) {
  const path = typeof target === 'string' ? target : target?.path;
  if (typeof path !== 'string' || !path.trim() || path.includes('\0'))
    return null;
  const mode = typeof target === 'object' && target !== null && target.mode !== undefined
    ? target.mode
    : 0o600;
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o777)
    throw new Error('Invalid Unix socket permissions.');
  if (restrictMode && (mode & 0o077) !== 0)
    throw new Error('Private Unix socket permissions must restrict access to the owner.');
  return { kind: 'unix', path: path.trim(), mode };
}

function parsePrivateListen(privateListen, allowInsecureLoopbackTcpForTests) {
  if (allowInsecureLoopbackTcpForTests === true && process.env.NODE_ENV === 'production')
    throw new Error('Insecure loopback TCP private transport is not allowed in production.');

  if (privateListen === undefined || privateListen === null)
    throw new Error('Private transport must be an explicit Unix domain socket path.');

  const unix = parseUnixTarget(privateListen, { restrictMode: true });
  if (unix) return unix;

  if (allowInsecureLoopbackTcpForTests === true &&
      typeof privateListen === 'object' &&
      privateListen.host === '127.0.0.1' &&
      Number.isInteger(privateListen.port) &&
      privateListen.port >= 0 &&
      privateListen.port <= 65535) {
    return { kind: 'tcp', host: '127.0.0.1', port: privateListen.port };
  }

  throw new Error('Private transport must be an explicit Unix domain socket path.');
}

function parsePublicListen(publicListen) {
  const unix = parseUnixTarget(publicListen, { restrictMode: false });
  if (unix) return unix;
  if (publicListen && typeof publicListen === 'object') {
    const host = publicListen.host ?? '127.0.0.1';
    const port = publicListen.port ?? 0;
    if (typeof host === 'string' && host.trim() && Number.isInteger(port) && port >= 0 && port <= 65535)
      return { kind: 'tcp', host: host.trim(), port };
  }
  throw new Error('Invalid public listen target.');
}

function assertUnixSocketPathAvailable(socketPath) {
  try {
    lstatSync(socketPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(
    'Unix socket path already exists; refusing to overwrite it. Confirm the owning service is stopped and remove a stale socket manually before restarting.',
  );
}

async function bindListener(server, target) {
  if (target.kind === 'unix') {
    assertUnixSocketPathAvailable(target.path);
    await listenNetServer(server, target.path);
    chmodSync(target.path, target.mode);
    return;
  }
  await listenNetServer(server, { host: target.host, port: target.port });
}

// Single-process composition root for the M4 request service.
// Enforces kernel-managed exclusive database ownership, runs interrupted-operation recovery
// exactly once before either HTTP listener begins accepting requests, and requires an
// explicit Unix domain socket for the private administrator listener.
export function createRequestService(options) {
  const {
    dbPath,
    validate,
    now = Date.now,
    publicListen = { host: '127.0.0.1', port: 0 },
    privateListen,
    allowInsecureLoopbackTcpForTests = false,
    onRecovered,
    ...serverOptions
  } = options;

  if (typeof dbPath !== 'string' || !dbPath.trim())
    throw new Error('Database path is required.');

  const resolvedPublic = parsePublicListen(publicListen);
  const resolvedPrivate = parsePrivateListen(privateListen, allowInsecureLoopbackTcpForTests);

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
    if (unlock) await unlock();
  }

  return {
    async start() {
      if (running) throw new Error('Request service is already running.');
      releaseLock = await acquireExclusiveLock(dbPath);
      try {
        store = new RequestStore(dbPath, validate, now);
        const recoveredCount = store.recoverInterrupted();
        if (typeof onRecovered === 'function') onRecovered(recoveredCount);
        const servers = createRequestServers({
          ...serverOptions,
          store,
          validate,
          now,
          allowInsecureLoopbackTcpForTests: resolvedPrivate.kind === 'tcp' && allowInsecureLoopbackTcpForTests === true,
        });
        publicServer = servers.publicServer;
        privateServer = servers.privateServer;
        await bindListener(publicServer, resolvedPublic);
        await bindListener(privateServer, resolvedPrivate);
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
