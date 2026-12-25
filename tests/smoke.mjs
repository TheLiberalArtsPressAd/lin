// End-to-end smoke tests for LinWeb-Fast (Plan C Milestone 1→3).
// Run with: npm test  (or: node tests/smoke.mjs)
//
// These tests use the real mirror JSON under ../奇岩版天堂/website/data/.
// They never touch the network beyond an ephemeral localhost test server.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createServer } from '../serve.mjs';
import {
  REQUIRED_TABLES,
  OPTIONAL_TABLES,
  createDataLoader,
} from '../overlay/js/local-server/data-loader.js';
import { createEngine } from '../overlay/js/local-server/engine.js';
import { createStorage } from '../overlay/js/local-server/storage.js';
import { L1Connection, default as DefaultConnection } from '../overlay/js/protocol.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const MIRROR_DATA = path.resolve(REPO_ROOT, '..', '奇岩版天堂', 'website', 'data');

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const DISK_FETCH = async (url) => {
  const raw = String(url).split('?')[0];
  const rel = raw.replace(/^\/+/, '').replace(/^data\//, '');
  const file = path.join(MIRROR_DATA, rel);
  try {
    const text = await fs.readFile(file, 'utf8');
    return {
      ok: true,
      status: 200,
      json: async () => JSON.parse(text),
    };
  } catch (error) {
    return {
      ok: false,
      status: 404,
      json: async () => {
        throw error;
      },
    };
  }
};

let cachedData = null;
async function loadFullData() {
  if (!cachedData) {
    const loader = createDataLoader({ base: '/data/', fetchImpl: DISK_FETCH });
    cachedData = await loader.loadAll();
  }
  return cachedData;
}

function memoryBackend() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 3000, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function makeEngine(opts = {}) {
  const data = await loadFullData();
  const events = [];
  const storage = opts.storage || createStorage(memoryBackend());
  const rng = opts.rng || (() => 0.01);
  let nowMs = opts.startNow ?? 1_700_000_000_000;
  const clock = {
    get: () => nowMs,
    advance(ms) {
      nowMs += ms;
      return nowMs;
    },
  };
  const engine = await createEngine({
    data,
    storage,
    rng,
    now: () => nowMs,
    autoTick: false,
    emit: (event, payload) => events.push({ ev: event, p: payload }),
    ...(opts.extra || {}),
  });
  return { engine, events, storage, clock, data };
}

function defaultCharSpec(name, extra = {}) {
  return {
    name,
    type: 0,
    sex: 0,
    str: 15,
    dex: 12,
    con: 12,
    wis: 11,
    cha: 9,
    int: 11,
    ...extra,
  };
}

function enterGame(engine, name = 'Hero', extra = {}) {
  engine.login('tester', 'pw', 17);
  engine.commonClick();
  engine.createChar(defaultCharSpec(name, extra));
  return engine.enterWorld(name);
}

function firstIndex(events, name) {
  return events.findIndex((e) => e.ev === name);
}

function lastEvent(events, name) {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].ev === name) return events[i];
  }
  return null;
}

function countInventory(actor) {
  return (actor.inventory || []).reduce((n, item) => n + (Number(item && item.count) || 0), 0);
}

/* ------------------------------------------------------------------ */
/* 1. serve.mjs                                                        */
/* ------------------------------------------------------------------ */

test('serve.mjs serves overlay, mirror cache headers and API stubs', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Overlay file served first, no-cache.
    const overlay = await fetch(`${base}/js/local-server/data-loader.js`);
    assert.equal(overlay.status, 200);
    assert.match(overlay.headers.get('content-type') || '', /javascript/);
    assert.equal(overlay.headers.get('cache-control'), 'no-cache');
    assert.match(await overlay.text(), /export\s+function\s+createDataLoader/);

    // Overlay protocol module (must replace the mirror's protocol.js).
    const protocol = await fetch(`${base}/js/protocol.js`);
    assert.equal(protocol.status, 200);
    assert.match(protocol.headers.get('content-type') || '', /javascript/);
    assert.equal(protocol.headers.get('cache-control'), 'no-cache');
    assert.match(await protocol.text(), /L1Connection/);

    // Mirror data file.
    const items = await fetch(`${base}/data/items.json`);
    assert.equal(items.status, 200);
    assert.equal(items.headers.get('cache-control'), 'no-cache');
    const itemsJson = await items.json();
    assert.ok(itemsJson.$26 && itemsJson.$13);

    // Immutable asset headers (HEAD avoids downloading the binary).
    const gfx = await fetch(`${base}/gfx/0-0.png`, { method: 'HEAD' });
    assert.equal(gfx.status, 200);
    assert.equal(gfx.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(gfx.headers.get('content-type') || '', /image\/png/);

    // API stubs.
    const maint = await fetch(`${base}/api/maint`);
    assert.equal(maint.status, 200);
    assert.equal(maint.headers.get('cache-control'), 'no-store');
    assert.equal(maint.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await maint.json(), { maint: false, until: '' });

    const log = await fetch(`${base}/api/clientlog`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: [] }),
    });
    assert.equal(log.status, 204);

    const preflight = await fetch(`${base}/api/acct`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);

    const unknown = await fetch(`${base}/api/unknown-route`);
    assert.equal(unknown.status, 404);
    assert.equal(unknown.headers.get('content-type')?.includes('application/json'), true);
    assert.deepEqual(await unknown.json(), { ok: false });

    const badMethod = await fetch(`${base}/data/items.json`, { method: 'POST' });
    assert.equal(badMethod.status, 405);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

/* ------------------------------------------------------------------ */
/* 2. data-loader.js                                                   */
/* ------------------------------------------------------------------ */

test('data-loader loads required and optional tables with indexes', async () => {
  const loader = createDataLoader({ base: '/data/', fetchImpl: DISK_FETCH });
  const data = await loader.loadAll();

  for (const name of REQUIRED_TABLES) {
    assert.ok(data[name] !== undefined && data[name] !== null, `required table ${name} loaded`);
  }
  for (const name of OPTIONAL_TABLES) {
    assert.ok(name in data, `optional table ${name} present in data`);
    assert.ok(data[name] !== null, `optional table ${name} loaded from mirror`);
  }

  const idx = data.indexes;
  assert.ok(idx && typeof idx === 'object', 'indexes object exists');
  assert.ok(idx.itemById instanceof Map);
  assert.ok(idx.itemById.get(40010)?.key === '$26');
  assert.ok(idx.skillsBySid instanceof Map);
  assert.equal(idx.skillsBySid.get(4)?.name, '光箭');

  assert.equal(idx.names, data.names);
  assert.equal(idx.names.$26, '治癒藥水');
  assert.ok(idx.npcfn && idx.npcfn['$1354|6377'], 'npcfn indexed');
  assert.ok(idx.npccards && Object.keys(idx.npccards).length > 100, 'npccards indexed');
  assert.equal(idx.npcsay, data.npcsay);
  assert.equal(idx.polys, data.polys);
  assert.equal(idx.armorsets, data.armorsets);
  assert.equal(idx.skillLearn, data['skill-learn']);
  assert.equal(idx['skill-learn'], data['skill-learn']);
  assert.equal(idx.spellwhere, data.spellwhere);
  assert.equal(idx.spract, data.spract);

  assert.ok(idx.teleportsById instanceof Map);
  assert.equal(idx.teleportsById.get(151)?.name, '肯特村莊');
  assert.equal(idx.teleportsById.get(151)?.map, 4);
  assert.ok(Array.isArray(idx.reachableMaps) && idx.reachableMaps.includes(0));

  // loadOptional stays usable and shares the cache.
  const names = await loader.loadOptional('names');
  assert.equal(names, data.names);
});

