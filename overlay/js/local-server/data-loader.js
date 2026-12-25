// Loads the game data tables used by the local single-player server.
// All files are the mirror's existing static JSON under /data/.

export const REQUIRED_TABLES = [
  'items',
  'drops',
  'skills',
  'mobs',
  'bosses',
  'portals',
  'teleports',
  'shopbuy',
  'shopsell',
  'npcmake',
  'mapnames',
  'sprwalk',
  'spratk',
];

export const OPTIONAL_TABLES = [
  'names',
  'npcsay',
  'npcfn',
  'npccards',
  'polys',
  'armorsets',
  'skill-learn',
  'spellwhere',
  'spract',
];

export function createDataLoader({ base = '/data/', fetchImpl } = {}) {
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const cache = new Map();

  function urlFor(name) {
    const clean = String(name).replace(/\.json$/i, '');
    return `${base}${clean}.json`;
  }

  async function fetchTable(name) {
    const key = String(name).replace(/\.json$/i, '');
    if (cache.has(key)) return cache.get(key);
    let result;
    try {
      const response = await doFetch(urlFor(key), { cache: 'force-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      result = await response.json();
    } catch (error) {
      // Optional tables must not abort boot.
      if (!REQUIRED_TABLES.includes(key)) {
        result = null;
      } else {
        throw new Error(`無法載入 ${urlFor(key)}：${error.message}`);
      }
    }
    cache.set(key, result);
    return result;
  }

  async function loadAll() {
    // Required tables reject on failure; optional tables resolve to null.
    const tableNames = [...REQUIRED_TABLES, ...OPTIONAL_TABLES];
    const entries = await Promise.all(
      tableNames.map(async (name) => [name, await fetchTable(name)])
    );
    const data = Object.fromEntries(entries);
    return optimizeIndexes(data);
  }

  async function loadOptional(name) {
    return fetchTable(name);
  }

  return { fetchTable, loadAll, loadOptional, cache };
}

export function optimizeIndexes(raw) {
  const data = { ...raw };
  const items = data.items || {};
  const drops = data.drops || {};
  const mobs = data.mobs || {};
  const bosses = data.bosses || {};
  const portals = data.portals || {};
  const teleports = Array.isArray(data.teleports) ? data.teleports : [];
  const shopBuy = data.shopbuy || {};
  const shopSell = data.shopsell || {};
  const npcMake = data.npcmake || {};
  const mapNames = data.mapnames || {};
  const skills = Array.isArray(data.skills) ? data.skills : [];

  // Optional tables stay identical to the raw tables when present; a missing
  // or failed table is exposed as null so callers can feature-detect safely.
  const names = data.names ?? null;
  const npcsay = data.npcsay ?? null;
  const npcfn = data.npcfn ?? null;
  const npccards = data.npccards ?? null;
  const polys = data.polys ?? null;
  const armorsets = data.armorsets ?? null;
  const skillLearn = data['skill-learn'] ?? null;
  const spellwhere = data.spellwhere ?? null;
  const spract = data.spract ?? null;

  // items.json mixes `$token` keys (resolved through names.json by look.js)
  // and direct CJK item-name keys (named gear overrides). Build lookups by
  // item template id while keeping the original key for wire messages.
  const itemById = new Map();
  const itemKeysById = new Map();
  for (const [key, tpl] of Object.entries(items)) {
    if (!tpl || typeof tpl !== 'object' || !Number.isInteger(tpl.id)) continue;
    if (!itemKeysById.has(tpl.id)) itemKeysById.set(tpl.id, []);
    itemKeysById.get(tpl.id).push(key);
    // Prefer a direct named key when one exists (e.g. named weapons).
    if (!itemById.has(tpl.id) || !key.startsWith('$')) {
      if (!itemById.get(tpl.id) || !itemById.get(tpl.id).key.startsWith('$') || !key.startsWith('$')) {
        itemById.set(tpl.id, { key, tpl });
      }
    }
  }

  const skillsBySid = new Map();
  for (const skill of skills) {
    if (skill && Number.isInteger(skill.sid)) skillsBySid.set(skill.sid, skill);
  }

  // Teleport lookup keyed by numeric teleport id (e.g. 151 -> 肯特村莊).
  const teleportsById = new Map();
  for (const tp of teleports) {
    if (!tp || typeof tp !== 'object') continue;
    if (tp.id === null || tp.id === undefined || tp.id === '') continue;
    const id = Number(tp.id);
    if (Number.isFinite(id)) teleportsById.set(id, tp);
  }

  // Deterministic reachable map set: maps with portals, teleports, drop maps,
  // boss tables or named maps (excluding purely negative/placeholder keys).
  const reachable = new Set();
  const addMap = (value) => {
    const id = Number(value);
    if (Number.isInteger(id) && id >= 0) reachable.add(id);
  };
  for (const id of Object.keys(portals)) addMap(id);
  for (const tp of teleports) addMap(tp && tp.map);
  for (const id of Object.keys(drops.maps || {})) addMap(id);
  for (const id of Object.keys(bosses || {})) addMap(id);
  for (const id of Object.keys(mapNames)) {
    if (/^\d+$/.test(id) && mapNames[id]) addMap(id);
  }

  return {
    ...data,
    indexes: {
      items,
      itemById,
      itemKeysById,
      skills,
      skillsBySid,
      mobs,
      bosses,
      drops,
      dropMobs: drops.mobs || {},
      dropMaps: drops.maps || {},
      dropBoss: drops.boss || {},
      dropPoints: drops.pts || {},
      portals,
      teleports,
      teleportsById,
      shopBuy,
      shopSell,
      npcMake,
      mapNames,
      reachableMaps: [...reachable].sort((a, b) => a - b),
      names,
      npcsay,
      npcfn,
      npccards,
      polys,
      armorsets,
      skillLearn,
      'skill-learn': skillLearn,
      spellwhere,
      spract,
    },
  };
}
