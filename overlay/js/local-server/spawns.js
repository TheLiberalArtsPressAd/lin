// Deterministic spawn / NPC / portal helpers for the local single-player server.
//
// Pure ES module: no DOM, no globals, no imports. Every function tolerates
// partially-loaded tables and never throws on missing optional tables.

const FALLBACK_MOB_GFX = 6;
const DEFAULT_CENTER = Object.freeze({ x: 32583, y: 32924 });
const SPAWN_RADIUS_MIN = 5;
const SPAWN_RADIUS_MAX = 16;
const NPC_RADIUS_MIN = 3;
const NPC_RADIUS_MAX = 10;
const LEVEL_BAND = 5;
const MIN_SPAWNS = 8;
const DEFAULT_SPAWNS = 12;
const MAX_SPAWNS = 14;
const DEFAULT_NPCS = 12;
const MAX_NPCS = 20;
const NPC_OBJ_BASE = 900000;

/* ------------------------------------------------------------------ */
/* small utilities                                                     */
/* ------------------------------------------------------------------ */

function toInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(object, key) {
  return isPlainObject(object) && Object.prototype.hasOwnProperty.call(object, key);
}

function compareKeys(a, b) {
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

// FNV-1a 32-bit string hash -> uint32 seed.
function hashSeed(text) {
  const str = String(text);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Mulberry32 PRNG: tiny, fast, deterministic across engines.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, rnd) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function readCenter(center, fallback = DEFAULT_CENTER) {
  let x;
  let y;
  if (Array.isArray(center)) {
    x = center[0];
    y = center[1];
  } else if (center && typeof center === 'object') {
    x = center.x;
    y = center.y;
  }
  x = Number(x);
  y = Number(y);
  return {
    x: Math.round(Number.isFinite(x) ? x : fallback.x),
    y: Math.round(Number.isFinite(y) ? y : fallback.y),
  };
}

// Pick a deterministic integer tile offset (dx, dy) around the origin whose
// Euclidean distance is within [minR, maxR], never (0, 0), and unique among
// the offsets already placed in `used` (a Set of "dx,dy" strings).
function pickOffset(rnd, minR, maxR, used) {
  const min2 = minR * minR;
  const max2 = maxR * maxR;
  for (let attempt = 0; attempt < 96; attempt++) {
    const angle = rnd() * Math.PI * 2;
    const radius = minR + 0.25 + rnd() * Math.max(0, maxR - minR - 0.25);
    const dx = Math.round(Math.cos(angle) * radius);
    const dy = Math.round(Math.sin(angle) * radius);
    if (dx === 0 && dy === 0) continue;
    const d2 = dx * dx + dy * dy;
    if (d2 < min2 || d2 > max2) continue;
    if (Math.abs(dx) > maxR || Math.abs(dy) > maxR) continue;
    const key = dx + ',' + dy;
    if (used.has(key)) continue;
    used.add(key);
    return { dx, dy };
  }
  // Deterministic scan fallback (only reached on extreme PRNG runs).
  const candidates = [];
  for (let dx = -maxR; dx <= maxR; dx++) {
    for (let dy = -maxR; dy <= maxR; dy++) {
      if (!dx && !dy) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 < min2 || d2 > max2) continue;
      if (used.has(dx + ',' + dy)) continue;
      candidates.push([dx, dy]);
    }
  }
  if (candidates.length) {
    const chosen = candidates[Math.floor(rnd() * candidates.length) % candidates.length];
    used.add(chosen[0] + ',' + chosen[1]);
    return { dx: chosen[0], dy: chosen[1] };
  }
  // Last resort: walk outward on square rings so callers always get a tile.
  for (let ring = maxR + 1; ring <= maxR + 64; ring++) {
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const key = dx + ',' + dy;
        if (used.has(key)) continue;
        used.add(key);
        return { dx, dy };
      }
    }
  }
  return { dx: maxR + 1, dy: 0 };
}

/* ------------------------------------------------------------------ */
/* table resolution                                                    */
/* ------------------------------------------------------------------ */