test('data-loader tolerates optional failures and rejects required failures', async () => {
  const partialFetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/names.json')) return { ok: false, status: 500, json: async () => null };
    if (u.endsWith('/polys.json')) {
      return {
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('broken optional json');
        },
      };
    }
    return DISK_FETCH(url, init);
  };
  const loader = createDataLoader({ base: '/data/', fetchImpl: partialFetch });
  const data = await loader.loadAll();
  assert.equal(data.names, null);
  assert.equal(data.polys, null);
  assert.equal(data.indexes.names, null);
  assert.ok(data.npcfn && Object.keys(data.npcfn).length > 0, 'other optional tables still load');

  const requiredFailFetch = async (url, init) => {
    if (String(url).endsWith('/items.json')) return { ok: false, status: 503, json: async () => null };
    return DISK_FETCH(url, init);
  };
  const broken = createDataLoader({ base: '/data/', fetchImpl: requiredFailFetch });
  await assert.rejects(broken.loadAll(), /無法載入[^\n]*items\.json/);
});

/* ------------------------------------------------------------------ */
/* 3. engine.js — session & world entry                                */
/* ------------------------------------------------------------------ */

test('engine: login, character creation and enterWorld event flow', async () => {
  const { engine, events, storage } = await makeEngine();

  assert.equal(engine.ready, true);
  assert.equal(engine.inWorld, false);
  assert.equal(engine.dead, false);
  assert.ok(engine.auto && typeof engine.auto.tick === 'function');
  assert.ok(engine.data && engine.tables && engine.data.indexes);
  assert.equal(typeof engine.allocId(), 'number');
  const idA = engine.allocId();
  const idB = engine.allocId();
  assert.ok(idB > idA, 'allocId is monotonic');

  // clientVersion emits serverVersion.
  let start = events.length;
  engine.clientVersion();
  assert.ok(firstIndex(events.slice(start), 'serverVersion') >= 0);

  // login emits loginResult 0 then news, but does NOT emit serverVersion.
  start = events.length;
  engine.login('acct-1', 'secret', 17);
  const loginEvents = events.slice(start);
  assert.equal(loginEvents[0].ev, 'loginResult');
  assert.equal(loginEvents[0].p, 0);
  assert.equal(loginEvents[1].ev, 'news');
  assert.ok(!loginEvents.some((e) => e.ev === 'serverVersion'), 'login must not re-emit serverVersion');
  assert.equal(storage.load().account, 'acct-1');

  // commonClick with no characters.
  start = events.length;
  engine.commonClick();
  const emptyClick = events.slice(start);
  assert.equal(emptyClick[0].ev, 'charAmount');
  assert.deepEqual(emptyClick[0].p, { count: 0, max: 8 });
  assert.ok(!emptyClick.some((e) => e.ev === 'charPack'));

  // Validation errors: short name (9), duplicate (6, case-insensitive).
  start = events.length;
  engine.createChar(defaultCharSpec('A'));
  assert.equal(lastEvent(events.slice(start), 'createStatus')?.p, 9);

  start = events.length;
  engine.createChar(defaultCharSpec('Hero'));
  const created = events.slice(start);
  assert.ok(created.some((e) => e.ev === 'newChar'));
  const newChar = created.find((e) => e.ev === 'newChar').p;
  assert.equal(newChar.name, 'Hero');
  assert.equal(newChar.type, newChar.cls);
  assert.equal(newChar.sex, newChar.gender);
  assert.equal(newChar.lawful, newChar.align);
  assert.equal(newChar.gold, 1000);
  assert.equal(newChar.map, 0);

  start = events.length;
  engine.createChar(defaultCharSpec('hero'));
  assert.equal(lastEvent(events.slice(start), 'createStatus')?.p, 6);
  assert.equal(storage.load().characters.length, 1);

  // Creating a second char then deleting it.
  engine.createChar(defaultCharSpec('Second'));
  assert.equal(storage.load().characters.length, 2);
  start = events.length;
  engine.deleteChar('Second');
  assert.equal(lastEvent(events.slice(start), 'deleteResult')?.p, 5);
  assert.equal(storage.load().characters.length, 1);

  start = events.length;
  engine.deleteChar('Nobody');
  assert.equal(lastEvent(events.slice(start), 'deleteResult')?.p, 2);

  // commonClick now returns charAmount + one charPack.
  start = events.length;
  engine.commonClick();
  const clickEvents = events.slice(start);
  assert.deepEqual(clickEvents[0].p, { count: 1, max: 8 });
  const packs = clickEvents.filter((e) => e.ev === 'charPack');
  assert.equal(packs.length, 1);
  assert.equal(packs[0].p.name, 'Hero');
  assert.equal(packs[0].p.type, packs[0].p.cls);
  assert.equal(packs[0].p.sex, packs[0].p.gender);
  assert.equal(packs[0].p.lawful, packs[0].p.align);

  // enterWorld event order and payload shapes.
  start = events.length;
  assert.equal(engine.enterWorld('Hero'), true);
  const worldEvents = events.slice(start);
  const order = ['ownStatus', 'stats', 'hp', 'mp', 'invList', 'skills', 'mapId', 'object', 'mapNpcs'];
  const firsts = order.map((name) => firstIndex(worldEvents, name));
  for (let i = 0; i < firsts.length; i++) {
    assert.ok(firsts[i] >= 0, `event ${order[i]} emitted`);
    if (i > 0) assert.ok(firsts[i] > firsts[i - 1], `${order[i]} emitted after ${order[i - 1]}`);
  }

  const player = engine.player;
  assert.ok(player);
  assert.equal(engine.inWorld, true);
  assert.equal(engine.dead, false);
  assert.equal(player.name, 'Hero');
  assert.equal(player.map, 0);
  assert.equal(player.x, 32616);
  assert.equal(player.y, 32971);
  assert.equal(player.type, player.cls);
  assert.equal(player.sex, player.gender);
  assert.equal(player.lawful, player.align);
  assert.ok(Array.isArray(player.skills) && player.skills.includes(1) && player.skills.includes(4));
  assert.ok(Array.isArray(player.bookmarks));

  const ownStatus = worldEvents.find((e) => e.ev === 'ownStatus').p;
  assert.equal(ownStatus.id, player.id);

  const stats = worldEvents.find((e) => e.ev === 'stats').p;
  assert.equal(stats.level, 1);
  assert.equal(stats.gold, 1000);
  assert.equal(stats.hp, player.hp);
  assert.equal(stats.maxHp, player.maxHp);
  assert.equal(typeof stats.ac, 'number');

  const invList = worldEvents.find((e) => e.ev === 'invList').p;
  assert.ok(Array.isArray(invList));
  const invPotion = invList.find((it) => it && String(it.name).includes('$26'));
  const invDagger = invList.find((it) => it && String(it.name).includes('$13'));
  assert.ok(invPotion, 'starter potion in invList');
  assert.equal(invPotion.count, 20);
  assert.ok(invDagger, 'starter dagger in invList');
  assert.equal(player.equipment.wpn, invDagger.id, 'starter dagger equipped');
  assert.ok(player.inventory.some((it) => it.id === invDagger.id));

  const skillsEvent = worldEvents.find((e) => e.ev === 'skills').p;
  assert.ok(Array.isArray(skillsEvent));
  assert.ok(skillsEvent.length > 0);
  assert.ok(skillsEvent.every((n) => typeof n === 'number'));
  assert.ok(skillsEvent.some((n) => n !== 0));

  const mapEvent = worldEvents.find((e) => e.ev === 'mapId').p;
  assert.equal(typeof mapEvent, 'object');
  assert.equal(mapEvent.map, 0);

  const selfObj = worldEvents.find((e) => e.ev === 'object' && e.p.id === player.id)?.p;
  assert.ok(selfObj, 'self object emitted');
  assert.equal(selfObj.isPc, true);
  assert.equal(selfObj.isItem, false);
  assert.equal(selfObj.x, player.x);
  assert.equal(selfObj.y, player.y);

  const npcObjs = worldEvents.filter(
    (e) => e.ev === 'object' && e.p.id !== player.id && e.p.isPc === false && e.p.isItem === false
  );
  assert.ok(npcObjs.length >= 12, 'NPC/mob objects emitted');
  assert.equal(engine.npcs.size, 12);
  assert.equal(engine.mobs.size, 11);
  assert.equal(engine.objects.size, 0);

  const mapNpcs = worldEvents.find((e) => e.ev === 'mapNpcs').p;
  assert.equal(mapNpcs.map, 0);
  assert.ok(Array.isArray(mapNpcs.list));
  assert.equal(mapNpcs.list.length, 12);
  assert.ok(mapNpcs.list.every((n) => typeof n.id === 'number' && typeof n.name === 'string' && typeof n.gfx === 'number'));

  const savedChar = storage.load().characters.find((c) => c.name === 'Hero');
  assert.ok(savedChar.skills.includes(1) && savedChar.skills.includes(4));
});

