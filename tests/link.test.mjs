// Tests for the local virtual Link (overlay replacement for website/js/link.js).
// Run with: node tests/link.test.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Link } from '../overlay/js/link.js';

const LINK_PATH = fileURLToPath(new URL('../overlay/js/link.js', import.meta.url));

const realWS = globalThis.WebSocket;
const realFetch = globalThis.fetch;
let wsHits = 0;
let fetchHits = 0;

class ForbiddenSocket {
  constructor() {
    wsHits++;
    throw new Error('local Link must not construct a WebSocket');
  }
}

before(() => {
  globalThis.WebSocket = ForbiddenSocket;
  globalThis.fetch = () => {
    fetchHits++;
    throw new Error('local Link must not call fetch');
  };
});

after(() => {
  globalThis.WebSocket = realWS;
  globalThis.fetch = realFetch;
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const noop = () => {};

test('source file uses no network primitives and no timers', () => {
  const src = readFileSync(LINK_PATH, 'utf8');
  assert.doesNotMatch(src, /new\s+WebSocket\b/, 'must not construct a WebSocket');
  assert.doesNotMatch(src, /\bfetch\s*\(/, 'must not call fetch');
  assert.doesNotMatch(src, /\/api\//, 'must not reference /api/');
  assert.doesNotMatch(src, /\/ws\b/, 'must not reference /ws');
  assert.doesNotMatch(src, /\bsetInterval\s*\(/, 'must not create intervals');
  assert.doesNotMatch(src, /\bsetTimeout\s*\(/, 'must not create timeouts');
});

test('constructor is immediately open without any network access', () => {
  const link = new Link('wss://example.invalid', 'qt-token');
  assert.equal(link.base, 'wss://example.invalid');
  assert.equal(link.state, 'open');
  assert.equal(link.token, 'qt-token');
  assert.equal(wsHits, 0);
  assert.equal(fetchHits, 0);
  // Harmless fake internal socket kept for compatibility.
  assert.ok(link.ws && typeof link.ws === 'object');
  assert.equal(link.ws.readyState, 1);
  assert.equal(typeof link.ws.send, 'function');
  assert.equal(typeof link.ws.close, 'function');
  assert.doesNotThrow(() => {
    link.ws.send('x');
    link.ws.close();
  });
});

test('constructor initialises the full API surface expected by main.js', () => {
  const link = new Link('ws://local');
  assert.equal(link.token, '');

  assert.equal(link.grace, 0);
  assert.equal(link.rx, 0);
  assert.equal(link.acked, 0);
  assert.deepEqual(link.tx, []);
  assert.equal(link.txStart, 0);
  assert.equal(link.txTotal, 0);
  assert.equal(link.queued, false);
  assert.equal(link.awaySec, 0);
  assert.equal(link.away, false);
  assert.equal(link.awayEnd, false);
  assert.equal(link.world, false);
  assert.equal(link.autoOn, false);
  assert.equal(link.age, 0);
  assert.equal(link.wake, 0);

  for (const k of ['alive', 'beat']) {
    assert.equal(typeof link[k], 'number', `${k} is numeric`);
    assert.ok(link[k] > 0, `${k} is seeded from performance.now()`);
    assert.ok(link[k] <= performance.now(), `${k} is not in the future`);
  }

  // Falsy one-shot status fields.
  for (const k of ['afkEnd', 'whyN', 'bye', 'dup', 'limit', 'auth', 'maint', 'full']) {
    assert.ok(k in link, `${k} exists`);
    assert.ok(!link[k], `${k} starts falsy`);
  }

  // Callbacks default to no-op functions.
  for (const k of ['onData', 'onDown', 'onOpen', 'onEnd', 'onQueue']) {
    assert.equal(typeof link[k], 'function', `${k} is a function`);
    assert.doesNotThrow(() => link[k]());
  }

  // Getters.
  assert.equal(link.canLimit, true);
  assert.equal(link.canPre, true);
  assert.equal(link.canResume, false);
  assert.equal(link.lag, 0);
  assert.equal(link.stale, false);

  // lag mirrors age; stale turns true only when age exceeds 1500.
  link.age = 1234;
  assert.equal(link.lag, 1234);
  assert.equal(link.stale, false);
  link.age = 1501;
  assert.equal(link.stale, true);
});

test('onOpen fires asynchronously once even when assigned after construction', async () => {
  const link = new Link('ws://local');
  let calls = 0;
  let self = null;
  link.onOpen = function onOpen() {
    calls++;
    self = this;
  };
  assert.equal(calls, 0, 'onOpen must not fire synchronously in the constructor');
  await Promise.resolve();
  assert.equal(calls, 1, 'onOpen fires on the first microtask');
  assert.equal(self, link, 'onOpen is called with the link as this');
  await flush();
  await Promise.resolve();
  assert.equal(calls, 1, 'onOpen fires exactly once');

  // A custom handler assigned before construction finishes is also honoured.
  const other = new Link('ws://local');
  let early = 0;
  other.onOpen = () => {
    early++;
  };
  await flush();
  assert.equal(early, 1);

  // A link closed before the microtask never reports open.
  const closed = new Link('ws://local');
  let closedCalls = 0;
  closed.onOpen = () => {
    closedCalls++;
  };
  closed.close();
  await flush();
  assert.equal(closedCalls, 0);
});

test('creating links leaves no timers behind', () => {
  const countTimeouts = () =>
    (process.getActiveResourcesInfo?.() || []).filter((r) => r === 'Timeout').length;
  const beforeCount = countTimeouts();
  const links = [];
  for (let i = 0; i < 20; i++) links.push(new Link('ws://local', `t${i}`));
  const afterCount = countTimeouts();
  assert.equal(afterCount, beforeCount, 'no timeout/interval handles were created');
  for (const l of links) l.close();
});

test('send records bounded history in tx/txStart/txTotal without networking', () => {
  const link = new Link('ws://local');
  link.send(new Uint8Array([1, 2, 3]));
  assert.equal(link.tx.length, 1);
  assert.equal(link.txTotal, 3);
  assert.equal(link.txStart, 0);
  link.send('abcde');
  assert.equal(link.tx.length, 2);
  assert.equal(link.txTotal, 8);
  assert.equal(link.tx[1], 'abcde');
  assert.equal(wsHits, 0);

  // Bounded like the original: trims once (txTotal - txStart) > 262144 down
  // to <= 131072 by dropping oldest entries and advancing txStart.
  const t2 = new Link('ws://local');
  const chunk = new Uint8Array(10000);
  for (let i = 0; i < 40; i++) {
    t2.send(chunk);
    assert.ok(t2.txTotal - t2.txStart <= 262144, `bounded after send #${i + 1}`);
    assert.ok(t2.tx.length >= 1);
  }
  assert.equal(t2.txTotal, 400000);
  assert.ok(t2.txStart > 0, 'oldest history was dropped');
  assert.ok(t2.tx.length < 40, 'history array was shifted');
  assert.equal(t2.txStart + t2.tx.reduce((n, b) => n + b.length, 0), t2.txTotal);

  // A single oversized payload stays as the only entry (same guard as original).
  const t3 = new Link('ws://local');
  t3.send(new Uint8Array(300000));
  assert.equal(t3.tx.length, 1);
  assert.equal(t3.txStart, 0);
  assert.equal(t3.txTotal, 300000);
});

test('send after close is a silent no-op', () => {
  const link = new Link('ws://local');
  link.send(new Uint8Array(4));
  link.close();
  const snapshot = { len: link.tx.length, total: link.txTotal, start: link.txStart };
  assert.doesNotThrow(() => {
    link.send(new Uint8Array(8));
    link.send('ignored');
  });
  assert.equal(link.tx.length, snapshot.len);
  assert.equal(link.txTotal, snapshot.total);
  assert.equal(link.txStart, snapshot.start);
});

test('ctl handles world/auto/hidden/shown/ack/afkend locally', () => {
  const link = new Link('ws://local');
  let downs = 0;
  let ends = 0;
  let queue = 0;
  link.onDown = () => downs++;
  link.onEnd = () => ends++;
  link.onQueue = () => queue++;

  link.setWorld(true);
  assert.equal(link.world, true);
  link.setWorld(false);
  assert.equal(link.world, false);
  link.ctl({ t: 'world', on: 1 });
  assert.equal(link.world, true);

  link.setAuto(true);
  assert.equal(link.autoOn, true);
  link.setAuto(false);
  assert.equal(link.autoOn, false);
  link.ctl({ t: 'auto', on: true });
  assert.equal(link.autoOn, true);

  assert.doesNotThrow(() => link.setAccount('acct-1'));
  assert.equal(link.state, 'open');

  link.hidden(60);
  assert.equal(link.away, true);
  assert.equal(link.awaySec, 60);
  link.shown();
  assert.equal(link.away, false);
  link.ctl({ t: 'hidden', away: 30 });
  assert.equal(link.away, true);
  assert.equal(link.awaySec, 30);
  link.ctl({ t: 'shown' });
  assert.equal(link.away, false);

  link.rx = 42;
  assert.equal(link.acked, 0);
  link.ack();
  assert.equal(link.acked, 42);
  link.rx = 77;
  link.ctl({ t: 'ack', rx: 77 });
  assert.equal(link.acked, 77);

  link.ctl({ t: 'afkend', r: 2 });
  assert.equal(link.afkEnd, 2);
  // Mi()'s request shape must not throw or terminate the link.
  assert.doesNotThrow(() => link.ctl({ t: 'afkend', a: 'acct', h: 'token' }));

  // Garbage input and unknown control messages are ignored.
  assert.doesNotThrow(() => {
    link.ctl(null);
    link.ctl(undefined);
    link.ctl('nope');
    link.ctl({});
    link.ctl({ t: 'unknown', x: 1 });
  });
  assert.equal(link.state, 'open');

  assert.equal(downs, 0);
  assert.equal(ends, 0);
  assert.equal(queue, 0);
  assert.equal(wsHits, 0);
});

test('ctl quit closes the link locally', () => {
  const link = new Link('ws://local', 'tok');
  link.ctl({ t: 'quit' });
  assert.equal(link.state, 'end');
  assert.equal(link.token, '');
  // Further control messages are ignored once ended.
  link.ctl({ t: 'world', on: true });
  assert.equal(link.world, false);
  link.ctl({ t: 'quit' });
  assert.equal(link.state, 'end');
});

test('check and resume stay local and never emit down/end', async () => {
  const link = new Link('ws://local', 'tok');
  let downs = 0;
  let ends = 0;
  link.onDown = () => downs++;
  link.onEnd = () => ends++;

  assert.equal(link.check(), undefined);
  assert.equal(link.check(4000), undefined);
  assert.equal(link.state, 'open');
  assert.equal(await link.resume(), true);
  assert.equal(link.state, 'open');
  assert.equal(link.canResume, false);

  link.close();
  assert.equal(await link.resume(), false);
  assert.equal(downs, 0);
  assert.equal(ends, 0);
  assert.equal(wsHits, 0);
});

test('close cleans up, is idempotent and clears token', () => {
  const link = new Link('ws://local', 'tok');
  let closed = 0;
  link.ws = {
    readyState: 1,
    send() {},
    close() {
      closed++;
    },
  };
  let ends = 0;
  let downs = 0;
  link.onEnd = () => ends++;
  link.onDown = () => downs++;

  link.close();
  assert.equal(link.state, 'end');
  assert.equal(link.token, '');
  assert.equal(closed, 1);
  assert.equal(ends, 0, 'close() does not fire onEnd (same as original)');
  assert.equal(downs, 0);
  assert.doesNotThrow(() => link.close());
  assert.equal(closed, 1, 'second close is a no-op');
  assert.equal(link.state, 'end');
});

test('no callbacks fire spontaneously during normal play', async () => {
  const link = new Link('ws://local', 'tok');
  let downs = 0;
  let ends = 0;
  let data = 0;
  let queue = 0;
  let open = 0;
  link.onDown = () => downs++;
  link.onEnd = () => ends++;
  link.onData = () => data++;
  link.onQueue = () => queue++;
  link.onOpen = () => open++;

  link.send(new Uint8Array([9, 8, 7]));
  link.setWorld(true);
  link.setAuto(true);
  link.hidden(120);
  link.shown();
  link.ack();
  link.check();
  link.setAccount('acct');
  link.ctl({ t: 'world', on: false });
  await link.resume();
  await flush();

  assert.equal(open, 1);
  assert.equal(downs, 0);
  assert.equal(ends, 0);
  assert.equal(data, 0);
  assert.equal(queue, 0);
  assert.equal(link.state, 'open');
  assert.equal(wsHits, 0);
  assert.equal(fetchHits, 0);
  link.close();
});