// Gather named tables from whichever shape the caller passed: data may be the
// full data object, ctx, or ctx.indexes; tables may be ctx.tables or data.
function resolveView(data, tables) {
  const sources = [tables, data, isPlainObject(data) && data.tables, isPlainObject(tables) && tables.tables].filter(
    (s) => s && typeof s === 'object'
  );
  const pick = (key) => {
    for (const src of sources) {
      if (own(src, key) && src[key] != null) return src[key];
    }
    return null;
  };
  return {
    names: pick('names'),
    mobs: pick('mobs'),
    npcfn: pick('npcfn'),
    npccards: pick('npccards'),
  };
}

function resolveDropTables(data, tables) {
  const sources = [
    isPlainObject(data) && data.indexes,
    isPlainObject(tables) && tables.indexes,
    isPlainObject(data) && data.tables && data.tables.indexes,
    isPlainObject(tables) && tables.tables && tables.tables.indexes,
    data,
    tables,
  ].filter((s) => s && typeof s === 'object');

  let dropMaps = null;
  let dropMobs = null;
  for (const src of sources) {
    if (!dropMaps && own(src, 'dropMaps') && isPlainObject(src.dropMaps)) dropMaps = src.dropMaps;
    if (!dropMobs && own(src, 'dropMobs') && isPlainObject(src.dropMobs)) dropMobs = src.dropMobs;
  }
  if (!dropMaps) {
    for (const src of sources) {
      if (own(src, 'drops') && isPlainObject(src.drops) && isPlainObject(src.drops.maps)) {
        dropMaps = src.drops.maps;
        break;
      }
    }
  }
  if (!dropMobs) {
    for (const src of sources) {
      if (own(src, 'drops') && isPlainObject(src.drops) && isPlainObject(src.drops.mobs)) {
        dropMobs = src.drops.mobs;
        break;
      }
    }
  }
  return { dropMaps: dropMaps || {}, dropMobs: dropMobs || {} };
}

/* ------------------------------------------------------------------ */
/* mob name -> gfx token                                               */
/* ------------------------------------------------------------------ */

// Extract the sprite gfx number from a names.json key. Composite keys look
// like "$1242 $925" (modifier + base mob); the last $N token is the sprite.
function gfxFromToken(token) {
  const str = String(token == null ? '' : token);
  let gfx = null;
  const re = /\$(\d+)/g;
  let match;
  while ((match = re.exec(str)) !== null) {
    const n = Number(match[1]);
    if (Number.isInteger(n) && n > 0) gfx = n;
  }
  if (gfx == null) {
    const bare = /(\d+)/.exec(str);
    if (bare) {
      const n = Number(bare[1]);
      if (Number.isInteger(n) && n > 0) gfx = n;
    }
  }
  return gfx;
}

// Reverse lookup CJK mob name -> { token, gfx } using tables.names.
// When several name tokens share the same CJK name, prefer the first token
// listed in tables.mobs (the client's real mob sprite table), else the first
// token in names.json order. Deterministic fallback is gfx 6 / "$6".
function resolveMobIdentity(name, tables) {
  const fallback = { token: '$' + FALLBACK_MOB_GFX, gfx: FALLBACK_MOB_GFX };
  if (typeof name !== 'string') return fallback;
  const wanted = name.trim();
  if (!wanted) return fallback;
  const names = (tables && (tables.names || (tables.tables && tables.tables.names))) || null;
  if (!isPlainObject(names)) return fallback;
  const mobs = (tables && (tables.mobs || (tables.tables && tables.tables.mobs))) || null;
  const hasMobs = isPlainObject(mobs);
  let first = null;
  let known = null;
  for (const token of Object.keys(names)) {
    const value = names[token];
    if (typeof value !== 'string' || value.trim() !== wanted) continue;
    const gfx = gfxFromToken(token);
    if (gfx == null) continue;
    if (!first) first = { token, gfx };
    if (hasMobs && own(mobs, token)) {
      known = { token, gfx };
      break;
    }
  }
  return known || first || fallback;
}

/**
 * Resolve a CJK mob name to its integer gfx token via the reverse names map.
 * @param {string} name
 * @param {object} tables data/tables object with `.names` (and optionally `.mobs`)
 * @returns {number} gfx token (deterministic fallback 6 when missing)
 */
export function resolveMobGfx(name, tables) {
  return resolveMobIdentity(name, tables).gfx;
}

/* ------------------------------------------------------------------ */
/* spawn points                                                        */
/* ------------------------------------------------------------------ */