/* ------------------------------------------------------------------ */
/* 4. engine.js — movement, heading, portals, web teleport             */
/* ------------------------------------------------------------------ */

test('engine: movement, heading, portals and web teleport', async () => {
  const { engine, events, data } = await makeEngine();
  assert.equal(enterGame(engine, 'Walker'), true);
  const player = engine.player;

  const sx = player.x;
  const sy = player.y;

  // dir 2 => dx=1, dy=0
  let start = events.length;
  engine.move(sx, sy, 2);
  assert.equal(player.x, sx + 1);
  assert.equal(player.y, sy);
  assert.equal(player.heading, 2);
  let moveEv = lastEvent(events.slice(start), 'move');
  assert.equal(moveEv.p.id, player.id);
  assert.equal(moveEv.p.x, sx + 1);
  assert.equal(moveEv.p.y, sy);
  assert.equal(moveEv.p.heading, 2);

  // dir 4 => dx=0, dy=1
  start = events.length;
  engine.move(player.x, player.y, 4);
  assert.equal(player.x, sx + 1);
  assert.equal(player.y, sy + 1);
  assert.equal(player.heading, 4);
  moveEv = lastEvent(events.slice(start), 'move');
  assert.equal(moveEv.p.y, sy + 1);

  // stepToward moves one tile diagonally toward target.
  const beforeStep = { x: player.x, y: player.y };
  engine.stepToward(player.x + 5, player.y + 4);
  assert.equal(player.x - beforeStep.x, 1);
  assert.equal(player.y - beforeStep.y, 1);

  start = events.length;
  engine.changeHeading(7);
  assert.equal(player.heading, 7);
  assert.equal(lastEvent(events.slice(start), 'heading')?.p.heading, 7);

  // Web teleport id 121: 說話之島村莊 (map 0, 32583, 32924, price 500).
  const tp121 = data.teleports.find((t) => t.id === 121);
  assert.ok(tp121);
  const goldBefore = player.gold;
  start = events.length;
  assert.equal(engine.webTeleport(121), true);
  assert.equal(player.map, tp121.map);
  assert.equal(player.x, tp121.x);
  assert.equal(player.y, tp121.y);
  assert.equal(player.gold, goldBefore - tp121.price);
  const tpEvents = events.slice(start);
  assert.ok(firstIndex(tpEvents, 'teleport') >= 0);
  assert.ok(firstIndex(tpEvents, 'teleport') < firstIndex(tpEvents, 'mapId'));
  assert.equal(tpEvents.find((e) => e.ev === 'mapId').p.map, tp121.map);
  assert.ok(tpEvents.some((e) => e.ev === 'mapNpcs'));

  // Insufficient gold rejects the teleport.
  const expensive = data.teleports.find((t) => Number(t.price) > player.gold && typeof t.map === 'number');
  assert.ok(expensive, 'mirror has a teleport more expensive than remaining gold');
  const goldNow = player.gold;
  start = events.length;
  assert.equal(engine.webTeleport(expensive.id), false);
  assert.equal(player.gold, goldNow);
  assert.equal(player.map, tp121.map);
  const denied = lastEvent(events.slice(start), 'chat');
  assert.ok(denied && denied.p.type === 3);

  // Portal entry: place at portal, enter map 1, verify teleport/mapId reset.
  assert.equal(engine.chat('.tp 0 32477 32851'), true);
  assert.equal(player.map, 0);
  assert.equal(player.x, 32477);
  assert.equal(player.y, 32851);

  start = events.length;
  assert.equal(engine.enterPortal(32477, 32851), true);
  assert.equal(player.map, 1);
  const portalEvents = events.slice(start);
  const tpIdx = firstIndex(portalEvents, 'teleport');
  const mapIdx = firstIndex(portalEvents, 'mapId');
  assert.ok(tpIdx >= 0 && mapIdx > tpIdx, 'teleport emitted before mapId');
  assert.equal(portalEvents.find((e) => e.ev === 'mapId').p.map, 1);
  assert.equal(engine.objects.size, 0);
  assert.equal(engine.npcs.size, 0);
  assert.ok(portalEvents.some((e) => e.ev === 'mapNpcs'));
  assert.ok(player.x > 0 && player.y > 0);

  // No portal at (0,0) on map 1.
  assert.equal(engine.enterPortal(0, 0), false);
  assert.equal(player.map, 1);
  assert.equal(engine.mapLoaded(1, player.x, player.y), true);
});

