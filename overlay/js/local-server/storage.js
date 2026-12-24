// Persistent single-player save storage.
//
// Uses localStorage when available (browser) and accepts any Map-like backend
// for tests. All writes are synchronous JSON snapshots; the engine saves after
// meaningful state changes and on pagehide/beforeunload.

export const SAVE_KEY = 'linweb_fast_save_v1';
export const SAVE_VERSION = 1;

export function defaultState() {
  return {
    version: SAVE_VERSION,
    account: '',
    characters: [],
    selectedId: null,
    settings: {
      sound: true,
      effects: true,
      autoKeepAlive: true,
      dprCap: 1,
    },
    updatedAt: 0,
  };
}

function toInteger(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

export function normalizeCharacter(raw = {}) {
  const char = raw && typeof raw === 'object' ? raw : {};
  const cls = toInteger(char.cls, 0);
  const gender = char.gender === 1 || char.gender === 'f' || char.gender === 'female' ? 1 : 0;
  const level = Math.max(1, toInteger(char.level, 1));
  const exp = Math.max(0, toInteger(char.exp, 0));
  const maxHp = Math.max(1, toInteger(char.maxHp, 25 + level * 4));
  const maxMp = Math.max(0, toInteger(char.maxMp, 10 + level * 2));
  const hp = Math.min(maxHp, Math.max(1, toInteger(char.hp, maxHp)));
  const mp = Math.min(maxMp, Math.max(0, toInteger(char.mp, maxMp)));
  return {
    id: String(char.id || ''),
    name: String(char.name || ''),
    cls,
    gender,
    level,
    exp,
    hp,
    mp,
    maxHp,
    maxMp,
    ac: toInteger(char.ac, 10),
    mr: toInteger(char.mr, 0),
    str: toInteger(char.str, 13),
    dex: toInteger(char.dex, 11),
    con: toInteger(char.con, 12),
    int: toInteger(char.int, 11),
    wis: toInteger(char.wis, 11),
    cha: toInteger(char.cha, 9),
    align: toInteger(char.align, 0),
    gold: Math.max(0, toInteger(char.gold, 1000)),
    map: Math.max(0, toInteger(char.map, 0)),
    x: toInteger(char.x, 32616),
    y: toInteger(char.y, 32971),
    heading: toInteger(char.heading, 0) & 7,
    inventory: Array.isArray(char.inventory) ? char.inventory : [],
    equipment: char.equipment && typeof char.equipment === 'object' ? char.equipment : {},
    skills: Array.isArray(char.skills) ? char.skills : [],
    bookmarks: Array.isArray(char.bookmarks) ? char.bookmarks : [],
    buffs: char.buffs && typeof char.buffs === 'object' ? char.buffs : {},
    auto: char.auto && typeof char.auto === 'object' ? char.auto : {
      enabled: false,
      targetMode: 'nearest',
      hpPotPct: 50,
      mpPotPct: 30,
      pickup: true,
      skill: 0,
    },
    autoState: char.autoState === 'running' ? 'running' : 'stopped',
    createdAt: toInteger(char.createdAt, 0),
    updatedAt: toInteger(char.updatedAt, 0),
  };
}

export function normalizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const characters = Array.isArray(raw.characters)
    ? raw.characters.map(normalizeCharacter).filter((c) => c.id && c.name)
    : [];
  let selectedId = raw.selectedId == null ? null : String(raw.selectedId);
  if (!selectedId || !characters.some((c) => c.id === selectedId)) {
    selectedId = characters.length ? characters[0].id : null;
  }
  return {
    version: SAVE_VERSION,
    account: typeof raw.account === 'string' ? raw.account : '',
    characters,
    selectedId,
    settings: { ...base.settings, ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}) },
    updatedAt: toInteger(raw.updatedAt, 0),
  };
}

export function serializeSave(state) {
  const normalized = normalizeState(state);
  normalized.updatedAt = Date.now();
  return JSON.stringify(normalized);
}

export function parseSave(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch (error) {
    throw new Error(`存檔不是有效的 JSON：${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.characters)) {
    throw new Error('存檔格式不正確：缺少 characters 陣列');
  }
  return normalizeState(parsed);
}

function createMemoryBackend() {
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

export function createStorage(backend) {
  let store = backend;
  if (!store) {
    try {
      if (typeof globalThis.localStorage !== 'undefined') store = globalThis.localStorage;
    } catch {
      store = null;
    }
  }
  if (!store) store = createMemoryBackend();
  const memoryFallback = createMemoryBackend();

  function readRaw(key) {
    try {
      return store.getItem(key);
    } catch {
      return memoryFallback.getItem(key);
    }
  }

  function writeRaw(key, value) {
    try {
      store.setItem(key, value);
      return true;
    } catch {
      memoryFallback.setItem(key, value);
      return false;
    }
  }

  function removeRaw(key) {
    try {
      store.removeItem(key);
    } catch {
      /* ignore */
    }
    memoryFallback.removeItem(key);
  }

  return {
    load() {
      const raw = readRaw(SAVE_KEY);
      if (!raw) return defaultState();
      try {
        return parseSave(raw);
      } catch {
        // Keep a copy of a corrupt save instead of silently discarding it.
        writeRaw(SAVE_KEY + ':corrupt', raw);
        return defaultState();
      }
    },

    save(state) {
      const text = serializeSave(state);
      writeRaw(SAVE_KEY, text);
      return true;
    },

    update(mutator) {
      const state = this.load();
      const result = mutator(state);
      this.save(state);
      return result;
    },

    exportSave(state) {
      const source = state || this.load();
      return JSON.stringify(normalizeState(source), null, 2);
    },

    importSave(text) {
      const state = parseSave(text);
      const previous = readRaw(SAVE_KEY);
      if (previous) writeRaw(SAVE_KEY + ':backup', previous);
      this.save(state);
      return state;
    },

    reset() {
      removeRaw(SAVE_KEY);
      return defaultState();
    },

    backend() {
      return store;
    },
  };
}
