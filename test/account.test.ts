import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AdSummary,
  applyChanges,
  describeChanges,
  parseStats,
  performAction,
  pickAction,
} from '../src/account.js';
import { Http, SessionProvider } from '../src/http.js';
import { CookieJar, loadSession, open, saveSession, seal } from '../src/store/session.js';
import { randomBytes } from 'node:crypto';

const ad: AdSummary = {
  id: 10000002,
  state: { type: 'ACTIVE', label: 'Aktiv' },
  mode: 'PLAY',
  actions: [
    { name: 'DISPOSE', label: 'Marker som solgt', method: 'PUT', url: '/ads/dispose/10000002', path: '/items/10000002/dispose-and-pause' },
    { name: 'EDIT', label: 'Rediger annonse', method: 'GET', url: '/recommerce/create/10000002', path: '/recommerce/create/10000002' },
    { name: 'PAUSE', label: 'Skjul fra søkeresultater', method: 'PUT', url: '/ads/pause/10000002', path: '/items/10000002/pause' },
    { name: 'DELETE', label: 'Slett', method: 'DELETE', url: '/ads/10000002', path: '/items/10000002' },
  ],
  data: { title: 'Testsykkel', subtitle: 'Torget til salgs 1 900 kr' },
};

test('pickAction maps friendly names to what FINN offers', () => {
  assert.equal(pickAction(ad, 'sold')?.name, 'DISPOSE');
  assert.equal(pickAction(ad, 'hide')?.name, 'PAUSE');
  assert.equal(pickAction(ad, 'delete')?.name, 'DELETE');
  assert.equal(pickAction(ad, 'unhide'), undefined);
  assert.equal(pickAction(ad, 'unsold'), undefined);
  const sold = { ...ad, state: { type: 'DISPOSED', label: 'Solgt' }, actions: [{ name: 'UNDISPOSE', label: 'Ikke solgt', method: 'DELETE', url: '', path: '/items/10000002/undispose-and-play' }] };
  assert.equal(pickAction(sold, 'unsold')?.path, '/items/10000002/undispose-and-play');
});

test('performAction sends the CSRF token to the action endpoint', async () => {
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: String(init.method), headers: init.headers as Record<string, string> });
    if (url.endsWith('/my-items')) return new Response('<script>{"csrfToken":"tok123","x":1}</script>', { status: 200 });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const session: SessionProvider = { cookieHeader: async () => 'sid=1', onSetCookie: async () => undefined };
  const http = new Http({ minGapMs: 0, fetchImpl, session });
  await performAction(http, ad, ad.actions[0]!);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.url, 'https://www.finn.no/my-items/api/action/items/10000002/dispose-and-pause');
  assert.equal(calls[1]!.method, 'PUT');
  assert.equal(calls[1]!.headers['CSRF-Token'], 'tok123');
  assert.equal(calls[1]!.headers.cookie, 'sid=1');
});

test('performAction refuses odd paths and GET actions', async () => {
  const http = new Http({ minGapMs: 0, session: { cookieHeader: async () => 'a=1', onSetCookie: async () => undefined } });
  await assert.rejects(performAction(http, ad, ad.actions[1]!));
  await assert.rejects(performAction(http, ad, { ...ad.actions[0]!, path: '/../../evil' }));
});

test('authed request reports an expired login on redirect to login', async () => {
  const fetchImpl = (async () =>
    new Response(null, { status: 302, headers: { location: 'https://id.finn.no/authn/x' } })) as unknown as typeof fetch;
  const http = new Http({ minGapMs: 0, fetchImpl, session: { cookieHeader: async () => 'a=1', onSetCookie: async () => undefined } });
  await assert.rejects(http.authed('GET', '/my-items/api/summary'), /expired/);
});

test('edit helpers apply and describe changes', () => {
  const before = { title: 'A', description: 'old', price: { price_amount: 1900 }, category: 43 };
  const after = applyChanges(before, { price: 1700 });
  assert.equal(after.price?.price_amount, 1700);
  assert.equal(before.price.price_amount, 1900);
  assert.equal(after.category, 43);
  assert.deepEqual(describeChanges(before, { price: 1700, title: 'A' }), ['Price: 1 900 kr → 1 700 kr']);
});

test('parseStats reads label and number pairs from the statistics page, whatever the labels', () => {
  const html =
    '<main><h2>Statistikk</h2><div><h1>Klikk totalt</h1><h1>103</h1></div><div><h1>Kontakter</h1><h1>0</h1></div>' +
    '<div><h1>Lagret som favoritt</h1><h1>4</h1></div><div><p>Besøkende</p><p>1 050</p></div><p>Sist oppdatert i dag</p></main>';
  assert.deepEqual(parseStats(html), { 'Klikk totalt': 103, Kontakter: 0, 'Lagret som favoritt': 4, Besøkende: 1050 });
  assert.deepEqual(parseStats('<main><h1>Klik i alt</h1><h1>1.050</h1></main>'), { 'Klik i alt': 1050 });
});

test('cookie jar matches domains and applies Set-Cookie', () => {
  const jar = new CookieJar([
    { name: 'sid', value: '1', domain: '.finn.no', path: '/', expires: -1, secure: true },
    { name: 'host', value: 'x', domain: 'id.finn.no', path: '/', expires: -1, secure: true },
    { name: 'old', value: 'y', domain: '.finn.no', path: '/', expires: 1, secure: true },
  ]);
  assert.equal(jar.header('https://www.finn.no/my-items'), 'sid=1');
  assert.ok(jar.update('https://www.finn.no/x', ['sid=2; Domain=finn.no; Path=/; Secure; HttpOnly']));
  assert.equal(jar.header('https://www.finn.no/my-items'), 'sid=2');
  assert.ok(jar.update('https://www.finn.no/x', ['sid=; Domain=finn.no; Path=/; Max-Age=0']));
  assert.equal(jar.header('https://www.finn.no/my-items'), undefined);
});

test('session file is encrypted and round-trips', async () => {
  const key = randomBytes(32);
  const sealed = seal(key, Buffer.from('hello'));
  assert.ok(!sealed.includes(Buffer.from('hello')));
  assert.equal(open(key, sealed).toString(), 'hello');
  assert.throws(() => open(randomBytes(32), sealed));

  process.env.FINN_MCP_DIR = await mkdtemp(join(tmpdir(), 'finn-mcp-test-'));
  process.env.FINN_MCP_KEY = randomBytes(32).toString('hex');
  await saveSession(new CookieJar([{ name: 'sid', value: 'abc', domain: '.finn.no', path: '/', expires: -1, secure: true }]));
  const s = await loadSession();
  assert.equal(s?.jar.header('https://www.finn.no/'), 'sid=abc');
});