/* ------------------------------------------------------------------ */
/* 5. engine.js — combat, loot, pickup, equip, potion, skill           */
/* ------------------------------------------------------------------ */

test('engine: combat, drops, pickup, equip, potion and skill', async () => {
  const { engine, events, clock, data } = await makeEngine();
  assert.equal(enterGame(engine, 'Fighter'), true);
  const player = engine.player;

  // The deterministic map-0 spawn set includes goblin 45008 (3 HP) at (32630,32966).
  const goblin = [...engine.mobs.values()].find((m) => m.defId === 45008 || m.name === '哥布林');
  assert.ok(goblin, 'goblin spawned on map 0');
  assert.equal(goblin.hp, goblin.maxHp);

  // Refuse an out-of-range attack.
  assert.equal(engine.attack(goblin.id, goblin.x, goblin.y), false);

  // Stand adjacent and attack until dead (cooldown is 500 ms).
  player.x = goblin.x - 1;
  player.y = goblin.y;
  const goldBefore = player.gold;
  const expBefore = player.exp;
  let start = events.length;
  let killed = false;
  for (let i = 0; i < 8 && !killed; i++) {
    clock.advance(1000);
    engine.attack(goblin.id, goblin.x, goblin.y);
    killed = !engine.mobs.has(goblin.id);
  }
  assert.equal(killed, true, 'goblin killed');
  const combatEvents = events.slice(start);
  const attackEv = combatEvents.find((e) => e.ev === 'attack' && e.p.atk === player.id);
  assert.ok(attackEv, 'attack event emitted');
  assert.equal(attackEv.p.tgt, goblin.id);
  assert.ok(attackEv.p.dmg >= 1);
  assert.ok(typeof attackEv.p.heading === 'number');
  assert.ok(combatEvents.some((e) => e.ev === 'aoeDmg' && e.p.atk === player.id && Array.isArray(e.p.list) && e.p.list.some((x) => x.id === goblin.id && x.dmg >= 1)));
  assert.ok(combatEvents.some((e) => e.ev === 'hpMeter' && e.p.id === goblin.id && typeof e.p.ratio === 'number'));
  assert.ok(combatEvents.some((e) => e.ev === 'remove' && e.p === goblin.id));

  assert.ok(player.gold >= goldBefore + 10, 'gold loot from goblin');
  assert.ok(player.exp > expBefore || player.level > 1, 'experience gained');
  assert.ok(engine.objects.size >= 1, 'ground drops created');
  for (const obj of engine.objects.values()) {
    assert.equal(obj.isItem, true);
    assert.equal(obj.map, 0);
    assert.ok(typeof obj.name === 'string' && obj.name.length > 0);
  }

  // Pick up the first ground object via pickUp.
  const firstObj = [...engine.objects.values()][0];
  player.x = firstObj.x;
  player.y = firstObj.y;
  const invTotalBefore = countInventory(player);
  start = events.length;
  assert.equal(engine.pickUp(firstObj.x, firstObj.y, firstObj.id, firstObj.count), true);
  assert.equal(engine.objects.has(firstObj.id), false);
  assert.equal(countInventory(player), invTotalBefore + firstObj.count);
  assert.ok(events.slice(start).some((e) => e.ev === 'remove' && e.p === firstObj.id));

  // Pick up another object with pickUpObject (AutoHunt path), when present.
  const secondObj = [...engine.objects.values()][0];
  if (secondObj) {
    player.x = secondObj.x + 1;
    player.y = secondObj.y;
    const before = countInventory(player);
    assert.equal(engine.pickUpObject(secondObj.id), true);
    assert.equal(engine.objects.has(secondObj.id), false);
    assert.ok(countInventory(player) > before);
  }

  // Equip a weapon that was picked up (broad sword $66 from goblin drops).
  const weaponItem = player.inventory.find((it) => {
    const name = String(it.name || '');
    return name.includes('$66') || (name.includes('$13') && !it.name.endsWith('($9)') && it.id !== player.equipment.wpn);
  });
  if (weaponItem) {
    start = events.length;
    const eq = engine.useItem(weaponItem.id);
    assert.equal(eq.used, true);
    assert.equal(eq.kind, 'equip');
    assert.equal(player.equipment.wpn, weaponItem.id);
    const equipEvents = events.slice(start);
    assert.ok(equipEvents.some((e) => e.ev === 'visual' && e.p.id === player.id && typeof e.p.weapon === 'number'));
    assert.ok(equipEvents.some((e) => e.ev === 'stats'));
    assert.match(weaponItem.name, /\(\$9\)\s*$/);
  }

  // invIds emits a Map keyed by object id, with bound/locked/soft properties.
  start = events.length;
  const ids = engine.invIds();
  assert.ok(ids instanceof Map);
  assert.ok(ids.size >= 2);
  assert.ok(ids.bound instanceof Set);
  assert.ok(ids.soft instanceof Set);
  assert.equal(lastEvent(events.slice(start), 'invIds')?.p, ids);

  // Use an HP potion after taking damage.
  const potion = player.inventory.find((it) => it && String(it.name).includes('$26'));
  assert.ok(potion && potion.count >= 19);
  const potionCountBefore = potion.count;
  player.hp = 5;
  start = events.length;
  const used = engine.useItem(potion.id);
  assert.equal(used.used, true);
  assert.equal(used.kind, 'hp');
  assert.ok(player.hp > 5);
  assert.equal(potion.count, potionCountBefore - 1);
  const potionEvents = events.slice(start);
  assert.ok(potionEvents.some((e) => e.ev === 'hp'));
  assert.ok(potionEvents.some((e) => e.ev === 'hpMeter'));
  assert.ok(potionEvents.some((e) => e.ev === 'invUpdate' || e.ev === 'invDel'));

  // Offensive skill 光箭 (sid 4, range 10): out-of-range refused, close cast hits.
  const skill4 = data.skills.find((s) => s.sid === 4);
  assert.ok(skill4);
  const target = [...engine.mobs.values()].find((m) => !m.dead && m.hp > 0);
  assert.ok(target, 'another mob available for skill test');
  assert.ok(Array.isArray(player.skills) && player.skills.includes(4));

  player.mp = player.maxMp;
  player.x = target.x + 50;
  player.y = target.y + 50;
  const mpBeforeRefusal = player.mp;
  assert.equal(engine.useSkill(4, { id: target.id }), false);
  assert.equal(player.mp, mpBeforeRefusal, 'refused skill consumes no MP');

  player.x = target.x + 4;
  player.y = target.y;
  clock.advance(2000);
  start = events.length;
  const targetHpBefore = target.hp;
  assert.equal(engine.useSkill(4, { id: target.id }), true);
  assert.equal(player.mp, mpBeforeRefusal - skill4.mp);
  const skillEvents = events.slice(start);
  assert.ok(skillEvents.some((e) => e.ev === 'mp'));
  assert.ok(skillEvents.some((e) => e.ev === 'attack' && e.p.atk === player.id && e.p.tgt === target.id));
  assert.ok(skillEvents.some((e) => e.ev === 'aoeDmg' && e.p.atk === player.id));
  assert.ok(!engine.mobs.has(target.id) || target.hp < targetHpBefore);

  // Cooldown refusal returns false and keeps MP.
  const mpAfterCast = player.mp;
  assert.equal(engine.useSkill(4, { id: target.id }), false);
  assert.equal(player.mp, mpAfterCast);

  // Healing skill 初級治癒術 (sid 1) heals and emits hp/effect.
  clock.advance(2000);
  player.hp = 4;
  player.mp = Math.max(player.mp, skill4.mp + 10);
  start = events.length;
  assert.equal(engine.useSkill(1, {}), true);
  assert.ok(player.hp > 4);
  const healEvents = events.slice(start);
  assert.ok(healEvents.some((e) => e.ev === 'hp' && e.p.hp > 4));
  assert.ok(healEvents.some((e) => e.ev === 'effect' && e.p.id === player.id));
});

