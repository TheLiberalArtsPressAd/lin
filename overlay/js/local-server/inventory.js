// Inventory, equipment, item use, enhancement and shop helpers for the local
// single-player server. All exported functions are pure with respect to the
// browser: they accept `ctx` (tables / indexes / emit / rng / allocId / save)
// and the runtime actor, and never touch the DOM.

const MAX_STACKS = 90;
const EQUIP_SUFFIX = ' ($9)';

// Armor type -> equipment slot key and wire `useType`.
const ARMOR_SLOT_BY_TYPE = {
  armor: 'armor',
  tshirt: 'tshirt',
  T: 'tshirt',
  cloak: 'cloak',
  gloves: 'gloves',
  glove: 'gloves',
  boots: 'boots',
  helm: 'helm',
  ring: 'ring',
  amulet: 'amulet',
  shield: 'shield',
  guarder: 'shield',
  belt: 'belt',
  ear: 'ear',
  earring: 'ear',
};

const SLOT_USE_TYPE = {
  armor: 2,
  wpn: 1,
  tshirt: 18,
  cloak: 19,
  gloves: 20,
  boots: 21,
  helm: 22,
  ring: 23,
  amulet: 24,
  shield: 25,
  belt: 37,
  ear: 40,
};

// Equipment slot -> weapon animation code used by the client (look.js).
const WEAPON_VISUAL_BY_TYPE = {
  dagger: 46,
  sword: 4,
  tohandsword: 50,
  blunt: 11,
  tohandblunt: 11,
  bow: 20,
  singlebow: 20,
  spear: 24,
  singlespear: 24,
  staff: 40,
  tohandstaff: 40,
  edoryu: 58,
  claw: 58,
  gauntlet: 62,
};

const HP_POTIONS = new Map([
  [40010, 20],
  [40011, 50],
  [40012, 100],
]);
const MP_POTIONS = new Map([
  [40015, 15],
  [40016, 10],
  [40017, 40],
]);

// Generic local shop catalog. Prices are local single-player values.
const SHOP_CATALOG = [
  { key: '$26', price: 50 },
  { key: '$255', price: 120 },
  { key: '$328', price: 250 },
  { key: '$264', price: 200 },
  { key: '$943', price: 300 },
  { key: '$507', price: 100 },
  { key: '$316', price: 200 },
  { key: '$13', price: 300 },
  { key: '$785', price: 400 },
  { key: '$1031', price: 600 },
  { key: '$1021', price: 350 },
  { key: '$1028', price: 450 },
  { key: '$778', price: 400 },
];

let lastCtx = null;

export function setInventoryContext(ctx) {
  if (ctx && typeof ctx === 'object') lastCtx = ctx;
  return lastCtx;
}

function resolveCtx(ctx) {
  return ctx || lastCtx || {};
}

function emit(ctx, event, payload) {
  const c = resolveCtx(ctx);
  if (c && typeof c.emit === 'function') {
    try {
      c.emit(event, payload);
    } catch {
      /* listeners must never break inventory logic */
    }
  }
}

function save(ctx) {
  const c = resolveCtx(ctx);
  if (c && typeof c.save === 'function') {
    try {
      c.save();
    } catch {
      /* ignore persistence errors */
    }
  }
}

function nextId(ctx) {
  const c = resolveCtx(ctx);
  if (c && typeof c.allocId === 'function') {
    const id = c.allocId();
    if (Number.isFinite(id)) return id;
  }
  nextId._fallback = (nextId._fallback || 200000) + 1;
  return nextId._fallback;
}

function rngOf(ctx) {
  const c = resolveCtx(ctx);
  if (c && typeof c.rng === 'function') {
    const v = Number(c.rng());
    if (Number.isFinite(v)) return v <= 0 ? 0 : v >= 1 ? 0.999999 : v;
  }
  return Math.random();
}