function normalizeDropPool(pool) {
  const withLv = pool.map((entry, idx) => {
    const def = entry.def;
    const lv = Math.max(1, toInt(def && def.lv, 1));
    const numId = Number(entry.id);
    return {
      id: Number.isFinite(numId) ? numId : idx + 1,
      def,
      lv,
    };
  });
  withLv.sort((a, b) => a.lv - b.lv || a.id - b.id);
  if (!withLv.length) return [];
  const minLv = withLv[0].lv;
  // Only the weakest level band (within +5 of the map's lowest mob) is used
  // so low-level maps never park bosses / high-level entries next to spawn.
  return withLv.filter((entry) => entry.lv <= minLv + LEVEL_BAND);
}

/**
 * Build deterministic mob spawn points around `center` for a map.
 *
 * @param {{ mapId?: number|string, center?: {x:number,y:number}, data?: object, tables?: object, count?: number }} args
 * @returns {Array<{defId:number, def:object, token:string, gfx:number, name:string, x:number, y:number, hp:number, maxHp:number, lv:number, ac:number, mr:number, exp:number, speed:number, heading:number}>}
 */
export function buildSpawnPoints({ mapId, center, data, tables, count } = {}) {
  const view = resolveView(data, tables);
  const { dropMaps, dropMobs } = resolveDropTables(data, tables);
  const mapKey = mapId == null ? '0' : String(mapId);
  const rnd = mulberry32(hashSeed('linweb-spawns:' + mapKey));

  // 1. Candidate pool: spawn ids listed in indexes.dropMaps[mapId].
  let pool = [];
  const mapIds = own(dropMaps, mapKey) ? dropMaps[mapKey] : null;
  if (Array.isArray(mapIds)) {
    const seen = new Set();
    for (const rawId of mapIds) {
      const id = Number(rawId);
      if (!Number.isFinite(id) || seen.has(id)) continue;
      const def = own(dropMobs, rawId) ? dropMobs[rawId] : own(dropMobs, String(id)) ? dropMobs[String(id)] : null;
      if (!def || typeof def !== 'object') continue;
      seen.add(id);
      pool.push({ id, def });
    }
  }

  // 2. Fallback: no map entry -> deterministic set from indexes.dropMobs,
  //    seeded by mapId (same weakest-level band so low-level maps stay fair).
  if (!pool.length) {
    const keys = Object.keys(dropMobs)
      .filter((key) => dropMobs[key] && typeof dropMobs[key] === 'object')
      .sort((a, b) => {
        const na = Number(a);
        const nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
        return compareKeys(a, b);
      });
    pool = keys.map((key, idx) => {
      const numId = Number(key);
      return { id: Number.isFinite(numId) ? numId : idx + 1, def: dropMobs[key] };
    });
  }
  if (!pool.length) return [];

  // 3. Prefer the map's weaker mobs (lowest level band) so bosses / map-wide
  //    high-level entries are not parked next to the player's spawn tile.
  const band = normalizeDropPool(pool);
  if (!band.length) return [];

  // 4. How many points.
  const requested = Number(count);
  const hasRequested = count !== undefined && count !== null && Number.isFinite(requested) && requested > 0;
  let target;
  if (hasRequested) {
    target = Math.max(1, Math.min(MAX_SPAWNS, Math.floor(requested)));
  } else if (band.length >= MIN_SPAWNS) {
    target = Math.min(DEFAULT_SPAWNS, band.length);
  } else {
    target = MIN_SPAWNS;
  }

  const order = shuffle(band, rnd);
  const rawIds = new Set(order.map((entry) => entry.id));
  const usedDefIds = new Set();
  const occurrences = new Map();
  const usedOffsets = new Set();
  const c = readCenter(center, DEFAULT_CENTER);
  const nameView = { names: view.names, mobs: view.mobs };
  const points = [];

  for (let i = 0; i < target; i++) {
    const pick = order[i % order.length];
    const def = pick.def;

    // defId is unique per returned point: keep the real spawn id the first
    // time, derive a numeric variant for repeated spawns of the same mob.
    const baseId = pick.id;
    const seenCount = occurrences.get(baseId) || 0;
    occurrences.set(baseId, seenCount + 1);
    let defId = baseId;
    if (seenCount > 0 || usedDefIds.has(defId)) {
      let bump = Math.max(1, seenCount);
      let synth = baseId * 100 + bump;
      while (usedDefIds.has(synth) || rawIds.has(synth)) {
        bump++;
        synth = baseId * 100 + bump;
      }
      defId = synth;
    }
    usedDefIds.add(defId);

    const offset = pickOffset(rnd, SPAWN_RADIUS_MIN, SPAWN_RADIUS_MAX, usedOffsets);
    const ident = resolveMobIdentity(def.n, nameView);
    const maxHp = Math.max(1, toInt(def.hp, 1));

    points.push({
      defId,
      def,
      token: ident.token,
      gfx: ident.gfx,
      name: typeof def.n === 'string' ? def.n : String(def.n == null ? '' : def.n),
      x: c.x + offset.dx,
      y: c.y + offset.dy,
      hp: maxHp,
      maxHp,
      lv: Math.max(1, toInt(def.lv, 1)),
      ac: toInt(def.ac, 0),
      mr: toInt(def.mr, 0),
      exp: Math.max(0, toInt(def.exp, 0)),
      speed: 160 + Math.floor(rnd() * 81), // 160..240
      heading: Math.floor(rnd() * 8) % 8, // 0..7
    });
  }

  return points;
}