/* ------------------------------------------------------------------ */
/* 6. engine.js — enhance, bookmarks, GM chat, save/reload             */
/* ------------------------------------------------------------------ */

test('engine: enhance, bookmarks, GM chat and save reload', async () => {
  const { engine, events, storage, data } = await makeEngine();
  assert.equal(enterGame(engine, 'Keeper'), true);
  const player = engine.player;

  // GM item creation: numeric template id with enchant + scroll stack.
  engine.gmItem(1, 1, 3);
  const target = player.inventory.find((it) => String(it.name).includes('+3 $13'));
  assert.ok(target, 'gmItem adds +3 dagger');
  const scroll = player.inventory.find((it) => it.id !== target.id && String(it.name).includes('$26'));
  assert.ok(scroll, 'scroll stack exists');

  let start = events.length;
  const enh = engine.enhanceBatch('w', target.id, [scroll.id]);
  assert.equal(enh.ok, true);
  assert.equal(enh.en0, 3);
  assert.equal(enh.en1, 4);
  assert.equal(target.name.includes('+4 $13'), true);
  const enhEv = lastEvent(events.slice(start), 'enhBroadcast');
  assert.ok(enhEv, 'enhBroadcast emitted');
  assert.equal(enhEv.p.name, 'Keeper');
  assert.equal(enhEv.p.code, '$13');
  assert.equal(enhEv.p.fail, false);
  assert.equal(enhEv.p.en0, 3);
  assert.equal(enhEv.p.en1, 4);
  assert.equal(typeof enhEv.p.icon, 'number');

  // An extra gmItem can be deleted by id.
  const extra = engine.gmItem(1, 1);
  assert.ok(extra);
  assert.equal(engine.deleteItem(extra.id), true);
  assert.equal(player.inventory.some((it) => it.id === extra.id), false);

  // Bookmarks: add, recolor, add second, delete.
  start = events.length;
  const bm = engine.addBookmark('Home', 'red');
  assert.ok(bm && bm.id);
  assert.equal(bm.name, 'Home');
  assert.equal(bm.color, 'red');
  assert.equal(bm.x, player.x);
  assert.equal(bm.y, player.y);
  assert.equal(bm.map, player.map);
  assert.equal(lastEvent(events.slice(start), 'bookmark')?.p.name, 'Home');

  start = events.length;
  engine.bookmarkColor('Home', 'blue');
  assert.equal(player.bookmarks.find((b) => b.name === 'Home').color, 'blue');
  assert.equal(lastEvent(events.slice(start), 'bookmark')?.p.color, 'blue');

  engine.addBookmark('Temp', 'green');
  assert.equal(player.bookmarks.length, 2);
  assert.equal(engine.deleteBookmark('Temp'), true);
  assert.equal(player.bookmarks.length, 1);
  assert.equal(engine.deleteBookmark('Missing'), false);

  // GM chat commands.
  start = events.length;
  assert.equal(engine.chat('.gold 4321'), true);
  assert.equal(player.gold, 4321);
  assert.equal(lastEvent(events.slice(start), 'stats')?.p.gold, 4321);

  const invBeforeItem = countInventory(player);
  engine.chat('.item $13 2');
  assert.equal(countInventory(player), invBeforeItem + 2);

  start = events.length;
  assert.equal(engine.chat('.level 10'), true);
  assert.equal(player.level, 10);
  const lvlEvents = events.slice(start);
  assert.equal(lvlEvents.find((e) => e.ev === 'stats')?.p.level, 10);
  assert.ok(lvlEvents.some((e) => e.ev === 'hp') && lvlEvents.some((e) => e.ev === 'mp'));

  // .tp by numeric map and by teleport name (no cost for GM command).
  const firstMap4 = data.teleports.find((t) => t.map === 4);
  assert.ok(firstMap4);
  assert.equal(engine.chat('.tp 4'), true);
  assert.equal(player.map, 4);
  assert.equal(player.x, firstMap4.x);
  assert.equal(player.y, firstMap4.y);

  const tp121 = data.teleports.find((t) => t.id === 121);
  assert.equal(engine.chat('.tp 說話之島村莊'), true);
  assert.equal(player.map, tp121.map);
  assert.equal(player.x, tp121.x);
  assert.equal(player.y, tp121.y);

  start = events.length;
  engine.chat('.nope');
  assert.ok(events.slice(start).some((e) => e.ev === 'chat' && e.p.type === 3));

  start = events.length;
  assert.equal(engine.chat('hello', 0), true);
  const playerChat = lastEvent(events.slice(start), 'chat');
  assert.equal(playerChat.p.type, 0);
  assert.equal(playerChat.p.text, '[Keeper] hello');
  assert.equal(playerChat.p.id, player.id);

  // Persist and reload into a brand-new engine with the same storage.
  assert.equal(engine.save(), true);
  const saved = storage.load();
  assert.equal(saved.characters.length, 1);
  const savedChar = saved.characters[0];
  assert.equal(savedChar.map, tp121.map);
  assert.equal(savedChar.x, tp121.x);
  assert.equal(savedChar.y, tp121.y);
  assert.equal(savedChar.level, 10);
  assert.equal(savedChar.gold, player.gold);

  const snapshot = {
    map: player.map,
    x: player.x,
    y: player.y,
    level: player.level,
    exp: player.exp,
    gold: player.gold,
    invTotal: countInventory(player),
    hasEnchanted: player.inventory.some((it) => String(it.name).includes('+4 $13')),
    bookmarks: player.bookmarks.map((b) => ({ name: b.name, color: b.color, map: b.map, x: b.x, y: b.y })),
  };

  const { engine: engine2, storage: storage2 } = await makeEngine({ storage });
  assert.equal(storage2, storage);
  assert.equal(engine2.enterWorld('Keeper'), true);
  const p2 = engine2.player;
  assert.equal(p2.map, snapshot.map);
  assert.equal(p2.x, snapshot.x);
  assert.equal(p2.y, snapshot.y);
  assert.equal(p2.level, snapshot.level);
  assert.equal(p2.exp, snapshot.exp);
  assert.equal(p2.gold, snapshot.gold);
  assert.equal(countInventory(p2), snapshot.invTotal);
  assert.equal(p2.inventory.some((it) => String(it.name).includes('+4 $13')), snapshot.hasEnchanted);
  const bm2 = p2.bookmarks.find((b) => b.name === 'Home');
  assert.ok(bm2);
  assert.equal(bm2.color, 'blue');
  assert.equal(bm2.map, snapshot.bookmarks[0].map);
});

