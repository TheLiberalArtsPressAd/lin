// Auto-hunt (AUTO) controller for the local single-player server.
//
// Engine-neutral ES module: no DOM, no imports, no timers. The engine owns the
// clock and calls `tick(now)` every 100ms; `now` is milliseconds since epoch
// (any monotonic millisecond timestamp works in tests).
//
// Responsibilities:
//   - keep the AUTO settings object (defaults + merged partials, unknown keys kept)
//   - drink HP / MP potions from the player inventory at configured thresholds
//   - pick a target (nearest living mob on the current map, or keep current)
//   - fight in melee range (configured attack skill or basic attack) or step closer
//   - pick up nearby ground items (with anti-stuck / failure back-off)
//   - accumulate the auto-hunt log (kills, exp, gold, levels, loot, used pots)
//   - emit protocol events: autoState, autoTarget, autoSettings, autoLog

const POTION_COOLDOWN_MS = 500;
const TARGET_SCAN_RANGE = 28;
const TARGET_KEEP_RANGE = 15;
const ATTACK_RANGE = 1;
const ITEM_SCAN_RANGE = 5;
const ITEM_PICKUP_RANGE = 2;
const PICKUP_FAIL_LIMIT = 3;
const PICKUP_IGNORE_MS = 4000;
const ITEM_STUCK_IGNORE_MS = 5000;
const MOVE_STUCK_MS = 2500;
const MOB_SKIP_MS = 3000;

const DEATH_REASON = '死亡';

// Template ids (items.json `id`) of the potions inventory.useItem understands.
const HP_POTION_IDS = new Set([40010, 40011, 40012]);
const MP_POTION_IDS = new Set([40015, 40017]);

// Wire-name tokens used when the item tables are unavailable.
const HP_POTION_TOKENS = new Set(['$26', '$255', '$328']);
const MP_POTION_TOKENS = new Set(['$507', '$316']);

// Last-resort token -> template id map (mirrors the 奇岩版 items.json entries).
const TOKEN_TEMPLATE_FALLBACK = Object.freeze({
  $26: 40010, // 治癒藥水
  $255: 40011, // 強力治癒藥水
  $328: 40012, // 終極治癒藥水
  $264: 40013, // 自我加速藥水 (haste, not auto-drunk)
  $943: 40014, // 勇敢藥水
  $507: 40015, // 藍色藥水 (MP)
  $944: 40016, // 慎重藥水
  $316: 40017, // 翡翠藥水 (MP)
});

// CJK fallback when neither a template id nor a `$token` can be resolved.
const HP_NAME_RE = /治癒藥水|體力恢復劑/;
const MP_NAME_RE = /藍色藥水|翡翠藥水|魔力藥水/;

const HAS_OWN = Object.prototype.hasOwnProperty;

/* ------------------------------------------------------------------ */
/* small utilities                                                     */
/* ------------------------------------------------------------------ */

function own(obj, key) {
  return obj !== null && obj !== undefined && typeof obj === 'object' && HAS_OWN.call(obj, key);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toFiniteOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function nonNegInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : fallback;
}