function int(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function has(obj, key) {
  return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}

function tablesOf(ctx) {
  const c = resolveCtx(ctx);
  return (c && (c.indexes || c.tables)) || {};
}

/* ------------------------------------------------------------------ */
/* names / templates                                                   */
/* ------------------------------------------------------------------ */

export function stripEquipSuffix(name) {
  return String(name === null || name === undefined ? '' : name).replace(/\s*\(\$9\)\s*$/, '');
}

export function isEquipped(item) {
  return /\(\$9\)\s*$/.test(String((item && item.name) || ''));
}

export function addEquipSuffix(name) {
  const base = stripEquipSuffix(name);
  return base + EQUIP_SUFFIX;
}

// Parse leading `$61xx ` attribute tokens and `+N ` enchant prefix.
export function decomposeName(name) {
  let rest = stripEquipSuffix(name);
  const attr = [];
  while (true) {
    const m = /^(\$61\d\d)\s+/.exec(rest);
    if (!m) break;
    attr.push(m[1]);
    rest = rest.slice(m[0].length);
  }
  let en = 0;
  const em = /^\+(\d+)\s+/.exec(rest);
  if (em) {
    en = Math.max(0, parseInt(em[1], 10) || 0);
    rest = rest.slice(em[0].length);
  }
  return { attr, attrKey: attr.join(' '), en, base: rest };
}

export function parseEnchant(name) {
  return decomposeName(name).en;
}

function composeName(base, en, attrKey) {
  const attr = attrKey ? String(attrKey).trim() : '';
  const n = Math.max(0, int(en, 0));
  return `${attr ? attr + ' ' : ''}${n > 0 ? '+' + n + ' ' : ''}${base}`;
}

export function resolveItemTemplate(ctx, name) {
  const t = tablesOf(ctx);
  const items = t.items || {};
  if (name === null || name === undefined) return null;
  const raw = String(name).trim();
  if (!raw) return null;
  if (has(items, raw)) return { key: raw, tpl: items[raw] };
  const { base } = decomposeName(raw);
  if (has(items, base)) return { key: base, tpl: items[base] };
  // Drop wire names may contain several `$token` pieces; try the last token.
  const pieces = base.split(/\s+/).filter(Boolean);
  for (let i = pieces.length - 1; i >= 0; i--) {
    if (has(items, pieces[i])) return { key: pieces[i], tpl: items[pieces[i]] };
  }
  // Resolve CJK display names through the reverse names map.
  const names = t.names || {};
  for (const [token, cjk] of Object.entries(names)) {
    if (cjk === base && has(items, token)) return { key: token, tpl: items[token] };
  }
  return null;
}

export function itemTemplateOf(ctx, item) {
  if (!item) return null;
  const found = resolveItemTemplate(ctx, item.name);
  return found ? found.tpl : null;
}

export function slotOfTemplate(tpl) {
  if (!tpl || typeof tpl !== 'object') return { slot: null, useType: 0 };
  if (tpl.k === 'w') return { slot: 'wpn', useType: SLOT_USE_TYPE.wpn };
  if (tpl.k === 'a' || has(ARMOR_SLOT_BY_TYPE, tpl.type)) {
    const slot = ARMOR_SLOT_BY_TYPE[tpl.type] || null;
    if (slot) return { slot, useType: SLOT_USE_TYPE[slot] || 0 };
  }
  return { slot: null, useType: 0 };
}

function useTypeOf(tpl) {
  return slotOfTemplate(tpl).useType;
}

function isStackable(tpl) {
  if (!tpl) return false;
  if (tpl.k === 'w' || tpl.k === 'a') return false;
  return true;
}

/* ------------------------------------------------------------------ */
/* wire items                                                          */
/* ------------------------------------------------------------------ */

export function makeItem(ctx, spec = {}) {
  const s = spec && typeof spec === 'object' ? spec : {};
  let found = null;
  if (s.key) found = resolveItemTemplate(ctx, s.key);
  if (!found && s.name) found = resolveItemTemplate(ctx, s.name);
  if (!found && s.itemId !== undefined && s.itemId !== null) {
    const t = tablesOf(ctx);
    const byId = t.itemById;
    if (byId && typeof byId.get === 'function') {
      const hit = byId.get(int(s.itemId, 0));
      if (hit) found = { key: hit.key, tpl: hit.tpl };
    }
  }
  const tpl = found ? found.tpl : { k: 'e', id: int(s.itemId, 0), type: 'other', ig: 0 };
  let base = '';
  if (s.name !== undefined && s.name !== null && String(s.name).trim() !== '') {
    base = decomposeName(String(s.name)).base;
  } else if (s.key) {
    base = String(s.key);
  } else if (found) {
    base = found.key;
  } else if (s.itemId !== undefined && s.itemId !== null) {
    base = String(s.itemId);
  } else {
    base = 'unknown';
  }
  const en = Math.max(0, int(s.en, 0));
  const attrKey = s.attrKey ? String(s.attrKey) : '';
  const count = Math.max(1, int(s.count, 1));
  const bless = s.bless === undefined || s.bless === null ? 0 : int(s.bless, 0);
  const identified = s.identified === undefined || s.identified === null ? 1 : int(s.identified, 1);
  const id = s.id !== undefined && s.id !== null ? int(s.id, 0) : nextId(ctx);
  return {
    id,
    useType: useTypeOf(tpl),
    gfx: int(tpl.ig, 0) || 0,
    bless,
    count,
    identified,
    name: composeName(base, en, attrKey),
    st: s.st !== undefined && s.st !== null ? String(s.st) : '',
  };
}

export function invIdsPayload(actor, ctx) {
  const c = resolveCtx(ctx);
  const map = new Map();
  const inv = actor && Array.isArray(actor.inventory) ? actor.inventory : [];
  for (const item of inv) {
    if (!item) continue;
    const tpl = itemTemplateOf(c, item);
    map.set(item.id, tpl && Number.isFinite(tpl.id) ? tpl.id : 0);
  }
  map.bound = new Set();
  map.locked = null;
  map.soft = new Set();
  map.cool = null;
  return map;
}

export function statsPayload(actor) {
  const a = actor || {};
  return {
    level: a.level,
    exp: a.exp,
    str: a.str,
    dex: a.dex,
    con: a.con,
    wis: a.wis,
    cha: a.cha,
    int: a.int,
    hp: a.hp,
    maxHp: a.maxHp,
    mp: a.mp,
    maxMp: a.maxMp,
    ac: a.ac,
    gold: a.gold,
    align: a.align,
    weight: 10,
    lawful: a.align,
  };
}

export function addItem(ctx, actor, spec, opts = {}) {
  if (!actor || typeof actor !== 'object') return null;
  if (!Array.isArray(actor.inventory)) actor.inventory = [];
  const silent = !!(opts && opts.silent);
  const item = makeItem(ctx, spec);
  const tpl = itemTemplateOf(ctx, item);
  if (isStackable(tpl)) {
    const existing = actor.inventory.find(
      (it) => it && it.id !== item.id && it.name === item.name && (it.bless || 0) === (item.bless || 0) && isStackable(itemTemplateOf(ctx, it))
    );
    if (existing) {
      existing.count = Math.max(1, int(existing.count, 1)) + Math.max(1, int(item.count, 1));
      if (!silent) emit(ctx, 'invUpdate', { ...existing });
      save(ctx);
      return existing;
    }
  }
  if (actor.inventory.length >= MAX_STACKS) return null;
  actor.inventory.push(item);
  if (!silent) emit(ctx, 'invAdd', { ...item });
  save(ctx);
  return item;
}

export function removeItemCount(ctx, actor, objId, count, opts = {}) {
  if (!actor || !Array.isArray(actor.inventory)) return 0;
  const want = count === undefined || count === null ? Infinity : Math.max(0, int(count, 0));
  if (want <= 0) return 0;
  const idx = actor.inventory.findIndex((it) => it && it.id === objId);
  if (idx < 0) return 0;
  const item = actor.inventory[idx];
  const equipped = isEquipped(item);
  if (equipped && !(opts && opts.allowEquipped)) return 0;
  const have = Math.max(1, int(item.count, 1));
  const take = Math.min(have, want);
  if (take >= have) {
    if (equipped) unequipOnRemove(ctx, actor, item);
    actor.inventory.splice(idx, 1);
    emit(ctx, 'invDel', item.id);
  } else {
    item.count = have - take;
    emit(ctx, 'invUpdate', { ...item });
  }
  save(ctx);
  return take;
}

function unequipOnRemove(ctx, actor, item) {
  item.name = stripEquipSuffix(item.name);
  const eq = actor.equipment;
  if (eq && typeof eq === 'object') {
    for (const slot of Object.keys(eq)) {
      if (eq[slot] === item.id) delete eq[slot];
    }
  }
  recalcActor(ctx, actor);
  emit(ctx, 'visual', { id: actor.id, weapon: actor.weapon || 0 });
  emit(ctx, 'stats', { ac: actor.ac });
}

export function recalcActor(ctx, actor) {
  if (!actor) return { ac: 0, weapon: 0 };
  const eq = actor.equipment && typeof actor.equipment === 'object' ? actor.equipment : (actor.equipment = {});
  const inv = Array.isArray(actor.inventory) ? actor.inventory : [];
  let ac = Number.isFinite(Number(actor.baseAc)) ? int(actor.baseAc, 10) : 10;
  let weapon = 0;
  for (const slot of Object.keys(eq)) {
    const id = eq[slot];
    const item = inv.find((it) => it && it.id === id);
    if (!item) {
      delete eq[slot];
      continue;
    }
    const tpl = itemTemplateOf(ctx, item);
    if (!tpl) continue;
    if (tpl.k === 'a') ac += int(tpl.ac, 0);
    if (tpl.k === 'w' && slot === 'wpn') weapon = int(tpl.ig, 0) && WEAPON_VISUAL_BY_TYPE[tpl.type] ? WEAPON_VISUAL_BY_TYPE[tpl.type] : 0;
  }
  actor.ac = ac;
  actor.weapon = weapon;
  return { ac, weapon };
}

export function equipToggle(ctx, actor, objId) {
  if (!actor || !Array.isArray(actor.inventory)) return false;
  const item = actor.inventory.find((it) => it && it.id === objId);
  if (!item) return false;
  const tpl = itemTemplateOf(ctx, item);
  const { slot } = slotOfTemplate(tpl);
  if (!tpl || !slot) return false;
  if (!actor.equipment || typeof actor.equipment !== 'object') actor.equipment = {};
  const affected = [];
  if (isEquipped(item) && actor.equipment[slot] === item.id) {
    item.name = stripEquipSuffix(item.name);
    delete actor.equipment[slot];
    affected.push(item);
  } else {
    const prevId = actor.equipment[slot];
    if (prevId !== undefined && prevId !== null) {
      const prev = actor.inventory.find((it) => it && it.id === prevId);
      if (prev) {
        prev.name = stripEquipSuffix(prev.name);
        affected.push(prev);
      }
    }
    // Strip a stale suffix from any other item in the same slot.
    for (const other of actor.inventory) {
      if (!other || other.id === item.id || other === item) continue;
      if (isEquipped(other)) {
        const otpl = itemTemplateOf(ctx, other);
        const oslot = slotOfTemplate(otpl).slot;
        if (oslot === slot) {
          other.name = stripEquipSuffix(other.name);
          if (!affected.includes(other)) affected.push(other);
        }
      }
    }
    item.name = addEquipSuffix(item.name);
    actor.equipment[slot] = item.id;
    if (!affected.includes(item)) affected.push(item);
  }
  recalcActor(ctx, actor);
  for (const it of affected) emit(ctx, 'invUpdate', { ...it });
  emit(ctx, 'visual', { id: actor.id, weapon: actor.weapon || 0 });
  emit(ctx, 'stats', { ac: actor.ac });
  save(ctx);
  return true;
}

/* ------------------------------------------------------------------ */
/* item use                                                            */
/* ------------------------------------------------------------------ */

function healHp(ctx, actor, amount) {
  const maxHp = Math.max(1, int(actor.maxHp, 1));
  const before = Math.max(0, int(actor.hp, 0));
  actor.hp = Math.min(maxHp, before + Math.max(1, int(amount, 1)));
  emit(ctx, 'hp', { hp: actor.hp, maxHp });
  emit(ctx, 'hpMeter', { id: actor.id, ratio: Math.round((actor.hp / maxHp) * 100) });
  return actor.hp - before;
}

function healMp(ctx, actor, amount) {
  const maxMp = Math.max(0, int(actor.maxMp, 0));
  const before = Math.max(0, int(actor.mp, 0));
  actor.mp = Math.min(maxMp, before + Math.max(1, int(amount, 1)));
  emit(ctx, 'mp', { mp: actor.mp, maxMp });
  return actor.mp - before;
}

export function useItem(ctx, actor, objId) {
  if (!actor || !Array.isArray(actor.inventory)) return { used: false, kind: 'invalid' };
  const idx = actor.inventory.findIndex((it) => it && it.id === objId);
  if (idx < 0) return { used: false, kind: 'missing' };
  const item = actor.inventory[idx];
  const tpl = itemTemplateOf(ctx, item);
  const tplId = tpl && Number.isFinite(tpl.id) ? tpl.id : 0;
  const { slot } = slotOfTemplate(tpl);
  if (slot) {
    const ok = equipToggle(ctx, actor, objId);
    return { used: ok, kind: 'equip' };
  }
  const now = Date.now();
  let consumed = false;
  let kind = 'other';
  if (HP_POTIONS.has(tplId)) {
    kind = 'hp';
    const level = Math.max(1, int(actor.level, 1));
    const base = HP_POTIONS.get(tplId);
    const amount = Math.round(base * (1 + (level - 1) * 0.04));
    healHp(ctx, actor, amount);
    consumed = true;
  } else if (MP_POTIONS.has(tplId)) {
    kind = 'mp';
    const level = Math.max(1, int(actor.level, 1));
    const base = MP_POTIONS.get(tplId);
    const amount = Math.round(base * (1 + (level - 1) * 0.04));
    healMp(ctx, actor, amount);
    consumed = true;
  } else if (tplId === 40013) {
    kind = 'haste';
    if (!actor.buffs || typeof actor.buffs !== 'object') actor.buffs = {};
    actor.buffs.haste = now + 600000;
    emit(ctx, 'haste', { id: actor.id, type: 1 });
    consumed = true;
  } else if (tplId === 40014) {
    kind = 'brave';
    if (!actor.buffs || typeof actor.buffs !== 'object') actor.buffs = {};
    actor.buffs.brave = now + 600000;
    emit(ctx, 'brave', { id: actor.id, type: 1 });
    consumed = true;
  } else if (tplId === 40088) {
    kind = 'poly';
    actor.poly = { gfx: 18, weapon: 0 };
    emit(ctx, 'poly', { id: actor.id, gfx: 18, weapon: 0 });
    consumed = true;
  } else {
    return { used: false, kind: 'unknown' };
  }
  if (consumed) {
    if (int(item.count, 1) > 1) {
      item.count = int(item.count, 1) - 1;
      emit(ctx, 'invUpdate', { ...item });
    } else {
      actor.inventory.splice(idx, 1);
      emit(ctx, 'invDel', item.id);
    }
    save(ctx);
  }
  return { used: consumed, kind };
}

export function dropItem(ctx, actor, objId, count, x, y) {
  if (!actor || !Array.isArray(actor.inventory)) return null;
  const item = actor.inventory.find((it) => it && it.id === objId);
  if (!item || isEquipped(item)) return null;
  const have = Math.max(1, int(item.count, 1));
  const take = Math.min(have, Math.max(1, count === undefined || count === null ? have : int(count, 1)));
  const removed = removeItemCount(ctx, actor, objId, take, { allowEquipped: false });
  if (removed <= 0) return null;
  const dec = decomposeName(item.name);
  const name = `${dec.attr.length ? dec.attrKey + ' ' : ''}${dec.en > 0 ? '+' + dec.en + ' ' : ''}${dec.base}`;
  return {
    name,
    count: removed,
    bless: item.bless || 0,
    attrKey: dec.attrKey,
    gfx: item.gfx || 0,
    removed,
  };
}

/* ------------------------------------------------------------------ */
/* enhancement                                                         */
/* ------------------------------------------------------------------ */

export function enhanceBatch(ctx, actor, kind, targetObjId, scrollIds) {
  const result = { ok: false, fail: false, en0: 0, en1: 0 };
  if (!actor || !Array.isArray(actor.inventory)) return result;
  const target = actor.inventory.find((it) => it && it.id === targetObjId);
  const targetTpl = itemTemplateOf(ctx, target);
  if (!target || !targetTpl || (targetTpl.k !== 'w' && targetTpl.k !== 'a')) return result;
  const scrollList = (Array.isArray(scrollIds) ? scrollIds : [scrollIds])
    .map((id) => actor.inventory.find((it) => it && it.id === id))
    .filter(Boolean);
  if (!scrollList.length) return result;

  const dec = decomposeName(target.name);
  const en0 = dec.en;
  const baseName = dec.base;
  // Scroll bless: 1 = blessed, 2 = cursed, else normal.
  const scrollBless = int(scrollList[0].bless, 0);
  const blessed = scrollBless === 1;
  const cursed = scrollBless === 2;

  // Consume the scrolls first.
  for (const scroll of scrollList) {
    const i = actor.inventory.indexOf(scroll);
    if (i < 0) continue;
    if (int(scroll.count, 1) > 1) {
      scroll.count = int(scroll.count, 1) - 1;
      emit(ctx, 'invUpdate', { ...scroll });
    } else {
      actor.inventory.splice(i, 1);
      emit(ctx, 'invDel', scroll.id);
    }
  }

  const roll = rngOf(ctx);
  let success;
  if (blessed) success = roll < 0.85;
  else if (cursed) success = roll < 0.25;
  else success = roll < 0.6;

  let en1 = en0;
  let fail = false;
  let destroyed = false;
  if (success) {
    en1 = en0 + 1;
    target.name = composeName(baseName, en1, dec.attrKey) + (isEquipped(target) ? EQUIP_SUFFIX : '');
    emit(ctx, 'invUpdate', { ...target });
    result.ok = true;
  } else {
    fail = true;
    if (cursed) {
      en1 = Math.max(0, en0 - 1);
      target.name = composeName(baseName, en1, dec.attrKey) + (isEquipped(target) ? EQUIP_SUFFIX : '');
      emit(ctx, 'invUpdate', { ...target });
    } else if (blessed) {
      en1 = en0;
      // Blessed scroll protects the item on failure.
    } else {
      destroyed = true;
      const equipped = isEquipped(target);
      const ti = actor.inventory.indexOf(target);
      if (ti >= 0) actor.inventory.splice(ti, 1);
      if (equipped) {
        const eq = actor.equipment || {};
        for (const slot of Object.keys(eq)) if (eq[slot] === target.id) delete eq[slot];
        recalcActor(ctx, actor);
        emit(ctx, 'visual', { id: actor.id, weapon: actor.weapon || 0 });
        emit(ctx, 'stats', { ac: actor.ac });
      }
      emit(ctx, 'invDel', target.id);
    }
    result.fail = true;
  }
  result.en0 = en0;
  result.en1 = en1;
  result.destroyed = destroyed;

  emit(ctx, 'enhBroadcast', {
    name: actor.name || '',
    code: baseName,
    itemName: baseName,
    fail,
    en0,
    en1,
    bless: scrollBless,
    safe: blessed,
    icon: int(targetTpl.ig, 0),
  });
  save(ctx);
  return result;
}

/* ------------------------------------------------------------------ */
/* shops                                                               */
/* ------------------------------------------------------------------ */

export function shopBuyList(ctx, npcKey, actor) {
  const t = tablesOf(ctx);
  const items = t.items || {};
  const names = t.names || {};
  const out = [];
  let order = 0;
  for (const entry of SHOP_CATALOG) {
    const tpl = items[entry.key];
    if (!tpl) continue;
    out.push({
      name: entry.key,
      gfx: int(tpl.ig, 0),
      price: Math.max(1, Math.round(entry.price * (1 + 0))),
      order: order++,
    });
  }
  return out;
}

function sellPriceOf(ctx, item) {
  const tpl = itemTemplateOf(ctx, item);
  let base = 5;
  if (tpl) {
    if (Number.isFinite(Number(tpl.w))) base = Math.max(5, Math.round(Number(tpl.w) / 20));
    else if (Number.isFinite(Number(tpl.id))) base = Math.max(5, int(tpl.id, 1) * 5);
  }
  const dec = decomposeName(item.name);
  base *= 1 + dec.en * 0.5;
  return Math.max(1, Math.round(base));
}

export function shopSellList(ctx, npcKey, actor) {
  const inv = actor && Array.isArray(actor.inventory) ? actor.inventory : [];
  const out = [];
  for (const item of inv) {
    if (!item || isEquipped(item)) continue;
    out.push({ id: item.id, price: sellPriceOf(ctx, item) });
  }
  return out;
}

export function buyItems(ctx, actor, npcKey, pairs) {
  if (!actor) return { ok: false, spent: 0 };
  const list = shopBuyList(ctx, npcKey, actor);
  const byOrder = new Map(list.map((e) => [e.order, e]));
  const requests = [];
  let total = 0;
  for (const pair of Array.isArray(pairs) ? pairs : []) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const order = int(pair[0], -1);
    const qty = Math.max(1, int(pair[1], 0));
    const entry = byOrder.get(order);
    if (!entry) continue;
    requests.push({ entry, qty });
    total += entry.price * qty;
  }
  if (!requests.length) return { ok: false, spent: 0 };
  const gold = Math.max(0, int(actor.gold, 0));
  if (total > gold) {
    emit(ctx, 'stats', { gold, ...statsPayload(actor) });
    return { ok: false, spent: 0 };
  }
  // Ensure the bag has room before charging gold.
  const inv = Array.isArray(actor.inventory) ? actor.inventory : (actor.inventory = []);
  let neededStacks = 0;
  for (const { entry, qty } of requests) {
    const existing = inv.some((it) => it && it.name === entry.name);
    if (!existing) neededStacks += 1;
    void qty;
  }
  if (inv.length + neededStacks > MAX_STACKS) return { ok: false, spent: 0 };
  actor.gold = gold - total;
  for (const { entry, qty } of requests) {
    addItem(ctx, actor, { key: entry.name, count: qty, bless: 0 });
  }
  emit(ctx, 'stats', { ...statsPayload(actor), gold: actor.gold });
  save(ctx);
  return { ok: true, spent: total };
}

