import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRealm, parseStatus, status, summarize, safeLink } from '../.test-build/status.js';
import { realms } from '../.test-build/registry.js';
const now = Date.now();
const fresh = { retrieved_at: now - 1000, expires_at: now + 60000 };
const sample = {
  ...fresh,
  online: true,
  players: { online: 3, max: 20 },
  version: { name_clean: '26.3' },
};
const realm = { ...realms[0], javaAddress: 'public.example.com:12345' };
test('online result retains counts, version, observation timestamp', () =>
  assert.deepEqual(parseStatus(sample, now), {
    state: 'online',
    players: 3,
    max: 20,
    version: '26.3',
    checkedAt: fresh.retrieved_at,
    note: 'Public Java endpoint responded.',
  }));
test('offline result never fabricates player count', () => {
  const r = parseStatus({ ...fresh, online: false }, now);
  assert.equal(r.state, 'offline');
  assert.equal(r.players, null);
});
test('malformed, expired and future observations are unknown', () => {
  for (const x of [
    null,
    [],
    {},
    { ...fresh, online: 'false' },
    { ...sample, expires_at: now },
    { ...sample, expires_at: now - 1 },
    { ...sample, retrieved_at: now + 100000 },
    { online: false },
  ])
    assert.equal(parseStatus(x, now).state, 'unknown');
});
test('invalid metrics are not rendered as numbers', () => {
  const r = parseStatus(
    { ...sample, players: { online: -1, max: '20' }, version: { name_clean: {} } },
    now,
  );
  assert.equal(r.state, 'online');
  assert.equal(r.players, null);
  assert.equal(r.max, null);
  assert.equal(r.version, null);
});
test('unconfigured and administrator-declared states skip fetch', async () => {
  const never = () => {
    assert.fail('unexpected network');
  };
  for (const [r, expected] of [
    [realms[0], 'unknown'],
    [{ ...realm, availability: 'maintenance' }, 'maintenance'],
    [{ ...realm, availability: 'inactive' }, 'inactive'],
  ])
    assert.equal((await checkRealm(r, never)).state, expected);
});
test('public request uses encoded address, fixed HTTPS provider and no credentials', async () => {
  let called = false;
  const r = await checkRealm(realm, async (url, opts) => {
    called = true;
    assert.equal(url, 'https://api.mcstatus.io/v2/status/java/public.example.com%3A12345?query=false');
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.redirect, 'error');
    return new Response(JSON.stringify(sample));
  });
  assert.ok(called);
  assert.equal(r.state, 'online');
});
test('provider errors and malformed JSON do not become offline', async () => {
  for (const fetcher of [
    async () => new Response('rate limited', { status: 429 }),
    async () => new Response('invalid'),
    async () => {
      throw Error('network');
    },
  ])
    assert.equal((await checkRealm(realm, fetcher)).state, 'unknown');
});
test('summary distinguishes unknown, partial, missing metrics, offline', () => {
  const online = parseStatus(sample, now);
  const unknown = status('unknown', '');
  assert.deepEqual(summarize([unknown]), { online: '—', players: '—' });
  assert.deepEqual(summarize([online, unknown]), { online: '1+', players: '3+' });
  assert.deepEqual(summarize([{ ...online, players: null }]), { online: '1', players: '—' });
  assert.deepEqual(summarize([status('offline', '')]), { online: '0', players: '0' });
  assert.deepEqual(summarize([status('maintenance', '')]), { online: '—', players: '—' });
});
test('safe links restrict scheme, credentials and host boundary', () => {
  assert.equal(safeLink('https://goldenfern.wdn.gg', ['wdn.gg']), 'https://goldenfern.wdn.gg/');
  for (const x of [
    'javascript:alert(1)',
    'http://wdn.gg',
    'https://wdn.gg.evil.test',
    'https://evilwdn.gg',
    'https://u:p@wdn.gg',
    'https://wdn.gg:444',
  ])
    assert.equal(safeLink(x, ['wdn.gg']), null);
});
test('initial registry has two unique public cards, no guessed endpoints', () => {
  assert.equal(realms.length, 2);
  assert.equal(new Set(realms.map((r) => r.id)).size, 2);
  assert.ok(realms.every((r) => r.visible && r.javaAddress === null));
});