/* ------------------------------------------------------------------ */
/* 7. engine.js — AUTO hunt                                            */
/* ------------------------------------------------------------------ */

test('engine: AUTO hunts, drinks potions and logs', async () => {
  const { engine, events, clock } = await makeEngine();
  assert.equal(enterGame(engine, 'Hunter'), true);
  const player = engine.player;

  // Isolate a single low-HP goblin so the deterministic AUTO run is short.
  const goblin = [...engine.mobs.values()].find((m) => m.defId === 45008 || m.name === '哥布林');
  assert.ok(goblin, 'goblin present');
  for (const id of [...engine.mobs.keys()]) {
    if (id !== goblin.id) engine.mobs.delete(id);
  }

  engine.autoSettings({ hpPotPct: 60, mpPotPct: 30, pickup: true, targetMode: 'nearest' });
  assert.ok(events.some((e) => e.ev === 'autoSettings' && e.p.hpPotPct === 60));

  const potion = player.inventory.find((it) => String(it.name).includes('$26'));
  assert.ok(potion);
  const potionCountBefore = potion.count;
  player.hp = 5;

  const invBeforeAuto = countInventory(player);
  assert.equal(engine.autoToggle(true), true);
  assert.equal(player.autoState, 'running');
  assert.ok(events.some((e) => e.ev === 'autoState' && e.p.on === true));
  assert.ok(events.some((e) => e.ev === 'autoTarget'));

  // First tick: AUTO drinks an HP potion below threshold.
  engine.tick(clock.get());
  clock.advance(100);
  assert.ok(player.hp > 5, 'AUTO drank an HP potion');
  const potionAfter = player.inventory.find((it) => it.id === potion.id);
  assert.ok(!potionAfter || potionAfter.count === potionCountBefore - 1);

  // Run ticks until AUTO walks to and kills the goblin.
  let killed = false;
  for (let i = 0; i < 300 && !killed; i++) {
    engine.tick(clock.get());
    clock.advance(100);
    killed = !engine.mobs.has(goblin.id);
  }
  assert.equal(killed, true, 'AUTO killed the goblin');
  const logAtKill = engine.auto.snapshot();
  assert.ok(logAtKill.kills >= 1, 'auto log recorded kill');
  assert.ok(logAtKill.exp >= 5, 'auto log recorded exp');
  assert.ok(logAtKill.gold >= 10, 'auto log recorded gold');

  // Run extra ticks so AUTO approaches and picks up the ground drops.
  const invBeforeLoot = countInventory(player);
  for (let i = 0; i < 200 && engine.objects.size > 0; i++) {
    engine.tick(clock.get());
    clock.advance(100);
  }
  assert.equal(engine.objects.size, 0, 'AUTO picked up ground drops');
  assert.ok(countInventory(player) > invBeforeLoot, 'drops added to inventory');
  assert.ok(countInventory(player) > invBeforeAuto - 1, 'inventory grew from AUTO loot');

  const snapshot = engine.auto.snapshot();
  assert.ok(snapshot.kills >= 1);
  assert.ok(snapshot.exp >= 5);
  assert.ok(snapshot.gold >= 10);
  assert.ok(Array.isArray(snapshot.items) && snapshot.items.length >= 1, 'auto log recorded loot');

  // Stop AUTO: emits autoState off + autoLog.
  assert.equal(engine.autoToggle(false), true);
  assert.equal(player.autoState, 'stopped');
  assert.ok(events.some((e) => e.ev === 'autoState' && e.p.on === false));
  const autoLogEvents = events.filter((e) => e.ev === 'autoLog');
  assert.ok(autoLogEvents.length >= 1, 'autoLog event emitted');
  const finalLog = autoLogEvents[autoLogEvents.length - 1].p;
  assert.ok(finalLog.kills >= 1);
  assert.ok(Array.isArray(finalLog.items));
});

/* ------------------------------------------------------------------ */
/* 8. engine.js — NPC shop and teleport                                */
/* ------------------------------------------------------------------ */