/* ------------------------------------------------------------------ */
/* NPC spawns (map 0 town only)                                        */
/* ------------------------------------------------------------------ */

function parseNpcEntry(key, fn, names, cards) {
  if (typeof key !== 'string' || !fn || typeof fn !== 'object') return null;
  const bar = key.indexOf('|');
  if (bar <= 0 || bar >= key.length - 1) return null;
  const nameToken = key.slice(0, bar);
  const gfxRaw = key.slice(bar + 1).trim();
  if (!own(names, nameToken)) return null;
  const name = names[nameToken];
  if (typeof name !== 'string' || !name.trim()) return null;
  const gfxMatch = /^(\d+)/.exec(gfxRaw);
  if (!gfxMatch) return null;
  const gfx = Number(gfxMatch[1]);
  if (!Number.isInteger(gfx) || gfx < 0) return null;
  const hasTele = Array.isArray(fn.tele) && fn.tele.length > 0;
  const shop = isPlainObject(fn.shop)
    ? { buy: fn.shop.buy === true, sell: fn.shop.sell === true }
    : null;
  if (!hasTele && !shop) return null;
  const title = own(cards, key) && typeof cards[key] === 'string' ? cards[key] : '';
  return {
    key,
    nameToken,
    name: name.trim(),
    gfx,
    title,
    teleCount: hasTele ? fn.tele.length : 0,
    shopScore: shop ? (shop.buy ? 1 : 0) + (shop.sell ? 1 : 0) : 0,
    hasTele,
    hasShop: !!shop,
    fn,
  };
}

// Add up to `want` candidates from a sorted pool. Duplicate keys/names are
// never added; when `allowGfxRepeat` is false, sprites are varied first and a
// second pass relaxes only the sprite constraint.
function pickNpcs(pool, want, chosen, allowGfxRepeat) {
  if (want <= 0) return 0;
  let added = 0;
  const blocked = (cand) => chosen.some((c) => c.key === cand.key || c.name === cand.name);
  if (!allowGfxRepeat) {
    for (const cand of pool) {
      if (added >= want) break;
      if (blocked(cand)) continue;
      if (chosen.some((c) => c.gfx === cand.gfx)) continue;
      chosen.push(cand);
      added++;
    }
  }
  if (added < want) {
    for (const cand of pool) {
      if (added >= want) break;
      if (blocked(cand)) continue;
      chosen.push(cand);
      added++;
    }
  }
  return added;
}

/**
 * Build deterministic town NPCs around `center` (map 0 only).
 *
 * @param {{ mapId?: number|string, center?: {x:number,y:number}, data?: object, tables?: object, count?: number }} args
 * @returns {Array<{objId:number, key:string, nameToken:string, name:string, gfx:number, title:string, x:number, y:number, fn:object}>}
 */