// JSON-safe deep clone (drops functions/symbols/undefined, normalises NaN to 0).
function cloneValue(value, seen) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value === 'bigint') return Number(value);
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'undefined') {
      return undefined;
    }
    return value;
  }
  if (value instanceof Date) return value.toISOString();
  const memo = seen || new Map();
  if (memo.has(value)) return memo.get(value);
  if (Array.isArray(value)) {
    const out = [];
    memo.set(value, out);
    for (const entry of value) {
      const c = cloneValue(entry, memo);
      out.push(c === undefined ? null : c);
    }
    return out;
  }
  const out = {};
  memo.set(value, out);
  for (const key of Object.keys(value)) {
    const c = cloneValue(value[key], memo);
    if (c !== undefined) out[key] = c;
  }
  return out;
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function compareIds(a, b) {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function sameMap(a, b) {
  if (a === undefined || a === null || b === undefined || b === null) return true;
  return String(a) === String(b);
}

function chebyshev(a, b) {
  const ax = toFiniteOrNull(a && a.x);
  const ay = toFiniteOrNull(a && a.y);
  const bx = toFiniteOrNull(b && b.x);
  const by = toFiniteOrNull(b && b.y);
  if (ax === null || ay === null || bx === null || by === null) return Infinity;
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

// Map-like (Map / custom) or array or plain object -> iterable of [key, value].
function iterEntries(collection) {
  if (!collection) return [];
  if (collection instanceof Map) return collection.entries();
  if (
    typeof collection.entries === 'function' &&
    typeof collection.get === 'function' &&
    typeof collection.has === 'function'
  ) {
    try {
      return collection.entries();
    } catch {
      /* fall through */
    }
  }
  if (Array.isArray(collection)) return collection.map((value, index) => [index, value]);
  if (typeof collection === 'object') return Object.keys(collection).map((key) => [key, collection[key]]);
  return [];
}

function collectionGet(collection, id) {
  if (!collection) return null;
  if (typeof collection.get === 'function') {
    let found = collection.get(id);
    if (found !== undefined && found !== null) return found;
    const n = Number(id);
    if (Number.isFinite(n) && n !== id) {
      found = collection.get(n);
      if (found !== undefined && found !== null) return found;
    }
    const s = String(id);
    if (s !== id) {
      found = collection.get(s);
      if (found !== undefined && found !== null) return found;
    }
    return null;
  }
  if (Array.isArray(collection)) {
    for (const entry of collection) {
      if (entry && String(entry.id) === String(id)) return entry;
    }
    return null;
  }
  if (typeof collection === 'object' && own(collection, id)) {
    const v = collection[id];
    return v === undefined ? null : v;
  }
  return null;
}

// null when membership cannot be checked; true/false otherwise.
function collectionHas(collection, id) {
  if (!collection) return null;
  if (typeof collection.has === 'function') {
    try {
      if (collection.has(id)) return true;
      const n = Number(id);
      if (Number.isFinite(n) && n !== id && collection.has(n)) return true;
      return false;
    } catch {
      return null;
    }
  }
  if (Array.isArray(collection)) {
    return collection.some((entry) => entry && String(entry.id) === String(id));
  }
  if (typeof collection === 'object') return own(collection, id);
  return null;
}

function safeCall(engine, name, ...args) {
  if (!engine || typeof engine[name] !== 'function') return undefined;
  try {
    return engine[name](...args);
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ */
/* item name / potion helpers                                          */
/* ------------------------------------------------------------------ */

function wireNameOf(item) {
  if (item === null || item === undefined) return '';
  if (typeof item === 'string') return item;
  if (typeof item !== 'object') return '';
  if (typeof item.name === 'string') return item.name;
  if (typeof item.wire === 'string') return item.wire;
  if (item.item && typeof item.item === 'object' && typeof item.item.name === 'string') return item.item.name;
  return '';
}

// Remove client-side decorations: trailing " ($9)" / " ($10)" and leading "+N ".
function cleanWireName(name) {
  let s = String(name === null || name === undefined ? '' : name).trim();
  s = s.replace(/\s*\(\$\d+\)\s*$/, '').trim();
  s = s.replace(/^\+\d+\s+/, '').trim();
  return s;
}

function nameTokens(name) {
  const out = [];
  const re = /\$(\d+)/g;
  const text = String(name === null || name === undefined ? '' : name);
  let match;
  while ((match = re.exec(text)) !== null) out.push('$' + match[1]);
  return out;
}

function itemTablesOf(engine) {
  if (!engine) return null;
  const tables = engine.tables;
  const indexes = engine.indexes;
  const candidates = [
    tables && tables.items,
    indexes && indexes.items,
    tables && tables.tables && tables.tables.items,
  ];
  for (const cand of candidates) {
    if (cand && typeof cand === 'object') return cand;
  }
  return null;
}

// Standalone template id resolution for one wire item / item name.
function resolveTemplateId(item, engine, reverseIndex) {
  if (item === null || item === undefined) return null;
  if (typeof item === 'object') {
    for (const key of ['tplId', 'templateId', 'tpl', 'template']) {
      const rawHint = item[key];
      const hint = toFiniteOrNull(rawHint && typeof rawHint === 'object' ? rawHint.id : rawHint);
      if (hint !== null && hint > 0) return Math.trunc(hint);
    }
  }
  const raw = String(wireNameOf(item)).trim();
  if (!raw) return null;
  const cleaned = cleanWireName(raw);
  const tokens = nameTokens(cleaned);
  const tables = itemTablesOf(engine);

  if (tables) {
    for (const cand of [raw, cleaned]) {
      if (!cand || !own(tables, cand)) continue;
      const tpl = tables[cand];
      const id = toFiniteOrNull(tpl && typeof tpl === 'object' ? tpl.id : null);
      if (id !== null && id > 0) return Math.trunc(id);
    }
    for (let i = tokens.length - 1; i >= 0; i--) {
      const tok = tokens[i];
      if (!own(tables, tok)) continue;
      const tpl = tables[tok];
      const id = toFiniteOrNull(tpl && typeof tpl === 'object' ? tpl.id : null);
      if (id !== null && id > 0) return Math.trunc(id);
    }
  }

  if (reverseIndex && typeof reverseIndex.get === 'function') {
    for (const cand of [raw, cleaned, ...tokens.slice().reverse()]) {
      if (cand && reverseIndex.has(cand)) return reverseIndex.get(cand);
    }
  }

  const last = tokens.length ? tokens[tokens.length - 1] : null;
  if (last && own(TOKEN_TEMPLATE_FALLBACK, last)) return TOKEN_TEMPLATE_FALLBACK[last];
  return null;
}

function classifyPotion(item, templateId) {
  if (templateId !== null && templateId !== undefined) {
    if (HP_POTION_IDS.has(templateId)) return 'hp';
    if (MP_POTION_IDS.has(templateId)) return 'mp';
    // A resolved template id outside the known heal/mana potions is never
    // auto-drunk (haste/brave/scrolls/unknown potions must not be wasted).
    return null;
  }
  const name = cleanWireName(wireNameOf(item));
  if (!name) return null;
  const tokens = nameTokens(name);
  const last = tokens.length ? tokens[tokens.length - 1] : null;
  if (last) {
    if (HP_POTION_TOKENS.has(last)) return 'hp';
    if (MP_POTION_TOKENS.has(last)) return 'mp';
    return null;
  }
  if (HP_NAME_RE.test(name)) return 'hp';
  if (MP_NAME_RE.test(name)) return 'mp';
  return null;
}

/**
 * Classify a wire item / item spec as an auto-drinkable potion.
 *
 * @param {object|string} item wire item ({id, name, count, ...}) or wire name
 * @param {object} [engine] optional engine facade (uses engine.tables.items /
 *   engine.indexes.itemKeysById when present; falls back to the token map and
 *   CJK name keywords otherwise)
 * @returns {'hp'|'mp'|null}
 */
// Build a `wire key -> template id` map from the engine's item indexes.
// `indexes.itemKeysById` is Map<tplId, string[]>; `indexes.itemById` is
// Map<tplId, {key, tpl}> in data-loader.js (both keyed by template id).
function buildReverseItemIndex(engine) {
  const idx = engine && engine.indexes;
  if (!idx) return null;
  let map = null;
  const add = (key, tplId) => {
    const id = toFiniteOrNull(tplId);
    if (id === null || key === undefined || key === null) return;
    if (!map) map = new Map();
    if (!map.has(key)) map.set(key, Math.trunc(id));
  };
  const keysById = idx.itemKeysById;
  if (keysById && typeof keysById.forEach === 'function') {
    keysById.forEach((keys, tplId) => {
      if (Array.isArray(keys)) for (const key of keys) add(key, tplId);
    });
  }
  const byId = idx.itemById;
  if (byId && typeof byId.forEach === 'function') {
    byId.forEach((entry, tplId) => {
      if (!entry || typeof entry !== 'object') return;
      const id =
        toFiniteOrNull(tplId) ?? toFiniteOrNull(entry.tpl && entry.tpl.id) ?? null;
      if (id === null) return;
      if (entry.key !== undefined && entry.key !== null) add(entry.key, id);
      if (Array.isArray(entry.keys)) for (const key of entry.keys) add(key, id);
    });
  }
  return map;
}

export function potionKind(item, engine = null) {
  if (item === null || item === undefined) return null;
  const templateId = resolveTemplateId(item, engine, buildReverseItemIndex(engine));
  return classifyPotion(item, templateId);
}

/* ------------------------------------------------------------------ */
/* default settings                                                    */
/* ------------------------------------------------------------------ */

export const DEFAULT_AUTO_SETTINGS = deepFreeze({
  // Fields sent by the original protocol `autoSettings` packet (CONTRACT line 124).
  potion: '$26',
  hpPct: 50,
  atkSkill: 0,
  atkMpPct: 30,
  healSkill: 0,
  healHpPct: 50,
  hpSkill: 0,
  hpSkillPct: 50,
  flags: 0,
  buffs: [],
  poly: '',
  sell: [],
  boss: {},
  pets: [],
  ignore: {},
  teleSec: 10,
  roamRange: 12,
  summonSkill: 0,
  dollItem: 0,
  petMpPct: 30,
  homeHpPct: 30,
  repairMode: 0,
  potKeep: 0,
  homeKeep: 0,
  atkKeep: 0,
  healKeep: 0,
  openSkill: 0,
  openKeep: 0,
  openMpPct: 0,
  aoeSkill: 0,
  aoeKeep: 0,
  aoeCount: 0,
  aoeMpPct: 0,
  cureBy: 0,
  hpKeep: 0,
  hpSkillMp: 0,
  sumKeep: 0,
  greenPot: '',
  restMpPct: 0,
  restMpUp: 0,
  dollAuto: 0,
  dollKeep: 0,
  expPot: '',
  breathPot: '',
  ringNpc: '',
  blessPot: '',
  bluePot: '',
  repairAt: 0,

  // Single-player / runtime compatibility fields (kept in the emitted object).
  mpPct: 30,
  hpPotPct: 50,
  mpPotPct: 30,
  pickup: true,
  targetMode: 'nearest',
  skill: 0,
});

/* ------------------------------------------------------------------ */
/* log helpers                                                         */
/* ------------------------------------------------------------------ */

function makeLog(startSec, map) {
  return {
    start: startSec,
    map: map === undefined || map === null ? 0 : map,
    kills: 0,
    exp: 0,
    gold: 0,
    levels: 0,
    items: [],
    bought: [],
    used: [],
    net: { sold: 0, bought: 0, repair: 0 },
    offline: false,
    reason: '',
  };
}

function mobIdOf(mob, fallback) {
  const raw =
    mob && mob.id !== undefined && mob.id !== null && mob.id !== '' ? mob.id : fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

function targetHp(mob) {
  const hp = toFiniteOrNull(mob && mob.hp);
  return hp !== null ? hp : Infinity;
}

function targetLevel(mob) {
  const lv =
    toFiniteOrNull(mob && mob.lv) ??
    toFiniteOrNull(mob && mob.level) ??
    toFiniteOrNull(mob && mob.def && mob.def.lv);
  return lv !== null ? lv : 0;
}

function targetBetter(a, b, mode) {
  if (mode === 'weakest' || mode === 'lowesthp' || mode === 'lowhp' || mode === 'lowest_hp' || mode === 'low_hp') {
    if (a.hp !== b.hp) return a.hp < b.hp;
    if (a.dist !== b.dist) return a.dist < b.dist;
    return compareIds(a.id, b.id) < 0;
  }
  if (mode === 'lowestlv' || mode === 'lowlv' || mode === 'lowest_lv' || mode === 'level') {
    if (a.lv !== b.lv) return a.lv < b.lv;
    if (a.dist !== b.dist) return a.dist < b.dist;
    if (a.hp !== b.hp) return a.hp < b.hp;
    return compareIds(a.id, b.id) < 0;
  }
  // 'nearest' (default): distance first, then deterministic id tie-break.
  if (a.dist !== b.dist) return a.dist < b.dist;
  return compareIds(a.id, b.id) < 0;
}

/* ------------------------------------------------------------------ */
/* AutoHunt                                                            */
/* ------------------------------------------------------------------ */

export class AutoHunt {
  constructor(engine) {
    this.engine = engine && (typeof engine === 'object' || typeof engine === 'function') ? engine : null;
    this.settings = cloneValue(DEFAULT_AUTO_SETTINGS);
    this.enabled = false;
    this.targetId = 0;
    this.log = null;

    this._goldStart = 0;
    this._died = false;
    this._lastPotAt = -Infinity;
    this._ignoredItems = new Map();
    this._pickupFails = new Map();
    this._skipMob = null;
    this._move = null;
    this._keyIndex = null;
    this._keyIndexSrc = null;

    this._resetLog(Date.now());
  }

  /* ---------------- public API ---------------- */

  /**
   * Enable or disable auto-hunt.
   * @param {boolean} on
   * @param {number} [targetId] preferred initial target (0 = choose nearest)
   * @returns {boolean} true when the requested state was applied
   */
  toggle(on, targetId) {
    if (on) {
      const player = this._player();
      if (!player) {
        this.enabled = false;
        this._emit('autoState', { on: false, reason: '尚未進入遊戲' });
        return false;
      }
      this._resetLog(Date.now());
      this.enabled = true;
      const initial = this._validateInitialTarget(targetId, player);
      this.targetId = initial;
      this._emit('autoTarget', initial);
      this._emit('autoState', { on: true, map: this.log.map });
      this._save();
      return true;
    }
    if (!this.enabled) return false;
    return this.stop('');
  }

  /**
   * Merge a partial settings object (unknown keys kept) and emit `autoSettings`.
   * Compatibility aliases (`hpPct`/`hpPotPct`, `mpPct`/`mpPotPct`, `atkSkill`/`skill`)
   * are kept in sync.
   */
  setSettings(partial) {
    if (!isPlainObject(partial)) return this.getSettings();
    const patch = cloneValue(partial);
    const next = isPlainObject(this.settings) ? this.settings : cloneValue(DEFAULT_AUTO_SETTINGS);
    for (const key of Object.keys(patch)) {
      const value = patch[key];
      if (value !== undefined) next[key] = value;
    }
    this._syncCompat(next, patch);
    this.settings = next;
    this._emit('autoSettings', cloneValue(next));
    this._save();
    return cloneValue(next);
  }

  getSettings() {
    return cloneValue(this.settings);
  }

  /** Classify an inventory item as 'hp' | 'mp' | null using this engine's tables. */
  potionKind(item) {
    if (item === null || item === undefined) return null;
    const templateId = this._templateIdOfItem(item);
    return classifyPotion(item, templateId);
  }

  /**
   * Engine tick (called every 100ms). `now` is milliseconds (any finite number).
   */
  tick(now = Date.now()) {
    if (!this.enabled) return;
    const eng = this.engine;
    if (!eng) return;
    const player = this._player();
    if (!player) return;
    if (eng.ready === false || eng.inWorld === false) return;

    const nowNum = toFiniteOrNull(now);
    const t = nowNum === null ? Date.now() : nowNum;

    // Dead -> stop once (stop() is a no-op when already disabled).
    if (this._isDead(player)) {
      this._died = true;
      this.stop(DEATH_REASON);
      return;
    }

    // 1. Potions (HP first, then MP), rate-limited.
    this._tickPotions(t, player);

    // 2. Target selection.
    const target = this._selectTarget(player, t);
    const nextTargetId = target ? target.id : 0;
    if (nextTargetId !== this.targetId) {
      this.targetId = nextTargetId;
      this._emit('autoTarget', nextTargetId);
    }

    // 3. Ground items.
    if (this.settings.pickup !== false && eng && typeof eng.pickUpObject === 'function') {
      const item = this._findGroundItem(player, t);
      if (item) {
        if (item.dist <= ITEM_PICKUP_RANGE) {
          if (this._tryPickup(item, t)) {
            this._move = null;
            return;
          }
          // Pickup failed (cooldown / bag full / too far for the engine).
          if (!target || target.dist > ATTACK_RANGE) {
            if (item.dist > 0) this._approach(player, item.x, item.y, t, 'item', item.id);
            return;
          }
          // Adjacent mob and failed pickup: fall through to combat.
        } else if (!target || item.dist < target.dist) {
          this._approach(player, item.x, item.y, t, 'item', item.id);
          return;
        }
      }
    }

    // 4. Combat.
    if (target) {
      if (target.dist <= ATTACK_RANGE) {
        this._move = null;
        this._combat(player, target.mob, target.id);
      } else {
        const ok = this._approach(player, target.mob.x, target.mob.y, t, 'mob', target.id);
        if (!ok && this.targetId !== 0) {
          // Stuck chasing this mob: drop it so the next tick picks another one.
          this.targetId = 0;
          this._emit('autoTarget', 0);
        }
      }
    } else {
      this._move = null;
    }
  }

  /**
   * Accumulate a kill. Accepts `{mob, exp, gold, items}`, a bare mob runtime
   * object, or partial shapes; exp/gold fall back to `mob.exp`/`mob.def.exp`.
   */
  onKill(info) {
    if (!this.enabled || !this.log) return null;
    if (info === null || info === undefined) {
      this.log.kills += 1;
      return this.log;
    }
    if (typeof info === 'number') {
      this.log.kills += Math.max(0, toInt(info, 1));
      return this.log;
    }
    if (typeof info !== 'object') {
      this.log.kills += 1;
      return this.log;
    }
    const kills = toFiniteOrNull(info.kills);
    this.log.kills += kills !== null && kills >= 0 ? Math.trunc(kills) : 1;

    const mob = isPlainObject(info.mob) ? info.mob : null;
    const exp =
      toFiniteOrNull(info.exp) ??
      toFiniteOrNull(info.gainedExp) ??
      toFiniteOrNull(mob && mob.exp) ??
      toFiniteOrNull(mob && mob.def && mob.def.exp) ??
      0;
    if (exp > 0) this.log.exp += Math.trunc(exp);

    const gold =
      toFiniteOrNull(info.gold) ?? toFiniteOrNull(info.gainedGold) ?? toFiniteOrNull(mob && mob.gold) ?? 0;
    if (gold > 0) this.log.gold += Math.trunc(gold);

    const levels = toFiniteOrNull(info.levels) ?? toFiniteOrNull(info.levelUps) ?? 0;
    if (levels > 0) this.log.levels += Math.trunc(levels);

    const drops = Array.isArray(info.items)
      ? info.items
      : Array.isArray(info.loot)
        ? info.loot
        : info.item
          ? [info.item]
          : [];
    for (const drop of drops) {
      const entry = this._normalizeLoot(drop);
      if (entry) this._addLoot(entry);
    }
    return this.log;
  }

  /** Accumulate level-ups (defaults to 1 when `n` is missing). */
  onLevelUp(n) {
    if (!this.enabled || !this.log) return;
    let k = 1;
    if (isPlainObject(n)) {
      const v = toFiniteOrNull(n.levels) ?? toFiniteOrNull(n.n) ?? toFiniteOrNull(n.count);
      if (v !== null) k = v;
    } else {
      const v = toFiniteOrNull(n);
      if (v !== null) k = v;
    }
    k = Math.trunc(k);
    if (k > 0) this.log.levels += k;
  }

  /** Record obtained loot pushed by the engine after a pickup / kill. */
  onPickup(itemSpec) {
    if (!this.enabled || !this.log) return null;
    const list = Array.isArray(itemSpec) ? itemSpec : [itemSpec];
    let last = null;
    for (const raw of list) {
      const entry = this._normalizeLoot(raw);
      if (entry) last = this._addLoot(entry);
    }
    return last;
  }

  /**
   * Build a well-formed `autoLog` payload (JSON-serialisable plain object).
   * `extra` may be an object merged over the base payload, or a reason string.
   */
  snapshot(extra) {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const base = this.log || makeLog(nowSec, 0);
    const player = this._player();
    const goldNow = player ? toFiniteOrNull(player.gold) : null;
    const startRaw = toFiniteOrNull(base.start);
    const start = startRaw !== null ? Math.trunc(startRaw) : nowSec;
    const net = isPlainObject(base.net) ? base.net : {};
    const out = {
      start,
      end: nowSec,
      dur: Math.max(0, nowSec - start),
      map: base.map === undefined || base.map === null ? 0 : base.map,
      kills: nonNegInt(base.kills, 0),
      exp: nonNegInt(base.exp, 0),
      gold: nonNegInt(base.gold, 0),
      levels: nonNegInt(base.levels, 0),
      items: cloneValue(Array.isArray(base.items) ? base.items : []),
      loot: cloneValue(Array.isArray(base.items) ? base.items : []),
      bought: cloneValue(Array.isArray(base.bought) ? base.bought : []),
      used: cloneValue(Array.isArray(base.used) ? base.used : []),
      petUsed: [],
      net: {
        sold: toInt(net.sold, 0),
        bought: toInt(net.bought, 0),
        repair: toInt(net.repair, 0),
      },
      offline: base.offline === undefined ? false : base.offline,
      reason: typeof base.reason === 'string' ? base.reason : '',
      died: !!this._died,
      resetOk: true,
      // Gold at start / now (used by the client's hunt-log cash panel).
      gs: {
        start: this._goldStart,
        end: goldNow !== null ? Math.trunc(goldNow) : this._goldStart,
        stopped: !this.enabled,
      },
    };
    if (typeof extra === 'string') {
      if (extra) out.reason = extra;
    } else if (isPlainObject(extra)) {
      const patch = cloneValue(extra);
      for (const key of Object.keys(patch)) {
        if (patch[key] !== undefined) out[key] = patch[key];
      }
    }
    return out;
  }

  /**
   * Stop auto-hunt with an optional reason: disables, emits `autoState` off and
   * an `autoLog` snapshot. No-op (no emits) when already disabled.
   * @returns {boolean} true when it was enabled and got stopped
   */
  stop(reason) {
    if (!this.enabled) return false;
    this.enabled = false;
    this.targetId = 0;
    this._move = null;
    const why = reason === undefined || reason === null ? '' : String(reason);
    if (this.log) this.log.reason = why;
    this._emit('autoState', why ? { on: false, reason: why } : { on: false });
    this._emit('autoLog', this.snapshot(why ? { reason: why } : {}));
    this._save();
    return true;
  }

  /* ---------------- internal state helpers ---------------- */

  _player() {
    const eng = this.engine;
    const player = eng && eng.player;
    return player && typeof player === 'object' ? player : null;
  }

  _resetLog(nowMs) {
    const player = this._player();
    const startSec = Math.floor(nowMs / 1000);
    const map = player && player.map !== undefined && player.map !== null ? player.map : 0;
    this.log = makeLog(startSec, map);
    this._goldStart = player ? Math.max(0, toInt(player.gold, 0)) : 0;
    this._died = false;
    this.targetId = 0;
    this._lastPotAt = -Infinity;
    this._ignoredItems.clear();
    this._pickupFails.clear();
    this._skipMob = null;
    this._move = null;
  }

  _emit(event, payload) {
    const eng = this.engine;
    if (!eng || typeof eng.emit !== 'function') return;
    try {
      eng.emit(event, payload);
    } catch {
      /* never let a listener break the tick loop */
    }
  }

  _save() {
    const eng = this.engine;
    if (!eng || typeof eng.save !== 'function') return;
    try {
      eng.save();
    } catch {
      /* ignore persistence errors */
    }
  }

  _syncCompat(next, patch) {
    if (own(patch, 'hpPct')) {
      const v = toFiniteOrNull(next.hpPct);
      if (v !== null) {
        next.hpPct = v;
        next.hpPotPct = v;
      }
    } else if (own(patch, 'hpPotPct')) {
      const v = toFiniteOrNull(next.hpPotPct);
      if (v !== null) {
        next.hpPotPct = v;
        next.hpPct = v;
      }
    }
    if (own(patch, 'mpPct')) {
      const v = toFiniteOrNull(next.mpPct);
      if (v !== null) {
        next.mpPct = v;
        next.mpPotPct = v;
      }
    } else if (own(patch, 'mpPotPct')) {
      const v = toFiniteOrNull(next.mpPotPct);
      if (v !== null) {
        next.mpPotPct = v;
        next.mpPct = v;
      }
    }
    // When both aliases are supplied, `atkSkill` is the primary field.
    if (own(patch, 'atkSkill')) {
      next.skill = next.atkSkill;
    } else if (own(patch, 'skill')) {
      next.atkSkill = next.skill;
    }
  }

  _isDead(player) {
    if (!player) return false;
    if (this.engine && this.engine.dead === true) return true;
    if (player.dead === true || player.alive === false) return true;
    const hp = toFiniteOrNull(player.hp);
    return hp !== null && hp <= 0;
  }

  /* ---------------- potions ---------------- */

  _hpThreshold() {
    const s = this.settings || {};
    let v = toFiniteOrNull(s.hpPct);
    if (v === null) v = toFiniteOrNull(s.hpPotPct);
    return v === null ? 50 : v;
  }

  _mpThreshold() {
    const s = this.settings || {};
    let v = toFiniteOrNull(s.mpPct);
    if (v === null) v = toFiniteOrNull(s.mpPotPct);
    return v === null ? 30 : v;
  }

  _templateIdOfItem(item) {
    return resolveTemplateId(item, this.engine, this._reverseItemIndex());
  }

  _reverseItemIndex() {
    const idx = this.engine && this.engine.indexes;
    const src = idx ? [idx.itemKeysById, idx.itemById] : null;
    if (!src || (!src[0] && !src[1])) return null;
    if (
      this._keyIndexSrc &&
      this._keyIndexSrc[0] === src[0] &&
      this._keyIndexSrc[1] === src[1] &&
      this._keyIndex
    ) {
      return this._keyIndex;
    }
    const map = buildReverseItemIndex(this.engine);
    this._keyIndex = map;
    this._keyIndexSrc = src;
    return map;
  }

  _templateIdForName(name) {
    const raw = String(name === null || name === undefined ? '' : name).trim();
    if (!raw) return null;
    const id = resolveTemplateId(raw, this.engine, this._reverseItemIndex());
    if (id !== null) return id;
    // CJK pref that exists in the tables under another key is handled above.
    return null;
  }

  _matchPotionPref(matches, pref) {
    if (pref === null || pref === undefined || pref === '' || pref === false) return null;
    let prefId = null;
    let prefText = '';
    if (typeof pref === 'number') {
      if (!Number.isFinite(pref) || pref <= 0) return null;
      prefId = Math.trunc(pref);
    } else if (typeof pref === 'string') {
      prefText = pref.trim();
      if (!prefText || prefText === '0') return null;
      if (/^\d+$/.test(prefText)) prefId = Number(prefText);
      else prefId = this._templateIdForName(prefText);
      const cleanedPref = cleanWireName(prefText);
      for (const item of matches) {
        const name = cleanWireName(wireNameOf(item));
        if (name === cleanedPref) return item;
        const tokens = nameTokens(name);
        if (tokens.includes(prefText) || tokens.includes(cleanedPref)) return item;
        if (prefId !== null) {
          const id = this._templateIdOfItem(item);
          if (id !== null && id === prefId) return item;
        }
      }
      return null;
    } else {
      return null;
    }
    for (const item of matches) {
      const id = this._templateIdOfItem(item);
      if (id !== null && id === prefId) return item;
    }
    return null;
  }

  _findPotion(player, kind) {
    const inv = Array.isArray(player.inventory) ? player.inventory : [];
    const matches = [];
    for (const item of inv) {
      if (!item || typeof item !== 'object') continue;
      const count = toFiniteOrNull(item.count);
      if (count !== null && count <= 0) continue;
      if (this.potionKind(item) === kind) matches.push(item);
    }
    if (!matches.length) return null;
    if (kind === 'hp') {
      const preferred = this._matchPotionPref(matches, this.settings.potion);
      return preferred || matches[0];
    }
    for (const key of ['mpPot', 'bluePot']) {
      const preferred = this._matchPotionPref(matches, this.settings[key]);
      if (preferred) return preferred;
    }
    return matches[0];
  }

  _tickPotions(now, player) {
    if (now - this._lastPotAt < POTION_COOLDOWN_MS) return false;
    const hp = toFiniteOrNull(player.hp);
    const maxHp = toFiniteOrNull(player.maxHp);
    const mp = toFiniteOrNull(player.mp);
    const maxMp = toFiniteOrNull(player.maxMp);

    let kind = null;
    if (hp !== null && maxHp !== null && maxHp > 0 && hp < maxHp) {
      if (hp * 100 <= maxHp * this._hpThreshold()) kind = 'hp';
    }
    if (!kind && mp !== null && maxMp !== null && maxMp > 0 && mp < maxMp) {
      if (mp * 100 <= maxMp * this._mpThreshold()) kind = 'mp';
    }
    if (!kind) return false;

    const potion = this._findPotion(player, kind);
    if (!potion) return false;
    const potionObjId = potion.id;
    if (potionObjId === undefined || potionObjId === null) return false;

    const eng = this.engine;
    if (!eng || typeof eng.useItemById !== 'function') return false;

    // Rate-limit attempts (successful or not) to one per cooldown window.
    this._lastPotAt = now;
    let result;
    try {
      result = eng.useItemById(potionObjId);
    } catch {
      result = false;
    }
    const failed =
      result === false ||
      !!(result && typeof result === 'object' && (result.used === false || result.ok === false));
    if (!failed) this._addUsed(potion, 1);
    return !failed;
  }

  _addUsed(item, count) {
    if (!this.log || !item) return;
    const name = wireNameOf(item) || 'potion';
    const gfx = toFiniteOrNull(item.gfx);
    const list = Array.isArray(this.log.used) ? this.log.used : (this.log.used = []);
    const found = list.find((entry) => entry && entry.name === name);
    if (found) {
      found.count += count;
      if (gfx !== null) found.gfx = Math.trunc(gfx);
    } else {
      list.push({ name, count, gfx: gfx !== null ? Math.trunc(gfx) : 0 });
    }
  }

  /* ---------------- targeting ---------------- */

  _isAliveMob(mob, player) {
    if (!mob || typeof mob !== 'object') return false;
    if (mob.dead === true || mob.isItem === true || mob.isPc === true) return false;
    if (mob.hp !== undefined && mob.hp !== null && mob.hp !== '') {
      const hp = toFiniteOrNull(mob.hp);
      if (hp !== null && hp <= 0) return false;
    }
    if (mob.map !== undefined && mob.map !== null && !sameMap(mob.map, player.map)) return false;
    if (toFiniteOrNull(mob.x) === null || toFiniteOrNull(mob.y) === null) return false;
    return true;
  }

  _validateInitialTarget(targetId, player) {
    const n = toFiniteOrNull(targetId);
    if (n === null || n <= 0) return 0;
    const eng = this.engine;
    if (!eng || !eng.mobs) return 0;
    const mob = collectionGet(eng.mobs, Math.trunc(n));
    if (!mob || !this._isAliveMob(mob, player)) return 0;
    if (!(chebyshev(player, mob) <= TARGET_KEEP_RANGE)) return 0;
    return mobIdOf(mob, Math.trunc(n));
  }

  _selectTarget(player, now) {
    const eng = this.engine;
    if (!eng || !eng.mobs) return null;

    if (this._skipMob && !(now < this._skipMob.until)) this._skipMob = null;
    const skip = this._skipMob ? this._skipMob.id : null;
    const isSkipped = (id) => skip !== null && String(id) === String(skip);

    // Keep the current target while it is alive, on this map and within 15 tiles.
    if (this.targetId !== 0 && this.targetId !== null) {
      const cur = collectionGet(eng.mobs, this.targetId);
      if (cur) {
        const cid = mobIdOf(cur, this.targetId);
        const dist = chebyshev(player, cur);
        if (this._isAliveMob(cur, player) && !isSkipped(cid) && dist <= TARGET_KEEP_RANGE) {
          return { mob: cur, id: cid, dist };
        }
      }
    }

    const mode = String(this.settings.targetMode || 'nearest').toLowerCase();
    let best = null;
    for (const [key, mob] of iterEntries(eng.mobs)) {
      if (!this._isAliveMob(mob, player)) continue;
      const id = mobIdOf(mob, key);
      if (isSkipped(id)) continue;
      const dist = chebyshev(player, mob);
      if (!(dist <= TARGET_SCAN_RANGE)) continue;
      const cand = { mob, id, dist, hp: targetHp(mob), lv: targetLevel(mob) };
      if (!best || targetBetter(cand, best, mode)) best = cand;
    }
    return best;
  }

  /* ---------------- movement ---------------- */

  // Walk one step toward (x, y) with stuck detection. Returns false when stuck
  // (and marks the item ignored / the mob skipped); true otherwise.
  _approach(player, x, y, now, kind, goalId) {
    const eng = this.engine;
    if (!eng || typeof eng.stepToward !== 'function') return true;
    const tx = toFiniteOrNull(x);
    const ty = toFiniteOrNull(y);
    if (tx === null || ty === null) return true;

    const px = toFiniteOrNull(player.x);
    const py = toFiniteOrNull(player.y);
    const key = kind + ':' + String(goalId);
    const mv = this._move;
    if (mv && mv.key === key) {
      if (mv.x !== px || mv.y !== py) {
        mv.x = px;
        mv.y = py;
        mv.since = now;
        mv.calls = 0;
      } else {
        mv.calls += 1;
        if (now - mv.since >= MOVE_STUCK_MS) {
          this._move = null;
          if (kind === 'item') {
            this._ignoredItems.set(String(goalId), now + ITEM_STUCK_IGNORE_MS);
          } else {
            this._skipMob = { id: goalId, until: now + MOB_SKIP_MS };
          }
          return false;
        }
      }
    } else {
      this._move = { key, x: px, y: py, since: now, calls: 0 };
    }

    try {
      eng.stepToward(tx, ty);
    } catch {
      /* ignore engine movement errors */
    }
    return true;
  }

  /* ---------------- ground items ---------------- */

  _findGroundItem(player, now) {
    const eng = this.engine;
    const objects = eng && eng.objects;
    if (!objects) return null;
    if (this._ignoredItems.size > 0) {
      for (const [key, until] of this._ignoredItems) {
        if (!(until > now)) this._ignoredItems.delete(key);
      }
    }
    let best = null;
    for (const [key, obj] of iterEntries(objects)) {
      if (!obj || typeof obj !== 'object' || obj.isItem !== true) continue;
      if (obj.map !== undefined && obj.map !== null && !sameMap(obj.map, player.map)) continue;
      const x = toFiniteOrNull(obj.x);
      const y = toFiniteOrNull(obj.y);
      if (x === null || y === null) continue;
      const count = toFiniteOrNull(obj.count);
      if (count !== null && count <= 0) continue;
      const id = mobIdOf(obj, key);
      if (this._ignoredItems.has(String(id))) continue;
      const dist = chebyshev(player, obj);
      if (!(dist <= ITEM_SCAN_RANGE)) continue;
      if (!best || dist < best.dist || (dist === best.dist && compareIds(id, best.id) < 0)) {
        best = { obj, id, dist, x, y };
      }
    }
    return best;
  }

  _tryPickup(item, now) {
    const eng = this.engine;
    if (!eng || typeof eng.pickUpObject !== 'function') return false;
    let result;
    try {
      result = eng.pickUpObject(item.id);
    } catch {
      result = false;
    }

    // The engine removes picked objects from `objects`; use that as the primary
    // success signal when available (pickUpObject has no documented return).
    const stillThere = collectionHas(eng.objects, item.id);

    let ok;
    if (stillThere === false) ok = true;
    else if (result === false) ok = false;
    else if (
      result &&
      typeof result === 'object' &&
      (result.ok === false || result.picked === false || result.used === false)
    ) {
      ok = false;
    } else if (result === undefined || result === null) {
      ok = stillThere === null;
    } else {
      ok = true;
    }

    const key = String(item.id);
    if (ok) {
      this._pickupFails.delete(key);
      return true;
    }
    const fails = (this._pickupFails.get(key) || 0) + 1;
    if (fails >= PICKUP_FAIL_LIMIT) {
      this._pickupFails.delete(key);
      this._ignoredItems.set(key, now + PICKUP_IGNORE_MS);
    } else {
      this._pickupFails.set(key, fails);
    }
    return false;
  }

  /* ---------------- combat ---------------- */

  _attackSkillId(player) {
    const s = this.settings || {};
    const skills = Array.isArray(player.skills) ? player.skills : null;
    if (!skills) return null;
    const learned = (sid) => {
      for (const entry of skills) {
        let value = entry;
        if (entry && typeof entry === 'object') value = entry.sid ?? entry.id ?? entry.skillId;
        const n = toFiniteOrNull(value);
        if (n !== null && Math.trunc(n) === sid) return true;
      }
      return false;
    };
    const candidates = [];
    const primary = toFiniteOrNull(s.atkSkill);
    if (primary !== null && primary > 0) candidates.push(Math.trunc(primary));
    const alias = toFiniteOrNull(s.skill);
    if (alias !== null && alias > 0) candidates.push(Math.trunc(alias));
    for (const sid of candidates) {
      if (learned(sid)) return sid;
    }
    return null;
  }

  _skillMpAllowed(player) {
    const s = this.settings || {};
    let minPct = toFiniteOrNull(s.atkMpPct);
    if (minPct === null) minPct = 30;
    if (minPct <= 0) return true;
    const mp = toFiniteOrNull(player.mp) ?? 0;
    const maxMp = toFiniteOrNull(player.maxMp) ?? 0;
    // MP% is 0 when maxMp is 0 / missing, so a positive threshold blocks the skill.
    const mpPct = maxMp > 0 ? (mp * 100) / maxMp : 0;
    return mpPct >= minPct;
  }

  _combat(player, mob, targetId) {
    const eng = this.engine;
    if (!eng) return;
    const skill = this._attackSkillId(player);
    if (skill !== null && typeof eng.useSkill === 'function' && this._skillMpAllowed(player)) {
      const res = safeCall(eng, 'useSkill', skill, { id: targetId });
      if (res !== false) return;
      // Skill refused (e.g. cooldown / not usable): fall back to a basic attack.
    }
    safeCall(eng, 'attack', targetId);
  }

  /* ---------------- loot log ---------------- */

  _normalizeLoot(spec) {
    if (spec === null || spec === undefined) return null;
    if (typeof spec === 'string') {
      const name = spec.trim();
      return name ? { name, count: 1, gfx: 0, bless: 0, attrKey: '' } : null;
    }
    if (typeof spec !== 'object') return null;
    const inner = isPlainObject(spec.item) ? spec.item : null;
    const rawName =
      spec.name !== undefined && spec.name !== null
        ? spec.name
        : spec.wire !== undefined && spec.wire !== null
          ? spec.wire
          : inner && inner.name !== undefined && inner.name !== null
            ? inner.name
            : typeof spec.item === 'string'
              ? spec.item
              : '';
    const name = String(rawName).trim();
    if (!name) return null;
    const countRaw =
      toFiniteOrNull(spec.count) ?? (inner ? toFiniteOrNull(inner.count) : null) ?? 1;
    const count = Math.max(1, Math.trunc(countRaw));
    const gfxRaw = toFiniteOrNull(spec.gfx) ?? (inner ? toFiniteOrNull(inner.gfx) : null);
    const blessRaw = toFiniteOrNull(spec.bless) ?? (inner ? toFiniteOrNull(inner.bless) : null) ?? 0;
    const attrKeyRaw = spec.attrKey ?? (inner ? inner.attrKey : '');
    const attrKey = attrKeyRaw === undefined || attrKeyRaw === null ? '' : String(attrKeyRaw);
    return {
      name,
      count,
      gfx: gfxRaw !== null ? Math.trunc(gfxRaw) : 0,
      bless: Math.trunc(blessRaw),
      attrKey,
    };
  }

  _addLoot(entry) {
    if (!this.log || !entry) return null;
    const list = Array.isArray(this.log.items) ? this.log.items : (this.log.items = []);
    const found = list.find(
      (e) => e && e.name === entry.name && (e.bless || 0) === (entry.bless || 0) && (e.attrKey || '') === (entry.attrKey || '')
    );
    if (found) {
      found.count = Math.max(0, toInt(found.count, 0)) + entry.count;
      if (!found.gfx && entry.gfx) found.gfx = entry.gfx;
      return found;
    }
    const merged = {
      name: entry.name,
      count: entry.count,
      gfx: entry.gfx || 0,
      bless: entry.bless || 0,
      attrKey: entry.attrKey || '',
    };
    list.push(merged);
    return merged;
  }
}

export default AutoHunt;
