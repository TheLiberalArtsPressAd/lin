// Pure combat, loot and progression math for the local single-player server.
//
// Engine-neutral ES module: no DOM, no globals, no imports. All randomness is
// injected through an optional `rng` function (default Math.random) so combat
// and loot rolls can be replayed deterministically in tests.

const MIN_LEVEL = 1;
const BASE_CRIT_CHANCE = 0.03;

/* ------------------------------------------------------------------ */
/* numeric helpers                                                     */
/* ------------------------------------------------------------------ */

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, lo, hi) {
  return value < lo ? lo : value > hi ? hi : value;
}

// Wrap an injected rng so every roll is a finite number in [0, 1).
function makeRng(rng) {
  const fn = typeof rng === 'function' ? rng : Math.random;
  return function roll() {
    const v = Number(fn());
    if (!Number.isFinite(v) || v <= 0) return 0;
    if (v >= 1) return 0.999999999;
    return v;
  };
}

/* ------------------------------------------------------------------ */
/* progression                                                         */
/* ------------------------------------------------------------------ */

/**
 * Experience needed to advance from `level` to `level + 1`.
 * `actor.exp` is the experience accumulated within the current level
 * (remainder after subtracting each level's requirement).
 *
 * @param {number} level
 * @returns {number} at least 100
 */
export function expForLevel(level) {
  const lv = Math.max(MIN_LEVEL, Math.floor(num(level, MIN_LEVEL)));
  return Math.max(100, 100 * lv * lv);
}

/**
 * Add experience to an actor, apply any level-ups, grow maxHp/maxMp and fully
 * heal on each level gained. Mutates `actor` in place.
 *
 * @param {object} actor runtime actor ({ level, exp, hp, maxHp, mp, maxMp, con, wis, int, ... })
 * @param {number} gainedExp experience gained (negative/NaN treated as 0)
 * @returns {{ levels: number, learned: number[] }} learned is always empty;
 *   the engine teaches new spells itself.
 */
export function applyLevelUps(actor, gainedExp) {
  const result = { levels: 0, learned: [] };
  if (!actor || typeof actor !== 'object') return result;

  const startLevel = Math.max(MIN_LEVEL, Math.floor(num(actor.level, MIN_LEVEL)));
  let level = startLevel;
  let exp = Math.max(0, Math.floor(num(actor.exp, 0))) + Math.max(0, Math.floor(num(gainedExp, 0)));
  let levels = 0;

  // Subtract each level's requirement; guard against absurd inputs.
  let guard = 0;
  while (guard < 100000) {
    const need = expForLevel(level);
    if (exp < need) break;
    exp -= need;
    level += 1;
    levels += 1;
    guard += 1;
  }

  actor.level = level;
  actor.exp = exp;

  if (levels > 0) {
    const con = num(actor.con, 12);
    const wis = num(actor.wis, 11);
    const intel = num(actor.int, 11);
    let maxHp = Math.max(1, Math.floor(num(actor.maxHp, 25 + startLevel * 4)));
    let maxMp = Math.max(0, Math.floor(num(actor.maxMp, 10 + startLevel * 2)));
    for (let lv = startLevel + 1; lv <= level; lv++) {
      maxHp += Math.max(4, Math.round(7 + con * 0.35 + lv * 0.6));
      maxMp += Math.max(2, Math.round(3 + wis * 0.25 + intel * 0.2 + lv * 0.4));
    }
    actor.maxHp = maxHp;
    actor.maxMp = maxMp;
    // Full heal on level up.
    actor.hp = maxHp;
    actor.mp = maxMp;
  }

  result.levels = levels;
  return result;
}

/* ------------------------------------------------------------------ */
/* player -> mob                                                       */
/* ------------------------------------------------------------------ */

/**
 * Resolve one player attack (weapon swing or offensive skill) against a mob.
 *
 * Balance baseline: a level 1 character (str ~13, dex ~11) with the starter
 * dagger (dmg 0 -> counts as 1, hit +2) deals 5-8 damage (crit 8-12) and hits
 * low-level mobs ~85-91% of the time, killing 3-12 HP mobs in 1-3 hits.
 *
 * @param {{ attacker?: object, defender?: object, weapon?: {dmg?:number,en?:number,hit?:number}, skill?: object|null, rng?: Function }} args
 * @returns {{ hit: boolean, dmg: number, crit: boolean }}
 */
