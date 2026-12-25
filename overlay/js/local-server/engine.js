// Local single-player server engine for LinWeb-Fast.
//
// Pure ES module (browser + Node 20+), no DOM or Node-only imports. The engine
// drives session flow, the local world, combat, inventory, NPCs, AUTO hunting
// and persistence on top of the static mirror data tables.

import { createDataLoader, optimizeIndexes } from './data-loader.js';
import { createStorage, normalizeCharacter } from './storage.js';
import { AutoHunt } from './auto-hunt.js';
import {
  invIdsPayload,
  itemTemplateOf,
  resolveItemTemplate,
  makeItem,
  addItem,
  removeItemCount,
  recalcActor,
  useItem as useInventoryItem,
  dropItem as dropInventoryItem,
  enhanceBatch as enhanceBatchItems,
  shopBuyList,
  shopSellList,
  buyItems,
  sellItems,
  statsPayload,
  stripEquipSuffix,
  decomposeName,
} from './inventory.js';
import { buildSpawnPoints, buildNpcSpawns, portalAt } from './spawns.js';
import {
  applyLevelUps,
  computeHit,
  computeMobHit,
  rollMobDrops,
  rollMobGold,
} from './combat.js';

const DX = [0, 1, 1, 1, 0, -1, -1, -1];
const DY = [-1, -1, 0, 1, 1, 1, 0, -1];
const MAX_CHARACTERS = 8;
const ATTACK_COOLDOWN_MS = 500;
const SKILL_COOLDOWN_MS = 800;
const RESPAWN_MS = 12000;
const REVIVE_MS = 3000;
const MOB_ATTACK_MS = 1200;
const MOB_MOVE_MS = 400;
const MOB_AGGRO_RANGE = 12;
const DEFAULT_X = 32616;
const DEFAULT_Y = 32971;
const MAX_LEVEL = 99;
const TP_SUFFIX = /(村莊|城鎮|地監|洞穴|森林|神殿|港口|草原|綠洲|吊橋|葡萄園|要塞)$/;

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

function toInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function toFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, lo, hi) {
  return value < lo ? lo : value > hi ? hi : value;
}

function mod8(n) {
  return ((toInt(n, 0) % 8) + 8) % 8;
}

function sign(n) {
  return n > 0 ? 1 : n < 0 ? -1 : 0;
}