export function buildNpcSpawns({ mapId, center, data, tables, count } = {}) {
  // Only map 0 (說話之島村莊) has the town NPC set.
  let mapNum = NaN;
  if (typeof mapId === 'number') mapNum = mapId;
  else if (typeof mapId === 'string' && mapId.trim() !== '') mapNum = Number(mapId);
  if (mapNum !== 0) return [];

  const view = resolveView(data, tables);
  const npcfn = view.npcfn;
  const names = view.names;
  if (!isPlainObject(npcfn) || !isPlainObject(names)) return [];
  const cards = isPlainObject(view.npccards) ? view.npccards : {};

  // 1. Eligible NPCs: key "<nameToken>|<gfx>[ @variant]" with a resolvable name
  //    and either teleport list or shop function.
  const candidates = [];
  for (const key of Object.keys(npcfn).sort(compareKeys)) {
    const entry = parseNpcEntry(key, npcfn[key], names, cards);
    if (entry) candidates.push(entry);
  }
  if (!candidates.length) return [];

  // 2. Teleporters first (prefer the ones serving the most destinations, then
  //    by key), then shops (buy+sell first, then by key).
  const telePool = candidates
    .filter((c) => c.hasTele)
    .sort((a, b) => b.teleCount - a.teleCount || compareKeys(a.key, b.key));
  const shopPool = candidates
    .filter((c) => c.hasShop)
    .sort((a, b) => b.shopScore - a.shopScore || compareKeys(a.key, b.key));

  // 3. Target composition (~60% teleporters, rest shops).
  const requested = Number(count);
  const hasRequested = count !== undefined && count !== null && Number.isFinite(requested) && requested > 0;
  const target = hasRequested ? Math.max(1, Math.min(MAX_NPCS, Math.floor(requested))) : DEFAULT_NPCS;
  const teleTarget = Math.max(1, Math.round(target * 0.6));
  const shopTarget = Math.max(0, target - teleTarget);

  const chosen = [];
  pickNpcs(telePool, teleTarget, chosen, false);
  pickNpcs(shopPool, shopTarget, chosen, false);
  if (chosen.length < target) pickNpcs(telePool, target - chosen.length, chosen, true);
  if (chosen.length < target) pickNpcs(shopPool, target - chosen.length, chosen, true);

  // 4. Deterministic positions in a ring around the town start.
  const rnd = mulberry32(hashSeed('linweb-npcs:0'));
  const usedOffsets = new Set();
  const c = readCenter(center, DEFAULT_CENTER);
  const result = [];
  for (let i = 0; i < chosen.length; i++) {
    const cand = chosen[i];
    const offset = pickOffset(rnd, NPC_RADIUS_MIN, NPC_RADIUS_MAX, usedOffsets);
    result.push({
      objId: NPC_OBJ_BASE + i,
      key: cand.key,
      nameToken: cand.nameToken,
      name: cand.name,
      gfx: cand.gfx,
      title: cand.title,
      x: c.x + offset.dx,
      y: c.y + offset.dy,
      fn: cand.fn,
    });
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* portals                                                             */
/* ------------------------------------------------------------------ */

/**
 * Find the nearest portal entry on `mapId` within `radius` tiles (Chebyshev)
 * of (x, y). Returns the original portal object or null.
 *
 * @param {number|string} mapId
 * @param {number} x
 * @param {number} y
 * @param {object} tables data/ctx/indexes object exposing `.portals` or `.indexes.portals`
 * @param {number} [radius=2]
 * @returns {object|null}
 */
export function portalAt(mapId, x, y, tables, radius = 2) {
  if (tables == null || typeof tables !== 'object') return null;
  const portals =
    (isPlainObject(tables.indexes) && isPlainObject(tables.indexes.portals) && tables.indexes.portals) ||
    (isPlainObject(tables.portals) && tables.portals) ||
    (isPlainObject(tables.tables) && isPlainObject(tables.tables.portals) && tables.tables.portals) ||
    null;
  if (!portals) return null;
  const mapKey = String(mapId);
  const list = own(portals, mapKey) ? portals[mapKey] : null;
  if (!Array.isArray(list) || !list.length) return null;
  const px = Number(x);
  const py = Number(y);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  let r = radius == null ? 2 : Number(radius);
  if (!Number.isFinite(r)) r = 2;
  r = Math.max(0, Math.floor(r));

  let best = null;
  let bestDist = Infinity;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const ex = Number(entry.x);
    const ey = Number(entry.y);
    if (!Number.isFinite(ex) || !Number.isFinite(ey)) continue;
    const dist = Math.max(Math.abs(ex - px), Math.abs(ey - py));
    if (dist <= r && dist < bestDist) {
      best = entry;
      bestDist = dist;
    }
  }
  return best;
}