export function computeHit({ attacker, defender, weapon, skill, rng = Math.random } = {}) {
  const r = makeRng(rng);
  const atk = attacker && typeof attacker === 'object' ? attacker : {};
  const def = defender && typeof defender === 'object' ? defender : {};
  const wpn = weapon && typeof weapon === 'object' ? weapon : {};

  const atkLv = Math.max(MIN_LEVEL, Math.floor(num(atk.level ?? atk.lv, MIN_LEVEL)));
  const defSrc = def.def && typeof def.def === 'object' ? def.def : {};
  const defLv = Math.max(MIN_LEVEL, Math.floor(num(def.lv ?? def.level ?? defSrc.lv, MIN_LEVEL)));
  const str = num(atk.str, 10);
  const dex = num(atk.dex, 10);
  const intel = num(atk.int, 10);
  const wis = num(atk.wis, 10);
  const defAc = num(def.ac ?? defSrc.ac, 10);
  const defMr = Math.max(0, num(def.mr ?? defSrc.mr, 0));

  const wHits = Math.max(0, num(wpn.hit, 0));
  const wEn = Math.max(0, num(wpn.en ?? atk.en, 0));
  const attackSkill = !!(
    skill &&
    typeof skill === 'object' &&
    (skill.target === 'attack' || Math.trunc(num(skill.type, 0)) === 64)
  );

  // Hit chance: baseline 91%, +2% per level above the defender, weapon hit
  // and enchant bonuses, target AC relative to 10 (lower AC is dodgier),
  // dexterity, and a small bonus/penalty for spells vs MR.
  let chance = 0.91 + clamp(atkLv - defLv, -20, 20) * 0.02;
  chance += clamp(wHits, -20, 20) * 0.008;
  chance += clamp(wEn, 0, 20) * 0.004;
  chance += clamp((defAc - 10) * 0.006, -0.25, 0.04);
  chance += clamp((dex - 10) * 0.004, -0.05, 0.1);
  if (attackSkill) {
    chance += 0.05;
    chance -= clamp(defMr * 0.002, 0, 0.15);
  }
  chance = clamp(chance, 0.25, 0.97);
  if (r() >= chance) return { hit: false, dmg: 0, crit: false };

  // Critical hit roll.
  const critChance = clamp(
    BASE_CRIT_CHANCE + Math.max(0, dex - 10) * 0.005 + Math.max(0, atkLv - 1) * 0.001,
    0.02,
    0.3
  );
  const crit = r() < critChance;

  // Weapon part: (tpl.dmg || 1) + enchant level + str/2, plus a slow level
  // growth term so weapon damage stays relevant as the character levels.
  const rawDmg = Math.max(0, num(wpn.dmg, 0));
  const weaponDmg = (rawDmg > 0 ? rawDmg : 1) + wEn;
  let base = weaponDmg + Math.floor(str * 0.5) + Math.floor(Math.max(0, atkLv - 1) * 0.75);

  // Offensive skill part: dv + dc dice of 1..dd, plus a small caster stat term.
  if (attackSkill) {
    const dv = Math.max(0, num(skill.dv, 0));
    const dd = Math.max(0, Math.floor(num(skill.dd, 0)));
    const dc = Math.min(50, Math.max(0, Math.floor(num(skill.dc, 0))));
    let dice = 0;
    if (dd > 0 && dc > 0) {
      for (let i = 0; i < dc; i++) dice += 1 + Math.floor(r() * dd);
    }
    base += dv + dice + Math.floor(Math.max(intel, wis) / 8);
  }

  // +-variance around the base damage, then crit multiplier, always >= 1.
  const variance = 0.8 + r() * 0.35;
  let dmg = Math.floor(base * variance);
  if (crit) dmg = Math.round(dmg * 1.5);
  dmg = Math.max(1, dmg);

  return { hit: true, dmg, crit };
}

/* ------------------------------------------------------------------ */
/* mob -> player                                                       */
/* ------------------------------------------------------------------ */

/**
 * Base damage of one mob attack for a mob of level `lv`, before the player's
 * armor (AC) reduction. Level 2-3 mobs land for 1-4 damage.
 *
 * @param {number} lv
 * @param {Function} [rng]
 * @returns {number} integer >= 1
 */