function chebyshev(a, b) {
  const ax = toFinite(a && a.x, 0);
  const ay = toFinite(a && a.y, 0);
  const bx = toFinite(b && b.x, 0);
  const by = toFinite(b && b.y, 0);
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

function deepClone(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(deepClone);
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

// Deterministic RNG used when `options.rng` is supplied as a numeric seed.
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

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function dirForDelta(dx, dy) {
  const sx = sign(dx);
  const sy = sign(dy);
  if (sx === 0 && sy === -1) return 0;
  if (sx === 1 && sy === -1) return 1;
  if (sx === 1 && sy === 0) return 2;
  if (sx === 1 && sy === 1) return 3;
  if (sx === 0 && sy === 1) return 4;
  if (sx === -1 && sy === 1) return 5;
  if (sx === -1 && sy === 0) return 6;
  if (sx === -1 && sy === -1) return 7;
  return -1;
}

function hpMeterRatio(actor) {
  const maxHp = Math.max(1, toFinite(actor && actor.maxHp, 1));
  const hp = toFinite(actor && actor.hp, 0);
  return Math.max(0, Math.min(100, Math.round((hp / maxHp) * 100)));
}

/* ------------------------------------------------------------------ */
/* teleport label resolver (proven against npcfn tele rows)            */
/* ------------------------------------------------------------------ */

function normalizeLabel(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/\s+/g, '')
    .trim();
}

function stripGenericLabel(value) {
  let out = normalizeLabel(value);
  let prev = null;
  let guard = 0;
  do {
    prev = out;
    out = out.replace(TP_SUFFIX, '');
    guard += 1;
  } while (out !== prev && out.length > 2 && guard < 16);
  return out;
}

function compareEntryIds(a, b) {
  const na = Number(a && a.id);
  const nb = Number(b && b.id);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  const sa = String(a && a.id);
  const sb = String(b && b.id);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function resolveTeleportEntries(label, teleports) {
  const want = normalizeLabel(label);
  const list = Array.isArray(teleports) ? teleports : [];
  if (!want) return [];
  const scored = [];
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const name = normalizeLabel(t.name);
    if (!name) continue;
    let score = 0;
    if (name === want) score = 1000;
    else if (name.startsWith(want)) score = 800 - (name.length - want.length);
    else if (want.startsWith(name)) score = 700 - (want.length - name.length);
    else {
      const cat = normalizeLabel(t.cat);
      if (cat && (name.startsWith(cat) || want.startsWith(cat))) {
        score = Math.max(score, 300 + cat.length * 20);
      }
      if (name.includes(want) || want.includes(name)) {
        score = Math.max(score, 500 - Math.abs(name.length - want.length));
      }
      const core = stripGenericLabel(want);
      if (core.length >= 2) {
        if (name.includes(core)) score = Math.max(score, 420 - (name.length - core.length));
        else if (core.includes(name)) score = Math.max(score, 400 - (core.length - name.length));
      }
      let shared = 0;
      while (shared < name.length && shared < want.length && name[shared] === want[shared]) shared += 1;
      if (shared >= 2) score = Math.max(score, 20 * shared);
    }
    if (score > 0) {
      if (want.endsWith('村莊') && t.kind === '村莊') score += 40;
      scored.push({ score, t });
    }
  }
  scored.sort((a, b) => b.score - a.score || compareEntryIds(a.t, b.t));
  return scored;
}

function resolveTeleportEntry(label, teleports) {
  const list = resolveTeleportEntries(label, teleports);
  return list.length ? list[0].t : null;
}

export async function createEngine(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const data = opts.data || (await createDataLoader({ base: opts.base || '/data/', fetchImpl: opts.fetchImpl }).loadAll());
  const indexes = opts.indexes || data.indexes || optimizeIndexes(data).indexes;
  const storage = opts.storage || createStorage();
  let rng;
  if (typeof opts.rng === 'function') rng = opts.rng;
  else if (typeof opts.rng === 'number' && Number.isFinite(opts.rng)) rng = mulberry32(opts.rng);
  else rng = Math.random;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const tables = {
    ...data,
    indexes,
    skillLearn: indexes.skillLearn ?? data['skill-learn'] ?? null,
  };

  let nextId = 1_000_000;
  let timer = null;

  function allocId() {
    const id = nextId;
    nextId += 1;
    return id;
  }

  const engine = {
    ready: true,
    inWorld: false,
    dead: false,
    player: null,
    mobs: new Map(),
    objects: new Map(),
    npcs: new Map(),
    data,
    indexes,
    tables,
    storage,
    emit: typeof opts.emit === 'function' ? opts.emit : () => {},
    rng,
    now,
    allocId,
    save: () => true,
    tick: () => {},
    stop: () => {},
    _deadAt: [],
    _spawnDefs: [],
    _nextAttackAt: 0,
    _nextSkillAt: 0,
    _tickCount: 0,
    _reviveAt: 0,
  };

  function fire(event, payload) {
    try {
      const fn = engine.emit;
      if (typeof fn === 'function') fn(event, payload);
    } catch {
      /* listener errors must never break the engine */
    }
  }

  /* ---------------- persistence ---------------- */

  function save() {
    try {
      const state = storage.load();
      const p = engine.player;
      if (!p) return true;
      const chars = Array.isArray(state.characters) ? state.characters : [];
      let idx = chars.findIndex((c) => c && String(c.id) === String(p.charId));
      if (idx < 0) idx = chars.findIndex((c) => c && c.name === p.name);
      if (idx < 0) return false;
      const base = chars[idx] || {};
      const autoSettings =
        engine.auto && typeof engine.auto.getSettings === 'function' ? engine.auto.getSettings() : base.auto || {};
      const playerAuto = p.auto && typeof p.auto === 'object' ? p.auto : {};
      const auto = {
        ...(autoSettings && typeof autoSettings === 'object' ? autoSettings : {}),
        ...(playerAuto && typeof playerAuto === 'object' ? playerAuto : {}),
      };
      const record = {
        ...base,
        id: base.id || String(p.charId || ''),
        name: p.name || base.name,
        cls: toInt(p.cls ?? p.type, toInt(base.cls, 0)),
        gender: toInt(p.gender ?? p.sex, toInt(base.gender, 0)),
        level: Math.max(1, toInt(p.level, 1)),
        exp: Math.max(0, toInt(p.exp, 0)),
        hp: Math.max(0, toInt(p.hp, 1)),
        mp: Math.max(0, toInt(p.mp, 0)),
        maxHp: Math.max(1, toInt(p.maxHp, 1)),
        maxMp: Math.max(0, toInt(p.maxMp, 0)),
        ac: toInt(p.ac, 10),
        mr: toInt(p.mr, 0),
        str: toInt(p.str, 13),
        dex: toInt(p.dex, 11),
        con: toInt(p.con, 12),
        int: toInt(p.int, 11),
        wis: toInt(p.wis, 11),
        cha: toInt(p.cha, 9),
        align: toInt(p.align ?? p.lawful, 0),
        gold: Math.max(0, toInt(p.gold, 0)),
        map: Math.max(0, toInt(p.map, 0)),
        x: toInt(p.x, DEFAULT_X),
        y: toInt(p.y, DEFAULT_Y),
        heading: mod8(p.heading || 0),
        inventory: deepClone(Array.isArray(p.inventory) ? p.inventory : []),
        equipment: deepClone(p.equipment && typeof p.equipment === 'object' ? p.equipment : {}),
        skills: Array.isArray(p.skills) ? p.skills.map((v) => toInt(v, 0)).filter((v) => v > 0) : [],
        bookmarks: deepClone(Array.isArray(p.bookmarks) ? p.bookmarks : []),
        buffs: deepClone(p.buffs && typeof p.buffs === 'object' ? p.buffs : {}),
        auto,
        autoState: engine.auto && engine.auto.enabled ? 'running' : 'stopped',
        updatedAt: toFinite(Number(engine.now()), Date.now()),
      };
      const normalized = normalizeCharacter(record);
      chars[idx] = normalized;
      state.characters = chars;
      state.selectedId = normalized.id;
      state.account = typeof state.account === 'string' ? state.account : '';
      storage.save(state);
      return true;
    } catch {
      return false;
    }
  }
  engine.save = save;

  /* ---------------- payload helpers ---------------- */

  function displayChar(char) {
    const c = deepClone(char || {});
    c.cls = toInt(c.cls, 0);
    c.gender = toInt(c.gender, 0);
    c.align = toInt(c.align, 0);
    c.type = c.cls;
    c.sex = c.gender;
    c.lawful = c.align;
    return c;
  }

  function selfPayload(p) {
    return {
      id: p.id,
      x: p.x,
      y: p.y,
      heading: p.heading,
      gfx: toInt(p.gfx, 0),
      status: toInt(p.weapon, 0),
      name: p.name,
      title: p.title || '',
      clan: p.clan || '',
      clanId: toInt(p.clanId, 0),
      isPc: true,
      isItem: false,
      speed: 180,
      light: 0,
      flags: 0,
      lawful: toInt(p.align ?? p.lawful, 0),
      brave: toInt(p.brave, 0),
      third: false,
    };
  }

  function npcObjectPayload(npc) {
    return {
      id: npc.id,
      x: npc.x,
      y: npc.y,
      gfx: npc.gfx,
      heading: 0,
      status: 0,
      name: npc.name,
      title: npc.title || '',
      isPc: false,
      isItem: false,
      speed: 0,
      light: 0,
      flags: 0,
    };
  }

  function mobObjectPayload(mob) {
    return {
      id: mob.id,
      x: mob.x,
      y: mob.y,
      gfx: toInt(mob.gfx, 0),
      heading: toInt(mob.heading, 0),
      name: mob.name,
      status: 0,
      isPc: false,
      isItem: false,
      hp: mob.hp,
      maxHp: mob.maxHp,
      lv: mob.lv,
      speed: toInt(mob.speed, 0),
      light: 0,
      flags: 0,
    };
  }

  function groundObjectPayload(obj) {
    return {
      id: obj.id,
      x: obj.x,
      y: obj.y,
      gfx: toInt(obj.gfx, 0),
      heading: 0,
      isItem: true,
      isPc: false,
      count: obj.count,
      name: obj.name,
      bless: toInt(obj.bless, 0),
      attrKey: obj.attrKey || '',
      flags: 0,
    };
  }

  function skillsMasks(p) {
    const masks = [];
    const learned = Array.isArray(p && p.skills) ? p.skills : [];
    const skillsList = Array.isArray(data.skills) ? data.skills : [];
    for (const raw of learned) {
      const sid = Number(raw);
      if (!Number.isFinite(sid)) continue;
      const def =
        (indexes.skillsBySid && typeof indexes.skillsBySid.get === 'function' && indexes.skillsBySid.get(sid)) ||
        skillsList.find((s) => s && Number(s.sid) === sid) ||
        null;
      const lv = Math.max(1, toInt(def && def.lv, 1));
      const slot = Math.floor((lv - 1) / 10);
      const bit = (def && Number(def.bit)) || (1 << ((sid - 1) % 31));
      for (let i = 0; i <= slot; i++) if (!Number.isFinite(masks[i])) masks[i] = 0;
      masks[slot] = (masks[slot] || 0) | bit;
    }
    for (let i = 0; i < masks.length; i++) if (!Number.isFinite(masks[i])) masks[i] = 0;
    return masks;
  }

  function npcListForMap(mapId) {
    const list = [];
    for (const n of engine.npcs.values()) {
      if (!n) continue;
      list.push({
        id: n.id,
        name: n.name,
        title: n.title || '',
        key: n.key,
        gfx: n.gfx,
        map: n.map,
        x: n.x,
        y: n.y,
      });
    }
    void mapId;
    return list;
  }

  function emitMapNpcs() {
    const map = engine.player ? toInt(engine.player.map, 0) : 0;
    const list = npcListForMap(map);
    fire('mapNpcs', { map, list });
    return list;
  }

  /* ---------------- session ---------------- */

  function clientVersion() {
    fire('serverVersion', 'local');
    return 'local';
  }

  function login(account, password, opcode, ...rest) {
    try {
      const state = storage.load();
      state.account = String(account === undefined || account === null ? '' : account);
      storage.save(state);
    } catch {
      /* ignore persistence errors */
    }
    void password;
    void opcode;
    void rest;
    fire('loginResult', 0);
    fire('news', '歡迎來到 LinWeb-Fast 本地單機版。');
    return true;
  }

  function commonClick() {
    const state = storage.load();
    const chars = Array.isArray(state.characters) ? state.characters : [];
    fire('charAmount', { count: chars.length, max: MAX_CHARACTERS });
    for (const char of chars) fire('charPack', displayChar(char));
    return true;
  }

  function createChar(spec) {
    const s = spec && typeof spec === 'object' ? spec : {};
    const name = String(s.name === undefined || s.name === null ? '' : s.name).trim();
    const charLen = [...name].length;
    if (charLen < 2 || charLen > 10) {
      fire('createStatus', 9);
      return false;
    }
    const state = storage.load();
    const chars = Array.isArray(state.characters) ? state.characters : [];
    if (chars.some((c) => c && String(c.name || '').toLowerCase() === name.toLowerCase())) {
      fire('createStatus', 6);
      return false;
    }
    if (chars.length >= MAX_CHARACTERS) {
      fire('createStatus', 2);
      return false;
    }
    const clsRaw = s.type !== undefined && s.type !== null ? s.type : s.cls !== undefined ? s.cls : 0;
    const cls = Number(clsRaw);
    if (!Number.isInteger(cls) || cls < 0 || cls > 7) {
      fire('createStatus', 2);
      return false;
    }
    const sexRaw = s.sex !== undefined && s.sex !== null ? s.sex : s.gender !== undefined ? s.gender : 0;
    let gender;
    if (sexRaw === 0 || sexRaw === '0' || sexRaw === 'm' || sexRaw === 'male') gender = 0;
    else if (sexRaw === 1 || sexRaw === '1' || sexRaw === 'f' || sexRaw === 'female') gender = 1;
    else {
      fire('createStatus', 2);
      return false;
    }
    const dagger = makeItem(engine, { key: '$13', id: allocId() });
    dagger.name = `${stripEquipSuffix(dagger.name)} ($9)`;
    const potion = makeItem(engine, { key: '$26', count: 20, id: allocId() });
    const skillsList = Array.isArray(data.skills) ? data.skills : [];
    const seen = new Set();
    const skills = [];
    for (const def of skillsList) {
      if (!def) continue;
      const lv = Number(def.lv);
      const sid = Number(def.sid);
      if (!Number.isFinite(lv) || lv > 1 || !Number.isFinite(sid)) continue;
      if (seen.has(sid)) continue;
      seen.add(sid);
      skills.push(sid);
    }
    const raw = {
      id: String(allocId()),
      name,
      cls,
      gender,
      level: 1,
      exp: 0,
      str: s.str !== undefined ? toInt(s.str, 13) : 13,
      dex: s.dex !== undefined ? toInt(s.dex, 11) : 11,
      con: s.con !== undefined ? toInt(s.con, 12) : 12,
      int: s.int !== undefined ? toInt(s.int, 11) : 11,
      wis: s.wis !== undefined ? toInt(s.wis, 11) : 11,
      cha: s.cha !== undefined ? toInt(s.cha, 9) : 9,
      align: 0,
      gold: 1000,
      map: 0,
      x: DEFAULT_X,
      y: DEFAULT_Y,
      heading: 0,
      inventory: [dagger, potion],
      equipment: { wpn: dagger.id },
      skills,
      bookmarks: [],
      buffs: {},
      autoState: 'stopped',
    };
    const char = normalizeCharacter(raw);
    char.baseAc = 10;
    recalcActor(engine, char);
    delete char.baseAc;
    chars.push(char);
    state.characters = chars;
    if (!state.selectedId) state.selectedId = char.id;
    storage.save(state);
    fire('newChar', displayChar(char));
    return true;
  }

  function deleteChar(name) {
    const key = String(name === undefined || name === null ? '' : name).trim();
    if (!key) {
      fire('deleteResult', 2);
      return false;
    }
    const state = storage.load();
    const chars = Array.isArray(state.characters) ? state.characters : [];
    const idx = chars.findIndex((c) => c && (String(c.id) === key || String(c.name || '').trim() === key));
    if (idx < 0) {
      fire('deleteResult', 2);
      return false;
    }
    const removed = chars[idx];
    chars.splice(idx, 1);
    state.characters = chars;
    if (state.selectedId && String(state.selectedId) === String(removed.id)) {
      state.selectedId = chars.length ? chars[0].id : null;
    }
    storage.save(state);
    fire('deleteResult', 5);
    return true;
  }

  function buildRuntimePlayer(char, charIndex) {
    const inventory = deepClone(Array.isArray(char.inventory) ? char.inventory : []);
    const equipment = deepClone(char.equipment && typeof char.equipment === 'object' ? char.equipment : {});
    return {
      id: 500000 + charIndex,
      charId: String(char.id),
      name: char.name,
      cls: char.cls,
      gender: char.gender,
      type: char.cls,
      sex: char.gender,
      level: toInt(char.level, 1),
      exp: toInt(char.exp, 0),
      hp: toInt(char.hp, 1),
      mp: toInt(char.mp, 0),
      maxHp: Math.max(1, toInt(char.maxHp, 29)),
      maxMp: Math.max(0, toInt(char.maxMp, 12)),
      ac: toInt(char.ac, 10),
      mr: toInt(char.mr, 0),
      str: toInt(char.str, 13),
      dex: toInt(char.dex, 11),
      con: toInt(char.con, 12),
      wis: toInt(char.wis, 11),
      cha: toInt(char.cha, 9),
      int: toInt(char.int, 11),
      align: toInt(char.align, 0),
      lawful: toInt(char.align, 0),
      gold: Math.max(0, toInt(char.gold, 1000)),
      map: Math.max(0, toInt(char.map, 0)),
      x: toInt(char.x, DEFAULT_X),
      y: toInt(char.y, DEFAULT_Y),
      heading: mod8(char.heading || 0),
      inventory,
      equipment,
      skills: Array.isArray(char.skills) ? char.skills.map((v) => toInt(v, 0)).filter((v) => v > 0) : [],
      skillMasks: [],
      bookmarks: deepClone(Array.isArray(char.bookmarks) ? char.bookmarks : []),
      buffs: deepClone(char.buffs && typeof char.buffs === 'object' ? char.buffs : {}),
      auto: deepClone(char.auto && typeof char.auto === 'object' ? char.auto : {}),
      autoState: char.autoState === 'running' ? 'running' : 'stopped',
      dead: false,
      alive: true,
      baseAc: 10,
      weapon: 0,
    };
  }

  function enterWorld(name) {
    const key = String(name === undefined || name === null ? '' : name).trim();
    if (!key) return false;
    const state = storage.load();
    const chars = Array.isArray(state.characters) ? state.characters : [];
    const idx = chars.findIndex((c) => c && (String(c.name || '').trim() === key || String(c.id) === key));
    if (idx < 0) return false;
    const char = chars[idx];
    const wasAuto = engine.auto.enabled;
    engine.auto.enabled = false;
    engine.auto.targetId = 0;
    void wasAuto;
    const player = buildRuntimePlayer(char, idx);
    engine.player = player;
    engine.inWorld = true;
    engine.dead = false;
    engine.objects.clear();
    engine.npcs.clear();
    engine.mobs.clear();
    engine._deadAt = [];
    engine.auto.setSettings(char.auto && typeof char.auto === 'object' ? char.auto : {});
    player.auto = engine.auto.getSettings();
    player.autoState = 'stopped';
    engine.auto.enabled = false;
    engine.auto.targetId = 0;
    recalcActor(engine, player);
    player.skillMasks = skillsMasks(player);
    populateMap(player.map, { x: player.x, y: player.y });

    fire('ownStatus', { id: player.id, name: player.name, level: player.level, type: player.type, sex: player.sex });
    fire('stats', statsPayload(player));
    fire('hp', { hp: player.hp, maxHp: player.maxHp, id: player.id });
    fire('mp', { mp: player.mp, maxMp: player.maxMp, id: player.id });
    fire('invList', deepClone(player.inventory));
    fire('skills', skillsMasks(player));
    fire('mapId', { map: player.map });
    fire('object', selfPayload(player));
    for (const npc of engine.npcs.values()) fire('object', npcObjectPayload(npc));
    for (const mob of engine.mobs.values()) fire('object', mobObjectPayload(mob));
    for (const obj of engine.objects.values()) fire('object', groundObjectPayload(obj));
    emitMapNpcs();
    engine.save();
    return true;
  }

  function leaveWorld(reason) {
    try {
      if (engine.player) engine.save();
    } catch {
      /* ignore */
    }
    if (engine.auto.enabled) engine.auto.stop(reason || '');
    engine.auto.enabled = false;
    engine.auto.targetId = 0;
    engine.inWorld = false;
    engine.player = null;
    engine.dead = false;
    engine.npcs.clear();
    engine.mobs.clear();
    engine.objects.clear();
    engine._deadAt = [];
    return true;
  }

  function changeChar() {
    return leaveWorld('');
  }

  function webLogout() {
    return leaveWorld('');
  }

  function restart() {
    const p = engine.player;
    if (!p || !engine.inWorld) return false;
    if (engine.auto.enabled) engine.auto.stop('');
    engine.auto.enabled = false;
    engine.auto.targetId = 0;
    p.hp = Math.max(1, toInt(p.maxHp, 1));
    p.mp = Math.max(0, toInt(p.maxMp, 0));
    p.dead = false;
    p.alive = true;
    engine.dead = false;
    p.autoState = 'stopped';
    populateMap(p.map, { x: p.x, y: p.y });
    fire('teleport');
    fire('stats', statsPayload(p));
    fire('hp', { hp: p.hp, maxHp: p.maxHp, id: p.id });
    fire('mp', { mp: p.mp, maxMp: p.maxMp, id: p.id });
    fire('mapId', { map: p.map });
    fire('object', selfPayload(p));
    for (const npc of engine.npcs.values()) fire('object', npcObjectPayload(npc));
    for (const mob of engine.mobs.values()) fire('object', mobObjectPayload(mob));
    for (const obj of engine.objects.values()) fire('object', groundObjectPayload(obj));
    emitMapNpcs();
    engine.save();
    return true;
  }

  function hello() {
    return true;
  }

  function keepAlive() {
    return true;
  }

  function mapLoaded(map, x, y) {
    void map;
    void x;
    void y;
    return true;
  }

  /* ---------------- movement ---------------- */

  function move(fromX, fromY, dir) {
    const p = engine.player;
    if (!p || !engine.inWorld) return false;
    const d = mod8(dir);
    let fx = Number(fromX);
    let fy = Number(fromY);
    if (fromX === undefined || fromX === null || !Number.isFinite(fx)) fx = p.x;
    if (fromY === undefined || fromY === null || !Number.isFinite(fy)) fy = p.y;
    p.x = Math.trunc(fx) + DX[d];
    p.y = Math.trunc(fy) + DY[d];
    p.heading = d;
    fire('move', { id: p.id, x: p.x, y: p.y, heading: d });
    return true;
  }

  function stepToward(tx, ty) {
    const p = engine.player;
    if (!p || !engine.inWorld) return false;
    const x = Number(tx);
    const y = Number(ty);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const dx = x - p.x;
    const dy = y - p.y;
    if (dx === 0 && dy === 0) return false;
    const h = dirForDelta(dx, dy);
    p.x += sign(dx);
    p.y += sign(dy);
    if (h >= 0) p.heading = h;
    fire('move', { id: p.id, x: p.x, y: p.y, heading: p.heading });
    return true;
  }

  function changeHeading(dir) {
    const p = engine.player;
    if (!p) return false;
    p.heading = mod8(dir);
    fire('heading', { id: p.id, heading: p.heading });
    return true;
  }

  /* ---------------- world / spawning ---------------- */

  function makeRuntimeMob(pt, mapId) {
    const point = pt && typeof pt === 'object' ? pt : {};
    const def =
      point.def && typeof point.def === 'object'
        ? point.def
        : (indexes.dropMobs && indexes.dropMobs[String(point.defId)]) || {};
    return {
      id: allocId(),
      defId: toInt(point.defId, 0),
      def,
      token: String(point.token || ''),
      gfx: toInt(point.gfx, 0),
      name: String(point.name || def.n || ''),
      x: toInt(point.x, DEFAULT_X),
      y: toInt(point.y, DEFAULT_Y),
      map: toInt(mapId, 0),
      hp: Math.max(1, toInt(point.hp, 1)),
      maxHp: Math.max(1, toInt(point.maxHp ?? point.hp, 1)),
      lv: Math.max(1, toInt(point.lv ?? def.lv, 1)),
      ac: toInt(point.ac ?? def.ac, 0),
      mr: toInt(point.mr ?? def.mr, 0),
      exp: Math.max(0, toInt(point.exp ?? def.exp, 0)),
      speed: toInt(point.speed, 180),
      heading: mod8(point.heading || 0),
      dead: false,
      homeX: toInt(point.x, DEFAULT_X),
      homeY: toInt(point.y, DEFAULT_Y),
      nextAtkAt: 0,
      nextMoveAt: 0,
      spawn: point,
    };
  }

  function populateMap(mapId, center) {
    const m = Math.max(0, toInt(mapId, 0));
    const c = {
      x: toInt(center && center.x, DEFAULT_X),
      y: toInt(center && center.y, DEFAULT_Y),
    };
    engine.npcs.clear();
    engine.mobs.clear();
    engine.objects.clear();
    engine._deadAt = [];
    engine._spawnDefs = [];

    const npcPoints = buildNpcSpawns({
      mapId: m,
      center: c,
      data: engine.tables,
      tables: engine.tables,
      count: 12,
    });
    for (const pt of Array.isArray(npcPoints) ? npcPoints : []) {
      if (!pt) continue;
      const npc = {
        id: toInt(pt.objId, 0),
        key: String(pt.key || ''),
        nameToken: String(pt.nameToken || ''),
        name: String(pt.name || ''),
        title: String(pt.title || ''),
        gfx: toInt(pt.gfx, 0),
        x: toInt(pt.x, DEFAULT_X),
        y: toInt(pt.y, DEFAULT_Y),
        map: m,
        fn: pt.fn && typeof pt.fn === 'object' ? pt.fn : {},
      };
      engine.npcs.set(npc.id, npc);
    }

    const spawnPoints = buildSpawnPoints({
      mapId: m,
      center: c,
      data: engine.tables,
      tables: engine.tables,
      count: 11,
    });
    for (const pt of Array.isArray(spawnPoints) ? spawnPoints : []) {
      if (!pt) continue;
      engine._spawnDefs.push(pt);
      const mob = makeRuntimeMob(pt, m);
      engine.mobs.set(mob.id, mob);
    }
  }

  function mapNpcs() {
    return emitMapNpcs();
  }

  /* ---------------- teleports / portals ---------------- */

  function teleportTo(map, x, y) {
    const p = engine.player;
    if (!p) return false;
    const m = Math.max(0, toInt(map, 0));
    const nx = toInt(x, DEFAULT_X);
    const ny = toInt(y, DEFAULT_Y);
    p.map = m;
    p.x = nx;
    p.y = ny;
    engine.objects.clear();
    engine.npcs.clear();
    engine.mobs.clear();
    engine._deadAt = [];
    engine._spawnDefs = [];
    populateMap(m, { x: nx, y: ny });
    fire('teleport');
    fire('mapId', { map: m });
    fire('object', selfPayload(p));
    for (const npc of engine.npcs.values()) fire('object', npcObjectPayload(npc));
    for (const mob of engine.mobs.values()) fire('object', mobObjectPayload(mob));
    for (const obj of engine.objects.values()) fire('object', groundObjectPayload(obj));
    emitMapNpcs();
    engine.save();
    return true;
  }

  function webTeleport(teleId) {
    const p = engine.player;
    if (!p) return false;
    const list = Array.isArray(data.teleports) ? data.teleports : indexes.teleports || [];
    let entry = null;
    const num = Number(teleId);
    if (Number.isFinite(num) && indexes.teleportsById && typeof indexes.teleportsById.get === 'function') {
      entry = indexes.teleportsById.get(Math.trunc(num)) || null;
    }
    if (!entry && typeof teleId === 'string') {
      const raw = teleId.trim();
      entry =
        list.find((t) => t && (String(t.id) === raw || String(t.name) === raw)) ||
        resolveTeleportEntry(raw, list);
    }
    if (!entry) return false;
    const price = Math.max(0, toInt(entry.price, 0));
    if (price > 0 && toInt(p.gold, 0) < price) {
      fire('chat', { type: 3, text: '金幣不足' });
      return false;
    }
    if (price > 0) {
      p.gold = Math.max(0, toInt(p.gold, 0) - price);
      fire('stats', statsPayload(p));
    }
    return teleportTo(entry.map, entry.x, entry.y);
  }

  function enterPortal(x, y) {
    const p = engine.player;
    if (!p) return false;
    const px = Number(x);
    const py = Number(y);
    if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
    const fromMap = toInt(p.map, 0);
    const portal = portalAt(fromMap, px, py, engine.tables, 2);
    if (!portal) return false;
    if (Math.max(Math.abs(p.x - px), Math.abs(p.y - py)) > 2) return false;
    const toMap = toInt(portal.to, -1);
    if (toMap < 0) return false;

    let ax = null;
    let ay = null;
    const portalTables = (indexes && indexes.portals) || data.portals || {};
    const arrivals = portalTables[String(toMap)];
    if (Array.isArray(arrivals)) {
      const back = arrivals.find((entry) => entry && Number(entry.to) === fromMap);
      if (back) {
        ax = toInt(back.x, DEFAULT_X);
        ay = toInt(back.y, DEFAULT_Y);
      }
    }
    if (ax === null || ay === null) {
      const teleports = Array.isArray(data.teleports) ? data.teleports : [];
      const dest = teleports.find((t) => t && Number(t.map) === toMap);
      if (dest) {
        ax = toInt(dest.x, DEFAULT_X);
        ay = toInt(dest.y, DEFAULT_Y);
      }
    }
    if (ax === null || ay === null) {
      ax = DEFAULT_X;
      ay = DEFAULT_Y;
    }
    return teleportTo(toMap, ax, ay);
  }

  /* ---------------- combat ---------------- */

  function equippedWeapon(p) {
    const wpnId = p && p.equipment && typeof p.equipment === 'object' ? p.equipment.wpn : undefined;
    let item = null;
    if (wpnId !== undefined && wpnId !== null) {
      item = (Array.isArray(p.inventory) ? p.inventory : []).find((it) => it && it.id === wpnId) || null;
    }
    if (!item) return { dmg: 0, hit: 0, en: 0, item: null, tpl: null };
    const tpl = itemTemplateOf(engine, item);
    const dec = decomposeName(item.name);
    return {
      dmg: tpl ? toInt(tpl.dmg, 0) : 0,
      hit: tpl ? toInt(tpl.hit, 0) : 0,
      en: dec.en,
      item,
      tpl,
    };
  }

  function killMob(mob) {
    if (!mob) return;
    const p = engine.player;
    engine.mobs.delete(mob.id);
    mob.dead = true;
    mob.hp = 0;
    fire('remove', mob.id);

    const dropMobs = (indexes && indexes.dropMobs) || {};
    const def =
      (mob.def && typeof mob.def === 'object' && mob.def) ||
      dropMobs[String(mob.defId)] ||
      {};
    const drops = rollMobDrops(def, engine.rng);
    const goldGain = Math.max(0, toInt(rollMobGold(def, engine.rng), 0));

    // Remember the spawn point for respawn after RESPAWN_MS.
    const homePoint =
      mob.spawn && typeof mob.spawn === 'object'
        ? mob.spawn
        : {
            defId: mob.defId,
            def,
            token: mob.token,
            gfx: mob.gfx,
            name: mob.name,
            x: mob.homeX ?? mob.x,
            y: mob.homeY ?? mob.y,
            hp: mob.maxHp,
            maxHp: mob.maxHp,
            lv: mob.lv,
            ac: mob.ac,
            mr: mob.mr,
            exp: mob.exp,
            speed: mob.speed,
            heading: mob.heading,
          };
    if (!Array.isArray(engine._deadAt)) engine._deadAt = [];
    engine._deadAt.push({
      map: toInt(mob.map, 0),
      point: homePoint,
      deadAt: toFinite(Number(engine.now()), Date.now()),
    });

    if (!p) {
      engine.save();
      return;
    }

    if (goldGain > 0) p.gold = Math.max(0, toInt(p.gold, 0)) + goldGain;

    for (const d of drops) {
      if (!d) continue;
      const found = resolveItemTemplate(engine, d.name);
      const tpl = found ? found.tpl : null;
      const obj = {
        id: allocId(),
        isItem: true,
        x: toInt(mob.x, p.x),
        y: toInt(mob.y, p.y),
        map: toInt(mob.map, p.map),
        count: Math.max(1, toInt(d.count, 1)),
        name: String(d.name),
        gfx: tpl ? toInt(tpl.ig, 0) : toInt(d.gfx, 0),
        bless: toInt(d.bless, 0) || 0,
        attrKey: d.attrKey ? String(d.attrKey) : '',
        heading: 0,
      };
      engine.objects.set(obj.id, obj);
      fire('object', groundObjectPayload(obj));
    }

    const expGain = Math.max(0, toInt(mob.exp ?? (def && def.exp), 0));
    const levelRes = applyLevelUps(p, expGain);
    fire('stats', statsPayload(p));
    fire('hp', { hp: p.hp, maxHp: p.maxHp, id: p.id });
    fire('mp', { mp: p.mp, maxMp: p.maxMp, id: p.id });
    if (levelRes.levels > 0) {
      fire('hpMeter', { id: p.id, ratio: hpMeterRatio(p) });
    }
    if (engine.auto && typeof engine.auto.onKill === 'function') {
      engine.auto.onKill({ mob, exp: expGain, gold: goldGain, items: drops });
      if (levelRes.levels > 0 && typeof engine.auto.onLevelUp === 'function') {
        engine.auto.onLevelUp(levelRes.levels);
      }
    }
    engine.save();
  }

  function attack(targetId, x, y) {
    const p = engine.player;
    if (!p || !engine.inWorld || engine.dead || p.dead) return false;

    let mob = null;
    const targetNum = Number(targetId);
    if (Number.isFinite(targetNum) && targetNum > 0) mob = engine.mobs.get(targetNum) || null;

    // Allow position-targeted swings at a living mob within 1 tile of (x, y).
    if ((!mob || mob.dead || toInt(mob.hp, 0) <= 0) && x !== undefined && y !== undefined) {
      const px = Number(x);
      const py = Number(y);
      if (Number.isFinite(px) && Number.isFinite(py)) {
        let best = null;
        let bestDist = Infinity;
        for (const m of engine.mobs.values()) {
          if (!m || m.dead || toInt(m.hp, 0) <= 0) continue;
          if (Number(m.map) !== Number(p.map)) continue;
          const dist = Math.max(Math.abs(toFinite(m.x, 0) - px), Math.abs(toFinite(m.y, 0) - py));
          if (dist <= 1 && dist < bestDist) {
            best = m;
            bestDist = dist;
          }
        }
        if (best) mob = best;
      }
    }

    if (!mob || mob.dead || toInt(mob.hp, 0) <= 0) return false;
    if (Number(mob.map) !== Number(p.map)) return false;
    if (chebyshev(p, mob) > 1) return false;

    const tRaw = Number(engine.now());
    const t = Number.isFinite(tRaw) ? tRaw : Date.now();
    if (t < toFinite(engine._nextAttackAt, 0)) return false;
    engine._nextAttackAt = t + ATTACK_COOLDOWN_MS;

    const heading = dirForDelta(toFinite(mob.x, 0) - p.x, toFinite(mob.y, 0) - p.y);
    if (heading >= 0) p.heading = heading;

    const weapon = equippedWeapon(p);
    const hit = computeHit({ attacker: p, defender: mob, weapon, skill: null, rng: engine.rng });
    const dmg = hit.hit ? Math.max(1, toInt(hit.dmg, 0)) : 0;
    fire('attack', {
      act: 0,
      atk: p.id,
      tgt: mob.id,
      dmg,
      crit: !!hit.crit,
      hit: !!hit.hit,
      miss: !hit.hit,
      heading: p.heading,
      gfx: 0,
      x: p.x,
      y: p.y,
      tx: mob.x,
      ty: mob.y,
    });

    if (hit.hit) {
      mob.hp = Math.max(0, toInt(mob.hp, 0) - dmg);
      fire('aoeDmg', { atk: p.id, list: [{ id: mob.id, dmg }] });
      fire('hpMeter', { id: mob.id, ratio: hpMeterRatio(mob) });
      if (mob.hp <= 0) killMob(mob);
    }
    return true;
  }

  function useSkill(sid, opts = {}) {
    const p = engine.player;
    if (!p || !engine.inWorld || engine.dead || p.dead) return false;
    const o = opts && typeof opts === 'object' ? opts : {};
    let skill = null;
    if (sid && typeof sid === 'object') {
      skill = sid;
    } else {
      const num = Number(sid);
      if (Number.isFinite(num) && indexes.skillsBySid && typeof indexes.skillsBySid.get === 'function') {
        skill = indexes.skillsBySid.get(Math.trunc(num)) || null;
      }
      if (!skill) {
        const list = Array.isArray(data.skills) ? data.skills : [];
        skill =
          list.find(
            (s) =>
              s &&
              (String(s.sid) === String(sid) || (o.name !== undefined && s.name === o.name))
          ) || null;
      }
    }
    if (!skill) return false;

    const sidNum = toInt(skill.sid, -1);
    const learned = Array.isArray(p.skills) && p.skills.some((v) => Number(v) === sidNum);
    if (!learned) return false;

    const mpCost = Math.max(0, toInt(skill.mp, 0));
    if (toInt(p.mp, 0) < mpCost) return false;

    const tRaw = Number(engine.now());
    const t = Number.isFinite(tRaw) ? tRaw : Date.now();
    if (t < toFinite(engine._nextSkillAt, 0)) return false;

    const isAttack = skill.target === 'attack' || toInt(skill.type, 0) === 64;
    let mob = null;
    if (isAttack) {
      const targetId = o.id !== undefined && o.id !== null ? Number(o.id) : NaN;
      if (!Number.isFinite(targetId)) return false;
      mob = engine.mobs.get(Math.trunc(targetId)) || null;
      if (!mob || mob.dead || toInt(mob.hp, 0) <= 0) return false;
      if (Number(mob.map) !== Number(p.map)) return false;
      const range = Math.max(1, toInt(skill.range, 1) || 1);
      if (chebyshev(p, mob) > range) return false;
    }

    // Validation passed: consume MP and start the cooldown.
    p.mp = Math.max(0, toInt(p.mp, 0) - mpCost);
    fire('mp', { mp: p.mp, maxMp: p.maxMp, id: p.id });
    engine._nextSkillAt = t + SKILL_COOLDOWN_MS;

    const gfx = toInt(skill.gfx, 0);
    const isHeal = sidNum === 1 || String(skill.name || '').includes('治癒');
    if (isHeal) {
      const amount = 10 + toInt(p.wis, 0);
      const maxHp = Math.max(1, toInt(p.maxHp, 1));
      const before = Math.max(0, toInt(p.hp, 0));
      p.hp = Math.min(maxHp, before + Math.max(1, amount));
      fire('hp', { hp: p.hp, maxHp, id: p.id });
      fire('hpMeter', { id: p.id, ratio: hpMeterRatio(p) });
      fire('effect', { id: p.id, x: p.x, y: p.y, gfx });
      fire('attack', {
        act: toInt(skill.act, 19) || 19,
        atk: p.id,
        tgt: p.id,
        dmg: Math.max(1, p.hp - before),
        heading: p.heading,
        gfx,
        x: p.x,
        y: p.y,
        tx: p.x,
        ty: p.y,
      });
      engine.save();
      return true;
    }

    if (!isAttack || !mob) {
      engine.save();
      return true;
    }

    const heading = dirForDelta(toFinite(mob.x, 0) - p.x, toFinite(mob.y, 0) - p.y);
    if (heading >= 0) p.heading = heading;
    const weapon = equippedWeapon(p);
    const hit = computeHit({ attacker: p, defender: mob, weapon, skill, rng: engine.rng });
    const dmg = hit.hit ? Math.max(1, toInt(hit.dmg, 0)) : 0;
    fire('attack', {
      act: toInt(skill.act, 18) || 18,
      atk: p.id,
      tgt: mob.id,
      dmg,
      crit: !!hit.crit,
      hit: !!hit.hit,
      miss: !hit.hit,
      heading: p.heading,
      gfx,
      x: p.x,
      y: p.y,
      tx: mob.x,
      ty: mob.y,
    });
    if (hit.hit) {
      mob.hp = Math.max(0, toInt(mob.hp, 0) - dmg);
      fire('aoeDmg', { atk: p.id, list: [{ id: mob.id, dmg }] });
      fire('hpMeter', { id: mob.id, ratio: hpMeterRatio(mob) });
      fire('effect', { id: mob.id, x: mob.x, y: mob.y, gfx });
      if (mob.hp <= 0) killMob(mob);
    }
    engine.save();
    return true;
  }

  /* ---------------- ground items / inventory ---------------- */

  function pickUp(x, y, objId, count) {
    const p = engine.player;
    if (!p || !engine.inWorld) return false;
    let obj = null;
    const idNum = Number(objId);
    if (objId !== undefined && objId !== null && objId !== '' && Number.isFinite(idNum)) {
      obj = engine.objects.get(Math.trunc(idNum)) || null;
    }
    if (!obj && x !== undefined && y !== undefined) {
      const px = Number(x);
      const py = Number(y);
      if (Number.isFinite(px) && Number.isFinite(py)) {
        let best = null;
        let bestDist = Infinity;
        for (const o of engine.objects.values()) {
          if (!o || Number(o.map) !== Number(p.map)) continue;
          const dist = Math.max(Math.abs(toFinite(o.x, 0) - px), Math.abs(toFinite(o.y, 0) - py));
          if (dist <= 1 && dist < bestDist) {
            best = o;
            bestDist = dist;
          }
        }
        obj = best;
      }
    }
    if (!obj) return false;
    if (Number(obj.map) !== Number(p.map)) return false;
    if (chebyshev(p, obj) > 2) return false;

    const have = Math.max(1, toInt(obj.count, 1));
    const want = count === undefined || count === null || !Number.isFinite(Number(count)) ? have : toInt(count, have);
    const qty = Math.min(have, Math.max(1, want));
    const added = addItem(engine, p, {
      key: obj.name,
      count: qty,
      bless: toInt(obj.bless, 0),
      attrKey: obj.attrKey || '',
    });
    if (!added) return false;

    if (qty >= have) {
      // Fully collected: drop the ground entry without zeroing the original
      // object, so callers holding the reference still see the collected count.
      engine.objects.delete(obj.id);
      fire('remove', obj.id);
    } else {
      obj.count = have - qty;
    }
    if (engine.auto && typeof engine.auto.onPickup === 'function') {
      engine.auto.onPickup({
        name: obj.name,
        bless: toInt(obj.bless, 0),
        attrKey: obj.attrKey || '',
        count: qty,
        gfx: toInt(obj.gfx, 0),
      });
    }
    engine.save();
    return true;
  }

  function pickUpObject(objId) {
    const idNum = Number(objId);
    if (!Number.isFinite(idNum)) return false;
    const obj = engine.objects.get(Math.trunc(idNum));
    if (!obj) return false;
    return pickUp(obj.x, obj.y, obj.id, obj.count);
  }

  function dropItem(x, y, objId, count) {
    const p = engine.player;
    if (!p || !engine.inWorld) return false;
    const res = dropInventoryItem(engine, p, toInt(objId, -1), count, x, y);
    if (!res) return false;
    const obj = {
      id: allocId(),
      isItem: true,
      x: p.x,
      y: p.y,
      map: p.map,
      count: Math.max(1, toInt(res.count, 1)),
      name: String(res.name),
      gfx: toInt(res.gfx, 0),
      bless: toInt(res.bless, 0),
      attrKey: res.attrKey ? String(res.attrKey) : '',
      heading: 0,
    };
    engine.objects.set(obj.id, obj);
    fire('object', groundObjectPayload(obj));
    engine.save();
    return true;
  }

  function deleteItem(objId) {
    const p = engine.player;
    if (!p) return false;
    const idNum = toInt(objId, -1);
    if (idNum < 0) return false;
    const removed = removeItemCount(engine, p, idNum, 1_000_000_000, { allowEquipped: false });
    return removed > 0;
  }

  function useItem(objId, cb) {
    const p = engine.player;
    if (!p) return { used: false, kind: 'no-player' };
    const res = useInventoryItem(engine, p, toInt(objId, -1));
    if (typeof cb === 'function') {
      try {
        const chain = {
          done() {
            return chain;
          },
          then(fn) {
            if (typeof fn === 'function') fn();
            return chain;
          },
          callback(fn) {
            if (typeof fn === 'function') fn();
            return chain;
          },
          end() {
            return chain;
          },
          error() {
            return chain;
          },
        };
        cb(chain);
      } catch {
        /* callback errors must not break item use */
      }
    }
    return res;
  }

  function useItemById(objId) {
    const p = engine.player;
    if (!p) return { used: false, kind: 'no-player' };
    return useInventoryItem(engine, p, toInt(objId, -1));
  }

  function invIds() {
    const p = engine.player;
    if (!p) return new Map();
    const ids = invIdsPayload(p, engine);
    fire('invIds', ids);
    return ids;
  }

  function enhanceBatch(kind, targetObjId, scrollIds) {
    const p = engine.player;
    if (!p) return { ok: false, fail: false, en0: 0, en1: 0 };
    const targetId = toInt(targetObjId, -1);
    const list = Array.isArray(scrollIds) ? scrollIds.map((v) => toInt(v, -1)) : [toInt(scrollIds, -1)];
    const res = enhanceBatchItems(engine, p, kind, targetId, list);
    engine.save();
    return res;
  }

  function gmItem(itemId, count, ench) {
    const p = engine.player;
    if (!p) return null;
    const raw = itemId === undefined || itemId === null ? '' : String(itemId).trim();
    if (!raw) return null;
    const qty = Math.max(1, toInt(count, 1));
    const en = Math.max(0, toInt(ench, 0));
    let spec;
    if (raw.startsWith('$')) {
      spec = { key: raw, count: qty, en };
    } else if (/^\d+$/.test(raw)) {
      spec = { itemId: Math.trunc(Number(raw)), count: qty, en };
    } else {
      const found = resolveItemTemplate(engine, raw);
      spec = found ? { key: found.key, count: qty, en } : { name: raw, count: qty, en };
    }
    return addItem(engine, p, spec);
  }

  /* ---------------- AUTO ---------------- */

  function syncPlayerAuto() {
    const p = engine.player;
    if (!p) return;
    const s = engine.auto.getSettings();
    p.auto = {
      ...(p.auto && typeof p.auto === 'object' ? p.auto : {}),
      ...(s && typeof s === 'object' ? s : {}),
    };
    p.autoState = engine.auto.enabled ? 'running' : 'stopped';
  }

  function autoToggle(on, targetId) {
    if (on && !engine.player) return false;
    const res = engine.auto.toggle(!!on, targetId);
    syncPlayerAuto();
    engine.save();
    return res;
  }

  function autoSettings(settings) {
    const res = engine.auto.setSettings(settings);
    syncPlayerAuto();
    return res;
  }

  function autoState() {
    const on = !!engine.auto.enabled;
    fire('autoState', { on });
    fire('autoLog', engine.auto.snapshot());
    return { on };
  }

  function autoFocus(targetId) {
    const id = toInt(targetId, 0);
    engine.auto.targetId = id;
    fire('autoTarget', id);
    return true;
  }

  function autoPing(x, y, heading) {
    void x;
    void y;
    void heading;
    return true;
  }

  function autoLogReset() {
    engine.auto._resetLog(Date.now());
    fire('autoLog', engine.auto.snapshot());
    return true;
  }

  function autoLog() {
    const snap = engine.auto.snapshot();
    fire('autoLog', snap);
    return snap;
  }

  /* ---------------- NPC ---------------- */

  function mappedShopBuy(npc) {
    const names = (indexes && indexes.names) || {};
    const rows = shopBuyList(engine, npc.key, engine.player);
    return (Array.isArray(rows) ? rows : []).map((r) => ({
      order: r.order,
      gfx: toInt(r.gfx, 0),
      price: toInt(r.price, 0),
      name: (names && names[r.name]) || r.name,
    }));
  }

  function npcTalk(id) {
    const npc = engine.npcs.get(toInt(id, -1));
    if (!npc) return false;
    const who = npc.name + (npc.title ? `（${npc.title}）` : '');
    const html = `<div class="npw-empty">${escapeHtml(`${who}：您好，冒險者。`)}</div>`;
    fire('npcHtml', { id: npc.id, html, data: [] });
    return true;
  }

  function npcAction(id, action) {
    const npc = engine.npcs.get(toInt(id, -1));
    const p = engine.player;
    if (!npc || !p) return false;
    const act = String(action === undefined || action === null ? '' : action).trim();
    if (act === 'buy') {
      const items = mappedShopBuy(npc);
      fire('shopBuy', { npc: npc.id, items });
      return items;
    }
    if (act === 'sell') {
      const items = shopSellList(engine, npc.key, p);
      fire('shopSell', { npc: npc.id, items });
      return items;
    }
    if (act.toLowerCase().startsWith('teleport')) {
      const rows = npc.fn && Array.isArray(npc.fn.tele) ? npc.fn.tele : [];
      if (!rows.length) {
        fire('npcHtml', {
          id: npc.id,
          html: `<div class="npw-empty">${escapeHtml('尚未開放')}</div>`,
          data: [],
        });
        return false;
      }
      const row = rows.find((r) => Array.isArray(r) && String(r[0]) === act) || rows[0];
      if (!Array.isArray(row)) return false;
      const teleports = Array.isArray(data.teleports) ? data.teleports : [];
      const dest = resolveTeleportEntry(row[1], teleports);
      if (!dest) {
        fire('chat', { type: 3, text: '無法前往該地點' });
        return false;
      }
      const cost = Math.max(0, toInt(row[2], 0) || toInt(dest.price, 0));
      if (cost > 0 && toInt(p.gold, 0) < cost) {
        fire('chat', { type: 3, text: '金幣不足' });
        return false;
      }
      if (cost > 0) p.gold = Math.max(0, toInt(p.gold, 0) - cost);
      fire('stats', statsPayload(p));
      return teleportTo(dest.map, dest.x, dest.y);
    }
    fire('npcHtml', {
      id: npc.id,
      html: `<div class="npw-empty">${escapeHtml('尚未開放')}</div>`,
      data: [],
    });
    return false;
  }

  function npcAmount(id, count, action) {
    void id;
    void count;
    void action;
    return false;
  }

  function npcResult(id, code, pairs) {
    const npc = engine.npcs.get(toInt(id, -1));
    const p = engine.player;
    if (!npc || !p) return false;
    const c = toInt(code, -1);
    if (c === 0) {
      const res = buyItems(engine, p, npc.key, pairs);
      if (res && res.ok) {
        fire('shopBuy', { npc: npc.id, items: mappedShopBuy(npc) });
        engine.save();
      }
      return res;
    }
    if (c === 1) {
      const res = sellItems(engine, p, pairs);
      if (res && res.ok) {
        fire('shopSell', { npc: npc.id, items: shopSellList(engine, npc.key, p) });
        engine.save();
      }
      return res;
    }
    return false;
  }

  /* ---------------- bookmarks ---------------- */

  function addBookmark(name, color) {
    const p = engine.player;
    if (!p) return false;
    let nm = String(name === undefined || name === null ? '' : name).trim();
    if (!nm) {
      const mapNames = (indexes && indexes.mapNames) || data.mapnames || {};
      const raw = mapNames && (mapNames[p.map] ?? mapNames[String(p.map)]);
      nm = raw ? String(raw) : 'Bookmark';
    }
    if (!Array.isArray(p.bookmarks)) p.bookmarks = [];
    const entry = {
      id: allocId(),
      name: nm,
      color: String(color || 'white'),
      x: p.x,
      y: p.y,
      map: p.map,
    };
    p.bookmarks.push(entry);
    fire('bookmark', entry);
    engine.save();
    return entry;
  }

  function bookmarkColor(name, color) {
    const p = engine.player;
    if (!p || !Array.isArray(p.bookmarks)) return false;
    const key = String(name === undefined || name === null ? '' : name).trim();
    if (!key) return false;
    const entry = p.bookmarks.find((b) => b && (String(b.id) === key || String(b.name || '').trim() === key));
    if (!entry) return false;
    entry.color = color === undefined || color === null ? 'white' : String(color);
    fire('bookmark', entry);
    engine.save();
    return entry;
  }

  function deleteBookmark(name) {
    const p = engine.player;
    if (!p || !Array.isArray(p.bookmarks)) return false;
    const key = String(name === undefined || name === null ? '' : name).trim();
    if (!key) return false;
    const idx = p.bookmarks.findIndex(
      (b) => b && (String(b.id) === key || String(b.name || '').trim() === key)
    );
    if (idx < 0) return false;
    p.bookmarks.splice(idx, 1);
    engine.save();
    return true;
  }

  /* ---------------- chat / GM commands ---------------- */

  function handleGmCommand(trimmed) {
    const p = engine.player;
    const parts = trimmed.slice(1).split(/\s+/).filter(Boolean);
    const cmd = (parts[0] || '').toLowerCase();
    const args = parts.slice(1);

    if (cmd === 'level') {
      const lv = clamp(toInt(args[0], p.level ?? 1), 1, MAX_LEVEL);
      p.level = lv;
      p.maxHp = Math.max(1, 25 + lv * 4);
      p.maxMp = Math.max(0, 10 + lv * 2);
      p.hp = clamp(toInt(p.hp, 1), 1, p.maxHp);
      p.mp = clamp(toInt(p.mp, 0), 0, p.maxMp);
      fire('stats', statsPayload(p));
      fire('hp', { hp: p.hp, maxHp: p.maxHp, id: p.id });
      fire('mp', { mp: p.mp, maxMp: p.maxMp, id: p.id });
      fire('hpMeter', { id: p.id, ratio: hpMeterRatio(p) });
      engine.save();
      return true;
    }
    if (cmd === 'gold') {
      p.gold = Math.max(0, toInt(args[0], 0));
      fire('stats', statsPayload(p));
      engine.save();
      return true;
    }
    if (cmd === 'item') {
      if (!args[0]) return false;
      const qty = Math.max(1, toInt(args[1], 1));
      const item = gmItem(args[0], qty);
      return !!item;
    }
    if (cmd === 'tp') {
      const first = args[0];
      if (!first) {
        fire('chat', { type: 3, text: '未知指令' });
        return false;
      }
      const teleports = Array.isArray(data.teleports) ? data.teleports : [];
      if (/^-?\d+$/.test(first)) {
        const mapId = toInt(first, 0);
        let tx = null;
        let ty = null;
        if (args.length >= 3 && Number.isFinite(Number(args[1])) && Number.isFinite(Number(args[2]))) {
          tx = toInt(args[1], DEFAULT_X);
          ty = toInt(args[2], DEFAULT_Y);
        }
        if (tx === null) {
          const hit = teleports.find((t) => t && Number(t.map) === mapId);
          if (hit) {
            tx = toInt(hit.x, DEFAULT_X);
            ty = toInt(hit.y, DEFAULT_Y);
          }
        }
        if (tx === null) {
          if (mapId === toInt(p.map, 0)) {
            tx = p.x;
            ty = p.y;
          } else {
            tx = DEFAULT_X;
            ty = DEFAULT_Y;
          }
        }
        return teleportTo(mapId, tx, ty);
      }
      const label = args.join(' ');
      const dest =
        teleports.find((t) => t && normalizeLabel(t.name) === normalizeLabel(label)) ||
        resolveTeleportEntry(label, teleports);
      if (!dest) {
        fire('chat', { type: 3, text: '找不到傳送地點' });
        return false;
      }
      return teleportTo(dest.map, dest.x, dest.y);
    }
    fire('chat', { type: 3, text: '未知指令' });
    return false;
  }

  function chat(text, mode = 0) {
    const p = engine.player;
    if (!p || !engine.inWorld) return false;
    const raw = text === undefined || text === null ? '' : String(text);
    const trimmed = raw.trim();
    if (trimmed.startsWith('.')) return handleGmCommand(trimmed);
    const type = Number.isFinite(Number(mode)) ? toInt(mode, 0) : 0;
    fire('chat', { type, text: `[${p.name}] ${raw}`, id: p.id });
    return true;
  }

  /* ---------------- tick / world simulation ---------------- */

  function revivePlayer() {
    const p = engine.player;
    if (!p) return;
    engine.dead = false;
    p.dead = false;
    p.alive = true;
    p.hp = Math.max(1, toInt(p.maxHp, 1));
    p.mp = Math.max(0, toInt(p.maxMp, 0));
    fire('hp', { hp: p.hp, maxHp: p.maxHp, id: p.id });
    fire('mp', { mp: p.mp, maxMp: p.maxMp, id: p.id });
    fire('stats', statsPayload(p));
    teleportTo(0, DEFAULT_X, DEFAULT_Y);
  }

  function handlePlayerDeath(t) {
    const p = engine.player;
    if (!p) return;
    engine.dead = true;
    p.dead = true;
    p.alive = false;
    p.hp = 0;
    engine._reviveAt = t + REVIVE_MS;
    if (engine.auto.enabled) engine.auto.stop('死亡');
    fire('hp', { hp: 0, maxHp: p.maxHp, id: p.id });
    fire('hpMeter', { id: p.id, ratio: 0 });
    engine.save();
  }

  function tick(nowMs) {
    const p = engine.player;
    if (!engine.inWorld || !p) return;
    const n = Number(nowMs);
    const t =
      nowMs !== undefined && nowMs !== null && Number.isFinite(n)
        ? n
        : toFinite(Number(engine.now()), Date.now());

    if (engine.dead || p.dead) {
      if (engine.dead && t >= toFinite(engine._reviveAt, 0)) revivePlayer();
      return;
    }

    engine._tickCount = toInt(engine._tickCount, 0) + 1;
    const count = engine._tickCount;

    // Regeneration every 20 / 30 ticks.
    if (count % 20 === 0) {
      const hp = toInt(p.hp, 0);
      const maxHp = toInt(p.maxHp, 0);
      if (hp < maxHp) {
        p.hp = Math.min(Math.max(1, maxHp), hp + 1);
        fire('hp', { hp: p.hp, maxHp: p.maxHp, id: p.id });
        fire('hpMeter', { id: p.id, ratio: hpMeterRatio(p) });
      }
    }
    if (count % 30 === 0) {
      const mp = toInt(p.mp, 0);
      const maxMp = toInt(p.maxMp, 0);
      if (mp < maxMp) {
        p.mp = Math.min(Math.max(0, maxMp), mp + 1);
        fire('mp', { mp: p.mp, maxMp: p.maxMp, id: p.id });
      }
    }

    // Buff expiry (inventory.useItem stores absolute Date.now() timestamps).
    if (p.buffs && typeof p.buffs === 'object') {
      const wall = Date.now();
      if (p.buffs.haste !== undefined && p.buffs.haste !== null && wall >= Number(p.buffs.haste)) {
        delete p.buffs.haste;
        fire('haste', { id: p.id, type: 0 });
      }
      if (p.buffs.brave !== undefined && p.buffs.brave !== null && wall >= Number(p.buffs.brave)) {
        delete p.buffs.brave;
        fire('brave', { id: p.id, type: 0 });
      }
    }

    // Respawn dead mobs after RESPAWN_MS.
    if (Array.isArray(engine._deadAt) && engine._deadAt.length) {
      const remain = [];
      for (const rec of engine._deadAt) {
        if (!rec) continue;
        if (t >= toFinite(rec.deadAt, 0) + RESPAWN_MS) {
          const mob = makeRuntimeMob(rec.point, toInt(rec.map, 0));
          engine.mobs.set(mob.id, mob);
          fire('object', mobObjectPayload(mob));
        } else {
          remain.push(rec);
        }
      }
      engine._deadAt = remain;
    }

    // Mob AI: walk toward and attack the player.
    const mobIds = [...engine.mobs.keys()];
    for (const mobId of mobIds) {
      if (engine.dead || p.dead) break;
      const mob = engine.mobs.get(mobId);
      if (!mob || mob.dead || toInt(mob.hp, 0) <= 0) continue;
      if (Number(mob.map) !== Number(p.map)) continue;
      const dist = chebyshev(mob, p);
      if (dist > MOB_AGGRO_RANGE) continue;
      if (dist <= 1 && t >= toFinite(mob.nextAtkAt, 0)) {
        mob.nextAtkAt = t + MOB_ATTACK_MS;
        const res = computeMobHit({ mob, player: p, rng: engine.rng });
        const heading = dirForDelta(toFinite(p.x, 0) - toFinite(mob.x, 0), toFinite(p.y, 0) - toFinite(mob.y, 0));
        mob.heading = heading >= 0 ? heading : mod8(mob.heading || 0);
        const dmg = res.hit ? Math.max(1, toInt(res.dmg, 0)) : 0;
        fire('attack', {
          act: 0,
          atk: mob.id,
          tgt: p.id,
          dmg,
          crit: false,
          hit: !!res.hit,
          miss: !res.hit,
          heading: mob.heading,
          gfx: 0,
          x: mob.x,
          y: mob.y,
          tx: p.x,
          ty: p.y,
        });
        if (res.hit) {
          p.hp = Math.max(0, toInt(p.hp, 0) - dmg);
          fire('hp', { hp: p.hp, maxHp: p.maxHp, id: p.id });
          fire('hpMeter', { id: p.id, ratio: hpMeterRatio(p) });
          if (p.hp <= 0) {
            handlePlayerDeath(t);
            break;
          }
        }
      } else if (dist > 1 && t >= toFinite(mob.nextMoveAt, 0)) {
        const dx = sign(toFinite(p.x, 0) - toFinite(mob.x, 0));
        const dy = sign(toFinite(p.y, 0) - toFinite(mob.y, 0));
        if (dx !== 0 || dy !== 0) {
          mob.x += dx;
          mob.y += dy;
          const h = dirForDelta(dx, dy);
          if (h >= 0) mob.heading = h;
          mob.nextMoveAt = t + MOB_MOVE_MS;
          fire('move', { id: mob.id, x: mob.x, y: mob.y, heading: mob.heading });
        }
      }
    }
    if (engine.dead || p.dead) return;

    if (engine.auto && engine.auto.enabled) {
      try {
        engine.auto.tick(t);
      } catch {
        /* never let AUTO break the engine loop */
      }
      if (count % 50 === 0) fire('autoLog', engine.auto.snapshot());
    }
    if (count % 20 === 0) engine.save();
  }

  /* ---------------- wiring ---------------- */

  function stop() {
    if (timer !== null && timer !== undefined) {
      try {
        clearInterval(timer);
      } catch {
        /* ignore */
      }
      timer = null;
    }
    return true;
  }

  Object.assign(engine, {
    save,
    clientVersion,
    login,
    commonClick,
    createChar,
    deleteChar,
    enterWorld,
    changeChar,
    webLogout,
    restart,
    hello,
    keepAlive,
    mapLoaded,
    move,
    stepToward,
    changeHeading,
    teleportTo,
    populateMap,
    webTeleport,
    enterPortal,
    mapNpcs,
    attack,
    useSkill,
    pickUp,
    pickUpObject,
    dropItem,
    deleteItem,
    useItem,
    useItemById,
    invIds,
    enhanceBatch,
    gmItem,
    autoToggle,
    autoSettings,
    autoState,
    autoFocus,
    autoPing,
    autoLogReset,
    autoLog,
    npcTalk,
    npcAction,
    npcAmount,
    npcResult,
    addBookmark,
    bookmarkColor,
    deleteBookmark,
    chat,
    tick,
    stop,
  });

  engine.auto = new AutoHunt(engine);

  if (opts.autoTick !== false) {
    timer = setInterval(() => {
      try {
        engine.tick();
      } catch {
        /* keep the timer loop alive */
      }
    }, 100);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  return engine;
}

export default createEngine;