export function sellItems(ctx, actor, pairs) {
  if (!actor || !Array.isArray(actor.inventory)) return { ok: false, earned: 0 };
  const prices = new Map(shopSellList(ctx, '', actor).map((e) => [e.id, e.price]));
  let earned = 0;
  let soldAny = false;
  for (const pair of Array.isArray(pairs) ? pairs : []) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const id = int(pair[0], -1);
    const qty = Math.max(1, int(pair[1], 0));
    const item = actor.inventory.find((it) => it && it.id === id);
    if (!item || isEquipped(item)) continue;
    const price = prices.has(id) ? prices.get(id) : sellPriceOf(ctx, item);
    const removed = removeItemCount(ctx, actor, id, qty, { allowEquipped: false });
    if (removed > 0) {
      earned += price * removed;
      soldAny = true;
    }
  }
  if (!soldAny) return { ok: false, earned: 0 };
  actor.gold = Math.max(0, int(actor.gold, 0)) + earned;
  emit(ctx, 'stats', { ...statsPayload(actor), gold: actor.gold });
  save(ctx);
  return { ok: true, earned };
}

export default {
  invIdsPayload,
  makeItem,
  addItem,
  removeItemCount,
  equipToggle,
  useItem,
  dropItem,
  enhanceBatch,
  shopBuyList,
  shopSellList,
  buyItems,
  sellItems,
  statsPayload,
};