test('engine: NPC shop and teleport', async () => {
  const { engine, events, data } = await makeEngine();
  assert.equal(enterGame(engine, 'Trader'), true);
  const player = engine.player;

  const npcs = [...engine.npcs.values()];
  const teleNpc = npcs.find((n) => n.fn && Array.isArray(n.fn.tele) && n.fn.tele.length);
  const shopNpc = npcs.find((n) => n.fn && n.fn.shop && n.fn.shop.buy);
  assert.ok(teleNpc && shopNpc);
  assert.equal(teleNpc.id, 900000);
  assert.equal(shopNpc.id, 900007);

  // NPC dialog.
  let start = events.length;
  assert.equal(engine.npcTalk(teleNpc.id), true);
  const htmlEv = lastEvent(events.slice(start), 'npcHtml');
  assert.ok(htmlEv && htmlEv.p.id === teleNpc.id);
  assert.equal(typeof htmlEv.p.html, 'string');
  assert.ok(htmlEv.p.html.length > 0);
  assert.ok(Array.isArray(htmlEv.p.data));
  assert.equal(engine.npcTalk(999999), false);

  // Shop buy list.
  start = events.length;
  engine.npcAction(shopNpc.id, 'buy');
  const buyListEv = lastEvent(events.slice(start), 'shopBuy');
  assert.ok(buyListEv, 'shopBuy emitted');
  assert.equal(buyListEv.p.npc, shopNpc.id);
  assert.ok(Array.isArray(buyListEv.p.items) && buyListEv.p.items.length >= 1);
  const row0 = buyListEv.p.items.find((r) => r.order === 0) || buyListEv.p.items[0];
  assert.equal(typeof row0.gfx, 'number');
  assert.equal(typeof row0.price, 'number');
  assert.ok(row0.price > 0);
  assert.equal(typeof row0.name, 'string');
  assert.ok(row0.name.length > 0 && !row0.name.startsWith('$'), 'shop item names resolved via names table');

  const goldBeforeBuy = player.gold;
  const invBeforeBuy = countInventory(player);
  start = events.length;
  engine.npcResult(shopNpc.id, 0, [[row0.order, 2]]);
  assert.equal(player.gold, goldBeforeBuy - row0.price * 2);
  assert.equal(countInventory(player), invBeforeBuy + 2);
  assert.ok(events.slice(start).some((e) => e.ev === 'stats' && e.p.gold === player.gold));
  assert.ok(events.slice(start).some((e) => e.ev === 'shopBuy'), 'shopBuy refreshed after purchase');

  // Shop sell list excludes equipped dagger.
  start = events.length;
  engine.npcAction(shopNpc.id, 'sell');
  const sellListEv = lastEvent(events.slice(start), 'shopSell');
  assert.ok(sellListEv, 'shopSell emitted');
  assert.equal(sellListEv.p.npc, shopNpc.id);
  assert.ok(Array.isArray(sellListEv.p.items));
  const equippedId = player.equipment.wpn;
  assert.ok(!sellListEv.p.items.some((r) => r.id === equippedId), 'equipped item not sellable');

  const potion = player.inventory.find((it) => String(it.name).includes('$26'));
  assert.ok(potion);
  const sellRow = sellListEv.p.items.find((r) => r.id === potion.id);
  assert.ok(sellRow, 'unequipped potion listed for sale');
  const goldBeforeSell = player.gold;
  const potionBeforeSell = potion.count;
  start = events.length;
  engine.npcResult(shopNpc.id, 1, [[potion.id, 1]]);
  assert.equal(player.gold, goldBeforeSell + sellRow.price);
  assert.equal(potion.count, potionBeforeSell - 1);
  assert.ok(events.slice(start).some((e) => e.ev === 'shopSell'), 'shopSell refreshed after sale');

  // Teleporter: 爾瑪's first row is 肯特村莊 (cost 52 -> map 4 @ 33050,32782).
  const kentRow = teleNpc.fn.tele.find((r) => Array.isArray(r) && r[1] === '肯特村莊');
  assert.ok(kentRow, '肯特村莊 row present');
  const kent = data.teleports.find((t) => t.id === 151);
  assert.ok(kent);

  // Insufficient gold blocks the teleport.
  const goldBeforeTele = player.gold;
  player.gold = 0;
  start = events.length;
  assert.equal(engine.npcAction(teleNpc.id, kentRow[0]), false);
  assert.equal(player.map, 0);
  assert.ok(events.slice(start).some((e) => e.ev === 'chat' && e.p.type === 3));

  // With enough gold the teleport succeeds and charges the NPC fee (52).
  player.gold = goldBeforeTele;
  start = events.length;
  assert.equal(engine.npcAction(teleNpc.id, kentRow[0]), true);
  assert.equal(player.map, kent.map);
  assert.equal(player.x, kent.x);
  assert.equal(player.y, kent.y);
  assert.equal(player.gold, goldBeforeTele - Number(kentRow[2]));
  const teleEvents = events.slice(start);
  assert.ok(firstIndex(teleEvents, 'teleport') >= 0);
  assert.ok(firstIndex(teleEvents, 'teleport') < firstIndex(teleEvents, 'mapId'));
  assert.equal(teleEvents.find((e) => e.ev === 'mapId').p.map, 4);

  assert.equal(engine.npcAmount(teleNpc.id, 1, 'x'), false);
});

/* ------------------------------------------------------------------ */
/* 9. protocol.js — L1Connection basics                                */
/* ------------------------------------------------------------------ */

test('protocol: init async, wildcard, emit/on compatibility and forwarding', async () => {
  assert.equal(DefaultConnection, L1Connection);

  const { engine } = await makeEngine();
  const sent = [];
  const conn = new L1Connection((data) => sent.push(data), { engine });

  let initCalls = 0;
  let initWild = null;
  assert.equal(conn.on('init', () => initCalls++), conn, 'on returns this');
  assert.equal(conn.on('*', (ev, data) => {
    if (ev === 'init') initWild = data;
  }), conn, 'wildcard on returns this');
  assert.equal(initCalls, 0, 'constructor must not emit init synchronously');

  await waitFor(() => initCalls === 1, 2000, 'protocol init event');
  assert.equal(initCalls, 1);
  assert.equal(conn.feed('abc'), false);
  assert.equal(conn.loginArg, undefined);
  assert.equal(typeof conn.account, 'string');

  // Direct emit/on compatibility; wildcard receives (event, payload).
  const seen = [];
  const seenWild = [];
  conn.on('custom', (data) => seen.push(data));
  conn.on('custom', () => {
    throw new Error('handler errors must not escape');
  });
  conn.on('custom', (data) => seen.push({ afterThrow: data }));
  conn.on('*', (ev, data) => {
    if (ev === 'custom') seenWild.push({ ev, data });
  });
  assert.equal(conn.emit('custom', { n: 1 }), conn);
  assert.deepEqual(seen, [{ n: 1 }, { afterThrow: { n: 1 } }]);
  assert.deepEqual(seenWild, [{ ev: 'custom', data: { n: 1 } }]);

  // Engine events are forwarded through the protocol's emit.
  const forwarded = [];
  conn.on('probe', (data) => forwarded.push(data));
  engine.emit('probe', { ok: true });
  assert.deepEqual(forwarded, [{ ok: true }]);

  // Engine method forwarding.
  let versions = 0;
  conn.on('serverVersion', () => versions++);
  conn.clientVersion();
  assert.ok(versions >= 1);
  assert.equal(conn.hello(), true);
  assert.equal(conn.close(), true);
  assert.equal(conn.close(), true, 'close is idempotent');
  assert.equal(conn.feed('ignored'), false);
});

/* ------------------------------------------------------------------ */
/* 10. protocol.js — full login-to-world flow                          */
/* ------------------------------------------------------------------ */