export function mobDamageForLevel(lv, rng = Math.random) {
  const r = makeRng(rng);
  const level = Math.max(MIN_LEVEL, Math.ceil(num(lv, MIN_LEVEL)));
  const base = 1 + level * 0.55;
  const roll = r();
  return Math.max(1, Math.round(base * (0.6 + roll * 0.8)));
}

/**
 * Resolve one mob attack against the player.
 * The player starts around AC 10 (unarmored); every AC point below 10 reduces
 * incoming damage slightly and lowers the mob's hit chance.
 *
 * @param {{ mob?: object, player?: object, rng?: Function }} args
 * @returns {{ hit: boolean, dmg: number }}
 */
export function computeMobHit({ mob, player, rng = Math.random } = {}) {
  const r = makeRng(rng);
  const m = mob && typeof mob === 'object' ? mob : {};
  const p = player && typeof player === 'object' ? player : {};

  const mobLv = Math.max(MIN_LEVEL, Math.floor(num(m.lv ?? m.level ?? (m.def && m.def.lv), MIN_LEVEL)));
  const playerLv = Math.max(MIN_LEVEL, Math.floor(num(p.level ?? p.lv, MIN_LEVEL)));
  const playerAc = num(p.ac, 10);

  // Hit chance: ~84% for a level 2 mob vs a level 1 hero, shifted by level
  // difference and the player's AC (lower AC = harder to hit).
  let chance = 0.82 + clamp(mobLv - playerLv, -20, 20) * 0.02;
  const acDiff = playerAc - 10;
  chance += acDiff > 0 ? Math.min(0.1, acDiff * 0.004) : Math.max(-0.2, acDiff * 0.012);
  chance = clamp(chance, 0.2, 0.95);
  if (r() >= chance) return { hit: false, dmg: 0 };

  let dmg = mobDamageForLevel(mobLv, r);
  const armor = Math.max(0, 10 - playerAc);
  if (armor > 0) dmg = Math.max(1, Math.round(dmg - armor * 0.3));
  return { hit: true, dmg };
}

/* ------------------------------------------------------------------ */
/* loot                                                                */
/* ------------------------------------------------------------------ */

/**
 * Roll a mob's item drops. Drop table rows are
 * `[wireName, rate, min, max, bless?]`; a 5th value of 1 marks the blessed
 * (祝福) version of the item.
 *
 * @param {{ d?: Array }} mobDef entry from indexes.dropMobs
 * @param {Function} [rng]
 * @returns {Array<{ name: string, count: number, bless: number, attrKey: string, en: number }>}
 */
export function rollMobDrops(mobDef, rng = Math.random) {
  const r = makeRng(rng);
  const table = mobDef && Array.isArray(mobDef.d) ? mobDef.d : [];
  const out = [];
  for (const entry of table) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const name = entry[0];
    if (name == null || name === '') continue;
    const rate = num(entry[1], 0);
    if (!(rate > 0)) continue;
    if (r() >= Math.min(1, rate)) continue;

    let min = Math.max(1, Math.floor(num(entry[2], 1)));
    let max = Math.max(min, Math.floor(num(entry[3], min)));
    const count = max > min ? Math.min(max, min + Math.floor(r() * (max - min + 1))) : min;
    const rawBless = Math.floor(num(entry[4], 0));
    const bless = rawBless === 1 ? 1 : rawBless > 1 ? rawBless : 0;

    out.push({ name: String(name), count, bless, attrKey: '', en: 0 });
  }
  return out;
}

/**
 * Roll a mob's gold drop from `mobDef.gold = [min, max]`.
 *
 * @param {{ gold?: number[]|number }} mobDef
 * @param {Function} [rng]
 * @returns {number} integer gold (0 when the mob has no gold range)
 */
export function rollMobGold(mobDef, rng = Math.random) {
  const g = mobDef ? mobDef.gold : null;
  let min = 0;
  let max = 0;
  if (Array.isArray(g)) {
    min = Math.floor(num(g[0], 0));
    max = Math.floor(num(g.length > 1 ? g[1] : g[0], min));
  } else if (typeof g === 'number' && Number.isFinite(g)) {
    min = Math.floor(g);
    max = min;
  }
  if (max < min) {
    const tmp = min;
    min = max;
    max = tmp;
  }
  min = Math.max(0, min);
  max = Math.max(min, max);
  if (max === min) return min;
  const r = makeRng(rng);
  return Math.min(max, min + Math.floor(r() * (max - min + 1)));
}