const NOOP_METHODS = [
  'answer', 'boxOpenAll', 'bringStone', 'itemLock', 'craftList', 'craftMake', 'mall',
  'whisper', 'who', 'sellQuery', 'sellItem', 'ranking', 'promo', 'partyRecruit',
  'taxRate', 'castleAdmin', 'adminBy', 'admin', 'manager', 'setAccount', 'petCollars',
  'mateBuff', 'collect', 'arrowPickClear', 'arrowPickOthers', 'toPlayer', 'pumpkin',
  'trade', 'tradeAdd', 'tradeOk', 'tradeCancel', 'tradeChat', 'signin', 'support',
  'clanHist', 'daily', 'mail', 'mailWrite', 'learnMagic', 'learnMagicList', 'learnAllMagic',
  'classChange', 'raiseAttr', 'expBreak', 'prefsLoad', 'prefsSave', 'offlineLog',
  'monthCard', 'deathResBuy', 'deathResList', 'dollGift', 'dollSwap', 'focus', 'friend',
  'gearSet', 'highpet', 'compDismiss', 'compEquip', 'compFeed', 'compGear', 'compSettings',
  'compUnequip', 'petSettings', 'autoBuyResume', 'bless', 'build', 'guild', 'partyBuff',
  'silh', 'summon', 'teleport', 'town', 'server',
];

const FORWARDED_METHODS = [
  'clientVersion', 'login', 'commonClick', 'createChar', 'deleteChar', 'enterWorld',
  'changeChar', 'webLogout', 'restart', 'hello', 'keepAlive', 'mapLoaded', 'move',
  'stepToward', 'changeHeading', 'attack', 'useSkill', 'enterPortal', 'webTeleport',
  'mapNpcs', 'pickUp', 'pickUpObject', 'dropItem', 'deleteItem', 'useItem', 'useItemById',
  'invIds', 'enhanceBatch', 'gmItem', 'autoToggle', 'autoSettings', 'autoState',
  'autoFocus', 'autoPing', 'autoLogReset', 'autoLog', 'npcTalk', 'npcAction', 'npcAmount',
  'npcResult', 'addBookmark', 'bookmarkColor', 'deleteBookmark', 'chat',
];

test('protocol: full login to world flow through L1Connection', async () => {
  const data = await loadFullData();
  const storage = createStorage(memoryBackend());
  let nowMs = 1_700_000_000_000;
  const sent = [];
  const conn = new L1Connection((payload) => sent.push(payload), {
    engineOptions: {
      data,
      storage,
      rng: () => 0.01,
      now: () => nowMs,
      autoTick: false,
    },
  });

  const events = [];
  const newChars = [];
  const packs = [];
  let charMax = 0;
  let charCount = -1;
  let newsCalls = 0;

  conn.on('*', (ev, payload) => {
    events.push({ ev, p: payload });
    if (ev === 'init') conn.clientVersion();
    else if (ev === 'serverVersion') conn.login('flow-acct', 'pw', 17);
    else if (ev === 'news') {
      newsCalls++;
      conn.commonClick();
    } else if (ev === 'charAmount') {
      charCount = payload.count;
      charMax = payload.max;
      packs.length = 0;
    } else if (ev === 'charPack') {
      packs.push(payload);
    }
  });
  conn.on('newChar', (payload) => newChars.push(payload));

  await waitFor(() => charCount === 0, 3000, 'initial charAmount');

  const namesAtLogin = events.map((e) => e.ev);
  const loginIdx = namesAtLogin.indexOf('loginResult');
  const newsIdx = namesAtLogin.indexOf('news');
  const amountIdx = namesAtLogin.indexOf('charAmount');
  assert.ok(loginIdx >= 0 && newsIdx > loginIdx && amountIdx > newsIdx);
  assert.equal(events[loginIdx].p, 0);
  assert.equal(charMax, 8);
  assert.equal(newsCalls, 1);
  assert.equal(storage.load().account, 'flow-acct');

  // API surface expected by main.js.
  for (const name of FORWARDED_METHODS) {
    assert.equal(typeof conn[name], 'function', `forwarded method ${name} exists`);
  }
  for (const name of NOOP_METHODS) {
    assert.equal(typeof conn[name], 'function', `no-op method ${name} exists`);
  }
  assert.doesNotThrow(() => {
    assert.equal(conn.answer(), false);
    assert.equal(conn.boxOpenAll(), false);
    assert.equal(conn.mateBuff(0, null), false);
    assert.equal(conn.mall(0), false);
    assert.equal(conn.whisper('x', 'y'), false);
  });

  // Create through the connection; main.js registers newChar handler.
  conn.createChar(defaultCharSpec('Flow', { sex: 1 }));
  assert.equal(newChars.length, 1);
  assert.equal(newChars[0].name, 'Flow');
  assert.equal(newChars[0].sex, 1);
  assert.equal(newChars[0].type, newChars[0].cls);
  assert.equal(newChars[0].lawful, newChars[0].align);

  // commonClick -> charAmount(1) + one charPack.
  events.length = 0;
  conn.commonClick();
  assert.equal(charCount, 1);
  assert.equal(charMax, 8);
  assert.equal(packs.length, 1);
  assert.equal(packs[0].name, 'Flow');
  assert.equal(packs[0].sex, 1);
  assert.equal(packs[0].type, packs[0].cls);

  // enterWorld through the connection emits the full event stream.
  events.length = 0;
  assert.equal(conn.enterWorld('Flow'), true);
  const byName = (name) => events.filter((e) => e.ev === name);
  assert.equal(byName('ownStatus').length, 1);
  assert.equal(byName('stats').length >= 1, true);
  assert.equal(byName('hp').length >= 1, true);
  assert.equal(byName('mp').length >= 1, true);
  assert.equal(byName('invList').length, 1);
  assert.equal(byName('skills').length, 1);
  assert.equal(byName('mapId').length, 1);
  assert.equal(typeof byName('mapId')[0].p, 'object');
  assert.equal(byName('mapId')[0].p.map, 0);
  assert.equal(byName('mapNpcs').length, 1);
  assert.equal(byName('mapNpcs')[0].p.map, 0);
  assert.equal(byName('mapNpcs')[0].p.list.length, 12);

  const selfId = byName('ownStatus')[0].p.id;
  const objects = byName('object').map((e) => e.p);
  assert.ok(objects.some((o) => o.id === selfId && o.isPc === true));
  assert.ok(objects.some((o) => o.id !== selfId && o.isPc === false && o.isItem === false));

  // Forwarded world actions work end to end through the connection.
  const player = conn.engine?.player;
  if (player) {
    const startX = player.x;
    assert.equal(conn.move(startX, player.y, 2), true);
    assert.equal(conn.changeHeading(5), true);
  }
  assert.equal(conn.keepAlive() === false || conn.keepAlive() === true, true);
  assert.equal(conn.close(), true);
  assert.equal(conn.feed('ignored'), false);
});
