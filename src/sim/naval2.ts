// Warships, part three: stances, shore bombardment, blockades, escorts, veterancy and the AI's use of them.
// (units.ts keeps movement and gunnery, navy.ts building, auto-intercept and group moves.)
//
// Stances (Unit.stance, Action setUnitStance; absent = 'auto'):
//   auto      intercepts enemy ships near its post (navy.interceptStep); when none are around and its owner is at war,
//             takes up station off enemy coast anywhere in its sea (Follow my war: the war target's coast nearest the
//             main front; else near the ship, our fronts first) and shells it; its post moves with it (it roams), and
//             it patrols where it is when that war is over
//   hunt      intercepts any hostile ship within NAVY_HUNT_DETECT and ships of nations at war anywhere in its sea
//             (no leash); patrols where the chase ended
//   auto and hunt ships under NAVY_REACH.repairBelow of their hp sail to the nearest own Port of their sea and stay
//   there until mended; a player's auto ships also weigh the odds (no chase into, no station near, more enemy
//   warships than ours; outnumbered where they are: back to a Port, NAVY_REACH.oddsRadius)
//   escort    sticks to own transports (first) and trade ships: an escorted ship takes x NAVY_ESCORT_DAMAGE damage
//   bombard   parks off an enemy coast (at war; near it first, else anywhere in its sea) and shells it harder
//             (NAVY_BOMBARD_STANCE_KILL); never chases; back to its post when the war is over
//   blockade  parks off an enemy port (at war; anywhere in its sea); never chases
//   hold      stays at its post: sinks enemy ships near it like auto, but never sails off to shell a coast
// Follow my war (warTarget.ts): a player's ships aim bombard / blockade / auto at the owner's war target first (other
// wars when it has no coast or port in reach); a stance set with a target tile pins them to that nation (Unit.fixed:
// only it) until the player picks Follow again. Ships on station move to the target's coast when it changes. AI-owned
// ships keep their own logic (any war).
// Warship states used here (units.ts / navy.ts have 0 patrol, 1 ordered, 2 chasing): 3 = on station (Unit.station
// = the coast / port tile it covers; sailing there or parked), 4 = escorting (Unit.station = the escorted ship's id).
//
// Effects on the fronts (combat.ts asks): enemy land within NAVY_SUPPORT_RANGE of an own warship is cheaper and faster
// to take and counts as supplied (navalSupportAt); landings next to warships get a beachhead bonus
// (navalBeachheadMul); a blockaded port (an enemy warship at war within NAVY_BLOCKADE_RANGE) earns less trade,
// its region is badly supplied (blockadeSupplyMul / blockadedAt) and its trade ships are captured (captureTrade).
// Veterancy: xp for sinking ships and shelling; levels give +1 max hp and more damage (shipDamageMul).
// Deterministic: no RNG here; scans staggered by unit id; per-tick caches are rebuilt from the state on first use.
import { buildingAt, buildingsOf } from './buildings';
import {
  MAX_GROUP_UNITS,
  NAVY_WAR_MEMORY,
  NAVY_BEACHHEAD_LOSS,
  NAVY_BLOCKADE_RANGE,
  NAVY_BLOCKADE_SUPPLY,
  NAVY_BLOCKADE_SUPPLY_RADIUS,
  NAVY_BLOCKADE_TRADE_CUT,
  NAVY_BOMBARD_STANCE_KILL,
  NAVY_CAP_BASE,
  NAVY_CAP_PER_PORT_LEVEL,
  NAVY_CAPTURE_GOLD,
  NAVY_CARRIER_SUPPORT_RANGE,
  NAVY_ESCORT_DAMAGE,
  NAVY_ESCORT_MAX,
  NAVY_ESCORT_PICK,
  NAVY_ESCORT_RADIUS,
  NAVY_ESCORT_SPEED,
  NAVY_HUNT_DETECT,
  NAVY_PORT_BUILD_SPEED,
  NAVY_PORT_REPAIR,
  NAVY_REACH,
  NAVY_STATION_DIST,
  NAVY_STATION_SEEK,
  NAVY_SUB_BLOCKADE_RANGE,
  NAVY_SUB_CAPTURE,
  NAVY_SUPPORT_BONUS,
  NAVY_SUPPORT_DIMINISH,
  NAVY_SUPPORT_MAX,
  NAVY_SUPPORT_RANGE,
  NAVY_THINK_TICKS,
  NAVY_VET_DAMAGE,
  NAVY_VET_XP,
  NAVY_XP_SHELL_PER_S,
  NAVY_XP_SINK,
  TICK_SECONDS,
  TICKS_PER_SECOND,
  UNITS,
  WARSHIP_DETECT_RANGE,
  WARSHIP_LEASH,
  WARSHIP_SCAN_TICKS,
} from './config';
import { areAllied } from './diplomacy';
import { sameWater, waterComponents, waterPath } from './grid';
import { interceptStep, outnumbered, ownGroup } from './navy';
import { ownedTilesOf } from './territory';
import { mainFront, shipWarTarget, unitFollows } from './warTarget';
import { atPeace } from './rules';
import { aiAttackLevel } from './aiattack';
import { autoEscorts, coverLanding, destroyerJob, evade, evades, friendTile, portGuarded, rolesOn, subBlockades, subStationWater, subThreat, unseenAttacker } from './navalroles';
import { addEvent } from './state';
import { hasTech } from './tech';
import { frontTrench } from './trenches';
import {
  navalBlockadeMul,
  navalCaptureMul,
  navalDamageMul,
  navalDetectMul,
  navalExtraHp,
  navalExtraShips,
  navalReachMul,
  navalShellMul,
  navalSpeedMul,
  navalSupportMul,
  navalXpMul,
} from './variants';
import { WARSHIP_STANCES, isTribe, isWater } from './types';
import type { Action, ActionResult, GameState, Unit, WarshipStance } from './types';

const FAIL = (reason: string): ActionResult => ({ ok: false, reason });
/** AI: auto-role warships bombard when the land front with the foe averages this trench level (trenches.ts). */
const AI_NAVY_DUG_LEVEL = 1.5;

function d2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}
function shipTile(state: GameState, u: Unit): number {
  if (u.path.length) return u.path[Math.min(u.pathPos, u.path.length - 1)];
  return Math.round(u.y) * state.map.width + Math.round(u.x);
}
function hostile(state: GameState, a: number, b: number): boolean {
  return a !== b && a > 0 && b > 0 && !areAllied(state, a, b) && !atPeace(state, a, b);
}

/** A warship's stance ('auto' when none was set). */
export function warshipStance(u: Unit): WarshipStance {
  return u.stance ?? 'auto';
}

// ---------------------------------------------------------------------------------------------------------------
// Per-tick cache: warship positions per owner, nations at war, blockaded ports
// ---------------------------------------------------------------------------------------------------------------

interface NavyCache {
  tick: number;
  n: number;
  /** owner -> [x, y, support range x, blockade range x, ...] of its alive warships (variants.ts: per-ship reach) */
  ships: Map<number, number[]>;
  /** a * 1024 + b for every pair with an attack running (both orders) */
  wars: Set<number>;
  /** blockades, built on first use: port owner -> [x, y, blockader, ...] of its blockaded ports */
  blockaded: Map<number, number[]> | null;
  /** per player, built on first use: the players it is at war with (ids ascending; check hostile / alive on use) */
  foes: Map<number, number[]> | null;
}
const caches = new WeakMap<GameState, NavyCache>();
/**
 * Drops the navy cache (ships, wars, blockades). The client reads it between ticks with the next tick's number (atWar,
 * blockadedPorts, portBlockadedBy: forces, spend and ally panels), before that tick's actions start attacks and its
 * mines sink ships: called with combat.clearArmyCache when the sim starts work (sim.tick, actions.applyAction), so
 * rendering and non-rendering clients stay in lockstep. Free: the cache is keyed by tick, so it is rebuilt every tick.
 */
export function clearNavyCache(state: GameState): void {
  caches.delete(state);
}

function cache(state: GameState): NavyCache {
  let c = caches.get(state);
  if (c && c.tick === state.tick && c.n === state.units.length) return c;
  const ships = new Map<number, number[]>();
  for (const u of state.units) {
    if (u.type !== 'warship' || u.hp <= 0) continue;
    let l = ships.get(u.owner);
    if (!l) ships.set(u.owner, (l = []));
    l.push(u.x, u.y, navalSupportMul(u), navalBlockadeMul(u));
  }
  const wars = new Set<number>();
  for (const a of state.attacks) {
    if (a.target <= 0) continue;
    const t = a.troops;
    if (t.infantry + t.armor + t.artillery <= 0) continue;
    wars.add(a.attacker * 1024 + a.target);
    wars.add(a.target * 1024 + a.attacker);
  }
  const wm = state.warMemory;
  if (wm) {
    for (let k = 0; k < wm.length; k += 3) {
      if (wm[k + 2] <= state.tick || atPeace(state, wm[k], wm[k + 1])) continue; // a peace deal or pact ends the war at once
      wars.add(wm[k] * 1024 + wm[k + 1]);
      wars.add(wm[k + 1] * 1024 + wm[k]);
    }
  }
  c = { tick: state.tick, n: state.units.length, ships, wars, blockaded: null, foes: null };
  caches.set(state, c);
  return c;
}

/**
 * Keeps state.warMemory: every second, pairs with an attack running get NAVY_WAR_MEMORY more seconds; expired pairs
 * and pairs that became allies are dropped. Called every tick from sim.ts (after the attacks).
 */
export function updateWarMemory(state: GameState): void {
  if (state.tick % TICKS_PER_SECOND !== 0) return;
  const until = state.tick + NAVY_WAR_MEMORY * TICKS_PER_SECOND;
  let wm = state.warMemory;
  for (const a of state.attacks) {
    if (a.target <= 0 || a.attacker <= 0) continue;
    const t = a.troops;
    if (t.infantry + t.armor + t.artillery <= 0) continue;
    const lo = Math.min(a.attacker, a.target);
    const hi = Math.max(a.attacker, a.target);
    wm ??= state.warMemory = [];
    let found = false;
    for (let k = 0; k < wm.length; k += 3) {
      if (wm[k] === lo && wm[k + 1] === hi) {
        wm[k + 2] = until;
        found = true;
        break;
      }
    }
    if (!found) wm.push(lo, hi, until);
  }
  if (!wm || !wm.length) return;
  const keep: number[] = [];
  for (let k = 0; k < wm.length; k += 3) {
    const pa = state.players[wm[k]];
    const pb = state.players[wm[k + 1]];
    if (wm[k + 2] <= state.tick || !pa?.alive || !pb?.alive || areAllied(state, wm[k], wm[k + 1]) || atPeace(state, wm[k], wm[k + 1])) continue;
    keep.push(wm[k], wm[k + 1], wm[k + 2]);
  }
  if (keep.length) state.warMemory = keep;
  else delete state.warMemory;
}

/** Pairs at war now (a * 1024 + b, both orders): attacks running plus the recent-war memory. Do not modify. */
export function warSet(state: GameState): Set<number> {
  return cache(state).wars;
}

/** Nations `me` is at war with now (ids ascending; alive and hostile). Do not modify. */
export function foesOf(state: GameState, me: number): number[] {
  const c = cache(state);
  c.foes ??= new Map();
  let l = c.foes.get(me);
  if (l) return l;
  l = [];
  if (c.wars.size) {
    for (const p of state.players) if (p && p.id > 0 && p.id !== me && p.alive && c.wars.has(me * 1024 + p.id) && hostile(state, me, p.id)) l.push(p.id);
  }
  c.foes.set(me, l);
  return l;
}

/** True while a and b are at war (an attack running between them, or recently) and not allied / at peace. */
export function atWar(state: GameState, a: number, b: number): boolean {
  return cache(state).wars.has(a * 1024 + b) && hostile(state, a, b);
}

/** Blockade range of `owner`'s ships (x each ship's variant: submarines reach further, variants.ts). */
function blockadeRange(state: GameState, owner: number): number {
  void state;
  void owner;
  void NAVY_SUB_BLOCKADE_RANGE; // the submarine variant's ARSENAL.naval.submarine.blockade replaces it
  return NAVY_BLOCKADE_RANGE;
}

function blockades(state: GameState): Map<number, number[]> {
  const c = cache(state);
  if (c.blockaded) return c.blockaded;
  const out = new Map<number, number[]>();
  c.blockaded = out;
  if (!c.ships.size || !c.wars.size) return out;
  const w = state.map.width;
  for (const b of state.buildings.values()) {
    if (b.type !== 'port' || b.owner <= 0) continue;
    const bx = b.tile % w;
    const by = (b.tile / w) | 0;
    let by0 = 0;
    // The lowest blockader id at war with the port's owner that has a ship in range.
    for (const [owner, l] of c.ships) {
      if (owner === b.owner || (by0 && owner > by0) || !c.wars.has(owner * 1024 + b.owner) || !hostile(state, owner, b.owner)) continue;
      const r = blockadeRange(state, owner);
      for (let k = 0; k < l.length; k += 4) {
        const rr = r * l[k + 3];
        if (d2(l[k], l[k + 1], bx, by) <= rr * rr) {
          by0 = owner;
          break;
        }
      }
    }
    if (!by0) continue;
    let l = out.get(b.owner);
    if (!l) out.set(b.owner, (l = []));
    l.push(bx, by, by0);
  }
  return out;
}

/** The player blockading the port on `portTile` (0 = not blockaded). */
export function portBlockadedBy(state: GameState, portTile: number): number {
  const b = buildingAt(state, portTile);
  if (!b || b.type !== 'port') return 0;
  const l = blockades(state).get(b.owner);
  if (!l) return 0;
  const w = state.map.width;
  const x = portTile % w;
  const y = (portTile / w) | 0;
  for (let k = 0; k < l.length; k += 3) if (l[k] === x && l[k + 1] === y) return l[k + 2];
  return 0;
}

/** Ports of playerId that are blockaded now (tiles). */
export function blockadedPorts(state: GameState, playerId: number): number[] {
  const l = blockades(state).get(playerId);
  if (!l) return [];
  const w = state.map.width;
  const out: number[] = [];
  for (let k = 0; k < l.length; k += 3) out.push(l[k + 1] * w + l[k]);
  return out;
}

/** True when tile lies within NAVY_BLOCKADE_SUPPLY_RADIUS of a blockaded port of playerId. */
export function blockadedAt(state: GameState, playerId: number, tile: number): boolean {
  if (playerId <= 0) return false;
  const c = cache(state);
  if (!c.ships.size || !c.wars.size) return false;
  const l = blockades(state).get(playerId);
  if (!l) return false;
  const w = state.map.width;
  const x = tile % w;
  const y = (tile / w) | 0;
  const r2 = NAVY_BLOCKADE_SUPPLY_RADIUS * NAVY_BLOCKADE_SUPPLY_RADIUS;
  for (let k = 0; k < l.length; k += 3) if (d2(l[k], l[k + 1], x, y) <= r2) return true;
  return false;
}

/** Supply x this for playerId's attacks at tile (NAVY_BLOCKADE_SUPPLY near its blockaded ports, else 1). */
export function blockadeSupplyMul(state: GameState, playerId: number, tile: number): number {
  return blockadedAt(state, playerId, tile) ? NAVY_BLOCKADE_SUPPLY : 1;
}

/** Trade gold x this for `owner` whose port is `portTile` (a blockaded port earns less). */
export function blockadeTradeMul(state: GameState, owner: number, portTile: number): number {
  if (owner <= 0) return 1;
  const c = cache(state);
  if (!c.ships.size || !c.wars.size) return 1;
  return portBlockadedBy(state, portTile) ? 1 - NAVY_BLOCKADE_TRADE_CUT : 1;
}

// ---------------------------------------------------------------------------------------------------------------
// Shore bombardment and landings
// ---------------------------------------------------------------------------------------------------------------

/** Base support range of `owner`'s ships (Naval Mastery reaches further; each ship's variant scales it: variants.ts). */
function supportRange(state: GameState, owner: number): number {
  void NAVY_CARRIER_SUPPORT_RANGE; // the carrier variant's ARSENAL.naval.carrier.support replaces it
  return NAVY_SUPPORT_RANGE * navalReachMul(state, owner);
}

/** Own warships of `owner` within its support range of tile. */
export function supportingShips(state: GameState, owner: number, tile: number): number {
  if (owner <= 0) return 0;
  const l = cache(state).ships.get(owner);
  if (!l) return 0;
  const w = state.map.width;
  const x = tile % w;
  const y = (tile / w) | 0;
  const r = supportRange(state, owner);
  let n = 0;
  for (let k = 0; k < l.length; k += 4) {
    const rr = r * l[k + 2];
    if (rr > 0 && d2(l[k], l[k + 1], x, y) <= rr * rr) n++;
  }
  return n;
}

/** Bonus for n supporting ships: NAVY_SUPPORT_BONUS, each further ship x NAVY_SUPPORT_DIMINISH, capped. */
export function supportBonusFor(n: number): number {
  let b = 0;
  let step = NAVY_SUPPORT_BONUS;
  for (let k = 0; k < n && k < 12; k++) {
    b += step;
    step *= NAVY_SUPPORT_DIMINISH;
  }
  return Math.min(NAVY_SUPPORT_MAX, b);
}

/**
 * Shore bombardment bonus for attacker's fight at tile (0 = no own warship in range): combat.tileCost divides the
 * defence by 1 + bonus, speeds the front up and counts the tile as supplied.
 */
export function navalSupportAt(state: GameState, attacker: number, tile: number): number {
  if (attacker <= 0 || isWater(state.map.terrain[tile])) return 0;
  const l = cache(state).ships.get(attacker);
  if (!l) return 0;
  return supportBonusFor(supportingShips(state, attacker, tile));
}

/** A landing at tile: its beachhead loss x this (NAVY_BEACHHEAD_LOSS next to an own warship, else 1). */
export function navalBeachheadMul(state: GameState, attacker: number, tile: number): number {
  return supportingShips(state, attacker, tile) > 0 ? NAVY_BEACHHEAD_LOSS : 1;
}

// ---------------------------------------------------------------------------------------------------------------
// Gunnery hooks (units.ts)
// ---------------------------------------------------------------------------------------------------------------

/** Escorts of ship s: own (or allied) warships escorting it within NAVY_ESCORT_RADIUS. */
function escorted(state: GameState, s: Unit): boolean {
  if (s.type === 'warship') return false;
  const r2 = NAVY_ESCORT_RADIUS * NAVY_ESCORT_RADIUS;
  for (const e of state.units) {
    if (e.type !== 'warship' || e.hp <= 0 || e.state !== 4 || e.station !== s.id) continue;
    if (d2(e.x, e.y, s.x, s.y) <= r2) return true;
  }
  return false;
}

/** Damage of warship u against ship target x this: u's veterancy, target's escort. */
export function shipDamageMul(state: GameState, u: Unit, target: Unit): number {
  let m = (1 + NAVY_VET_DAMAGE * (u.vet ?? 0)) * navalDamageMul(u, target); // variants (variants.ts)
  if (target.type !== 'warship' && escorted(state, target)) m *= NAVY_ESCORT_DAMAGE;
  return m;
}

/** Shelling by warship u for dt seconds: kill multiplier of its stance (and veterancy xp). */
export function shellingMul(state: GameState, u: Unit, dt: number): number {
  gainXp(state, u, NAVY_XP_SHELL_PER_S * dt);
  return (warshipStance(u) === 'bombard' ? NAVY_BOMBARD_STANCE_KILL : 1) * navalShellMul(u); // variants (variants.ts)
}

/** Warship speed x this (escorts keep up with transports). */
export function warshipSpeedMul(u: Unit): number {
  return (u.state === 4 ? NAVY_ESCORT_SPEED : 1) * navalSpeedMul(u); // variants (variants.ts)
}

/** Max hp of a warship (base + 1 per veterancy level). */
export function warshipMaxHp(u: Unit): number {
  return UNITS.warship.hp + (u.vet ?? 0) + navalExtraHp(u); // variants (variants.ts)
}

function gainXp(state: GameState, u: Unit, xp: number): void {
  u.xp = (u.xp ?? 0) + xp * navalXpMul(state, u.owner); // Naval Mastery (variants.ts)
  const lvl = u.vet ?? 0;
  if (lvl < NAVY_VET_XP.length && u.xp >= NAVY_VET_XP[lvl]) {
    u.vet = lvl + 1;
    u.hp += 1;
    const p = state.players[u.owner];
    if (p?.isHuman) addEvent(state, 'info', `A warship reached veteran level ${u.vet}`, [u.owner], shipTile(state, u));
  }
}

/**
 * Warship u is about to sink ship `target` (units.ts calls this on the killing blow): veterancy xp; a trade ship of
 * a nation u's owner blockades (or shot by a ship in blockade stance) is captured: its cargo goes to u's owner.
 * Returns the gold taken (0 = none).
 */
export function onShipKilled(state: GameState, u: Unit, target: Unit): number {
  gainXp(state, u, NAVY_XP_SINK);
  if (target.type !== 'tradeShip') return 0;
  const owner = u.owner;
  const victim = target.owner;
  let blockading = warshipStance(u) === 'blockade';
  if (!blockading) {
    const l = blockades(state).get(victim);
    if (l) for (let k = 2; k < l.length && !blockading; k += 3) blockading = l[k] === owner;
  }
  if (!blockading) return 0;
  const p = state.players[owner];
  if (!p || !p.alive) return 0;
  void NAVY_SUB_CAPTURE;
  const gold = target.cargo * NAVY_CAPTURE_GOLD * navalCaptureMul(u); // submarines capture richer cargo (variants.ts)
  p.gold += gold;
  p.stats.goldEarned += gold;
  target.cargo = 0;
  if (p.isHuman || state.players[victim]?.isHuman) {
    addEvent(state, 'info', `${p.name} captured a trade ship of ${state.players[victim].name} (${Math.round(gold)} gold)`, [owner, victim], shipTile(state, target));
  }
  return gold;
}

// ---------------------------------------------------------------------------------------------------------------
// Fleet size and build speed (navy.ts asks)
// ---------------------------------------------------------------------------------------------------------------

/** Warships playerId may have (alive + being built): NAVY_CAP_BASE + NAVY_CAP_PER_PORT_LEVEL per finished port level. */
export function warshipLimit(state: GameState, playerId: number): number {
  let levels = 0;
  for (const b of buildingsOf(state, playerId, 'port')) if (b.owner === playerId && b.buildLeft <= 0) levels += b.level;
  return NAVY_CAP_BASE + NAVY_CAP_PER_PORT_LEVEL * levels + navalExtraShips(state, playerId); // Naval Mastery
}
/** Warships playerId has (alive + being built). */
export function warshipCount(state: GameState, playerId: number): number {
  let n = 0;
  for (const u of state.units) if (u.type === 'warship' && u.owner === playerId && u.hp > 0) n++;
  for (const q of state.unitQueue ?? []) if (q.type === 'warship' && q.owner === playerId) n++;
  return n;
}
/** Build time x this at a port of `level` (higher ports build faster). */
export function portBuildMul(level: number): number {
  return 1 / (1 + NAVY_PORT_BUILD_SPEED * Math.max(0, level - 1));
}

// ---------------------------------------------------------------------------------------------------------------
// Action setUnitStance
// ---------------------------------------------------------------------------------------------------------------

/**
 * Action setUnitStance: sets the stance of own warships; they act on it at their next think. target = a tile of the
 * nation to pin them to (Fixed); follow = true: back to Follow my war; neither: they keep their current choice.
 */
export function setUnitStance(state: GameState, playerId: number, unitIds: unknown, stance: unknown, target?: number, follow?: boolean): ActionResult {
  if (typeof stance !== 'string' || !(WARSHIP_STANCES as readonly string[]).includes(stance)) return FAIL('Unknown stance');
  if (follow !== undefined && typeof follow !== 'boolean') return FAIL('Invalid value');
  const group = ownGroup(state, playerId, unitIds, 'warship', 'warships');
  if (typeof group === 'string') return FAIL(group);
  let pin = 0;
  if (target !== undefined && follow !== true) {
    if (!Number.isInteger(target) || target < 0 || target >= state.map.owner.length) return FAIL('Invalid tile');
    pin = state.map.owner[target];
    if (pin <= 0 || pin === playerId || !state.players[pin]?.alive) return FAIL('Pick a tile of the nation to aim at');
    if (areAllied(state, playerId, pin)) return FAIL('That nation is your ally');
  }
  for (const u of group) {
    u.stance = stance as WarshipStance;
    if (pin > 0) u.fixed = pin;
    else if (follow === true) delete u.fixed;
    if (u.state === 3 || u.state === 4) {
      // Off station / escort duty: back to patrolling; the next think picks a new task.
      u.state = 0;
      u.station = undefined;
      u.path = [];
      u.pathPos = 0;
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------
// Stance behaviour (units.updateWarship calls warshipThink before it moves)
// ---------------------------------------------------------------------------------------------------------------

/** Route search effort for a ship crossing its sea (a roaming station, a trip to a Port for repairs). */
const FAR_SAIL_BUDGET = 12000;

/** Sets u's route to water tile `to`; maxLen undefined = anywhere in the sea (a larger search). False = no route. */
function sail(state: GameState, u: Unit, to: number, maxLen?: number): boolean {
  const from = shipTile(state, u);
  if (from === to) {
    u.path = [];
    u.pathPos = 0;
    u.target = to;
    return true;
  }
  const path = maxLen === undefined ? waterPath(state.map, from, to, undefined, FAR_SAIL_BUDGET) : waterPath(state.map, from, to, maxLen, 6000);
  if (!path || !path.length) return false;
  u.path = path;
  u.pathPos = 0;
  u.target = path[path.length - 1];
  return true;
}

/**
 * No route to a station / Port (a far search that ran out of budget): the ship waits NAVY_REACH.sailRetry seconds
 * before its next station or repair trip (retryTick), so it doesn't repeat the costly search every think. Returns false.
 */
function sailFailed(state: GameState, u: Unit): boolean {
  u.retryTick = state.tick + NAVY_REACH.sailRetry * TICKS_PER_SECOND;
  return false;
}

/** Back to the post (Unit.cargo): state 1 (on arrival it patrols there again). */
function backToPost(state: GameState, u: Unit): void {
  u.station = undefined;
  if (sail(state, u, u.cargo)) {
    u.state = 1;
    return;
  }
  u.state = 0;
  u.path = [];
  u.pathPos = 0;
  u.cargo = shipTile(state, u);
}

/** Water tile within NAVY_STATION_DIST of `coast` in u's sea, nearest to the coast (then to u), or -1. */
function stationWater(state: GameState, u: Unit, coast: number): number {
  const map = state.map;
  const w = map.width;
  const from = shipTile(state, u);
  const cx = coast % w;
  const cy = (coast / w) | 0;
  let best = -1;
  let bestD = Infinity;
  let bestU = Infinity;
  const r = NAVY_STATION_DIST;
  for (let dy = -r; dy <= r; dy++) {
    const y = cy + dy;
    if (y < 0 || y >= map.height) continue;
    for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx;
      if (x < 0 || x >= w) continue;
      const d = dx * dx + dy * dy;
      if (d > r * r || d > bestD) continue;
      const t = y * w + x;
      if (!isWater(map.terrain[t]) || !sameWater(map, from, t)) continue;
      const du = d2(x, y, u.x, u.y);
      if (d < bestD || du < bestU || (du === bestU && t < best)) {
        best = t;
        bestD = d;
        bestU = du;
      }
    }
  }
  return best;
}

/** True when `coast` is still a coast tile of a nation u's owner is at war with. */
function validBombard(state: GameState, u: Unit, coast: number): boolean {
  const map = state.map;
  if (coast < 0 || coast >= map.owner.length || !map.coastal[coast]) return false;
  const o = map.owner[coast];
  return o > 0 && atWar(state, u.owner, o);
}
function validBlockade(state: GameState, u: Unit, port: number): boolean {
  const b = buildingAt(state, port);
  return !!b && b.type === 'port' && atWar(state, u.owner, b.owner);
}

/** Score added to coast / ports of other nations than the one a ship aims at (warTarget.ts): any of its own wins. */
const OFF_TARGET = 1e6;

/**
 * Best enemy coast tile to shell for u within `reach` of (cx, cy): coast of nations at war with u's owner, in u's sea,
 * the nation it aims at first (`aim`, warTarget.shipWarTarget; with `only` nothing else), near the owner's own land
 * (the front) first, then near the ship. -1 = none.
 */
function pickCoast(state: GameState, u: Unit, cx: number, cy: number, reach: number, aim = 0, only = false): number {
  const c = cache(state);
  if (!c.wars.size) return -1;
  const map = state.map;
  const w = map.width;
  const h = map.height;
  const owner = map.owner;
  const me = u.owner;
  const from = shipTile(state, u);
  // A player's Auto ship skips coasts where enemy warships outnumber ours (shipOdds).
  const odds = warshipStance(u) === 'auto' ? shipOdds(state, u) : null;
  let best = -1;
  let bestScore = Infinity;
  const r = Math.ceil(reach);
  const x0 = Math.max(0, Math.round(cx) - r);
  const x1 = Math.min(w - 1, Math.round(cx) + r);
  const y0 = Math.max(0, Math.round(cy) - r);
  const y1 = Math.min(h - 1, Math.round(cy) + r);
  // A checkerboard (half the tiles): it still meets every coastline at least every second tile.
  for (let y = y0; y <= y1; y++) {
    for (let x = x0 + ((x0 + y + u.id) & 1); x <= x1; x += 2) {
      const t = y * w + x;
      if (!map.coastal[t]) continue;
      const o = owner[t];
      if (o <= 0 || o === me || !c.wars.has(me * 1024 + o)) continue;
      if (only && o !== aim) continue;
      if (d2(x, y, cx, cy) > reach * reach) continue;
      let score = Math.sqrt(d2(x, y, u.x, u.y)) + (aim > 0 && o !== aim ? OFF_TARGET : 0);
      // Next to our land (3 tiles out in the 4 directions): that is where our fronts are.
      if ((x > 2 && owner[t - 3] === me) || (x < w - 3 && owner[t + 3] === me) || (y > 2 && owner[t - 3 * w] === me) || (y < h - 3 && owner[t + 3 * w] === me)) score -= 40;
      if (score >= bestScore || !hostile(state, me, o)) continue;
      if (odds && odds(x, y) > 0) continue;
      // Reachable by sea from here: some water next to it shares our sea.
      if (!((x > 0 && isWater(map.terrain[t - 1]) && sameWater(map, from, t - 1)) || (x < w - 1 && isWater(map.terrain[t + 1]) && sameWater(map, from, t + 1)) ||
        (y > 0 && isWater(map.terrain[t - w]) && sameWater(map, from, t - w)) || (y < h - 1 && isWater(map.terrain[t + w]) && sameWater(map, from, t + w)))) continue;
      best = t;
      bestScore = score;
    }
  }
  return best;
}

/** Nearest enemy port (at war) within `reach` of the ship, in its sea (`aim`'s first; with `only` nothing else); -1 = none. */
function pickPort(state: GameState, u: Unit, reach: number, aim = 0, only = false, avoid?: (port: number) => boolean): number {
  const c = cache(state);
  if (!c.wars.size) return -1;
  const w = state.map.width;
  const from = shipTile(state, u);
  let best = -1;
  let bestD = Infinity;
  const r2 = reach * reach;
  for (const b of state.buildings.values()) {
    if (b.type !== 'port' || b.owner <= 0 || b.owner === u.owner || !c.wars.has(u.owner * 1024 + b.owner)) continue;
    if (only && b.owner !== aim) continue;
    const raw = d2(b.tile % w, (b.tile / w) | 0, u.x, u.y);
    if (raw > r2) continue;
    const d = raw + (aim > 0 && b.owner !== aim ? OFF_TARGET : 0);
    if (d > bestD || (d === bestD && best >= 0 && b.tile > best)) continue;
    if (!hostile(state, u.owner, b.owner) || stationWaterFor(state, from, b.tile) < 0 || (avoid && avoid(b.tile))) continue;
    best = b.tile;
    bestD = d;
  }
  return best;
}
function stationWaterFor(state: GameState, from: number, coast: number): number {
  const map = state.map;
  const w = map.width;
  const cx = coast % w;
  const cy = (coast / w) | 0;
  for (let r = 1; r <= NAVY_STATION_DIST; r++) {
    for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r]] as const) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || y < 0 || x >= w || y >= map.height) continue;
      const t = y * w + x;
      if (isWater(map.terrain[t]) && sameWater(map, from, t)) return t;
    }
  }
  return -1;
}

/**
 * Takes up station off `tile` (a coast or port tile): state 3. False when no water there can be reached. `roam`
 * ('auto'): the ship's post (Unit.cargo) moves there too, so it intercepts and patrols around its new spot.
 */
function goStation(state: GameState, u: Unit, tile: number, roam = false): boolean {
  // A submarine blockades from a hidden spot inside its longer range (navalroles.ts).
  const hidden = subBlockades(state, u, tile) ? subStationWater(state, u, tile) : -1;
  const water = hidden >= 0 ? hidden : stationWater(state, u, tile);
  if (water < 0 || !sail(state, u, water)) return sailFailed(state, u);
  u.state = 3;
  u.station = tile;
  u.chase = 0;
  u.chaseLost = 0;
  if (roam) u.cargo = water;
  return true;
}

/** Off station: patrols right where it is (its post moves here). */
function settle(state: GameState, u: Unit): void {
  u.state = 0;
  u.station = undefined;
  u.path = [];
  u.pathPos = 0;
  u.cargo = shipTile(state, u);
}

/**
 * Whose 'auto' ships weigh the odds (shipOdds, no chase they are outnumbered in, fall back when outnumbered): every
 * player's, and AI nations' from Normal up (aiattack.ts; Easy AIs fight wherever they meet).
 */
function weighsOdds(state: GameState, owner: number): boolean {
  const p = state.players[owner];
  return !!p && (p.isHuman || aiAttackLevel(state) >= 1);
}

/**
 * A ship that weighs the odds (null for Easy AI ships, or with no enemy warships about): (x, y) -> how many enemy warships within
 * NAVY_REACH.oddsRadius of that tile outnumber ours there (u counts wherever it is); 0 = even or better.
 */
function shipOdds(state: GameState, u: Unit): ((x: number, y: number) => number) | null {
  const me = u.owner;
  if (!weighsOdds(state, me)) return null;
  const enemies: Unit[] = [];
  const friends: Unit[] = [];
  for (const s of state.units) {
    if (s.type !== 'warship' || s.hp <= 0) continue;
    if (s.owner === me) friends.push(s);
    else if (hostile(state, me, s.owner)) enemies.push(s);
  }
  if (!enemies.length) return null;
  const or2 = NAVY_REACH.oddsRadius * NAVY_REACH.oddsRadius;
  return (x, y) => {
    let short = 0;
    for (const e of enemies) if (d2(e.x, e.y, x, y) <= or2) short++;
    if (short <= 0) return 0;
    for (const f of friends) if (f === u || d2(f.x, f.y, x, y) <= or2) short--;
    return Math.max(0, short);
  };
}

/**
 * Best enemy coast tile anywhere in u's sea, of `nations` (at war with u's owner): nearest `anchor` (-1 = the ship),
 * next to our land first (fronts), away from tiles other own ships are stationed off (they spread along the coast).
 * Looks at up to NAVY_REACH.roamSamples coast tiles per nation (a stride through its coast list). -1 = none.
 */
function roamCoast(state: GameState, u: Unit, nations: readonly number[], anchor: number): number {
  const map = state.map;
  const { width: w, height: h, owner } = map;
  const comp = waterComponents(map);
  const sea = comp[shipTile(state, u)];
  if (!sea) return -1;
  const me = u.owner;
  const ax = anchor >= 0 ? anchor % w : u.x;
  const ay = anchor >= 0 ? (anchor / w) | 0 : u.y;
  const taken: number[] = [];
  for (const s of state.units) {
    if (s !== u && s.type === 'warship' && s.owner === me && s.hp > 0 && s.state === 3 && s.station !== undefined) taken.push(s.station);
  }
  const cr2 = NAVY_REACH.crowdRadius * NAVY_REACH.crowdRadius;
  // A player's ships weigh the odds: an Auto ship skips coasts where enemy warships outnumber ours, other stances
  // score them worse (orders are kept).
  const odds = shipOdds(state, u);
  const skip = warshipStance(u) === 'auto';
  let best = -1;
  let bestScore = Infinity;
  for (const n of nations) {
    if (!hostile(state, me, n)) continue;
    const list = ownedTilesOf(state, n, 'coast');
    if (!list.length) continue;
    const step = Math.max(1, Math.ceil(list.length / NAVY_REACH.roamSamples));
    for (let k = u.id % step; k < list.length; k += step) {
      const t = list[k];
      if (owner[t] !== n) continue;
      const x = t % w;
      const y = (t / w) | 0;
      if (!((x > 0 && comp[t - 1] === sea) || (x < w - 1 && comp[t + 1] === sea) || (y > 0 && comp[t - w] === sea) || (y < h - 1 && comp[t + w] === sea))) continue;
      let score = Math.sqrt(d2(x, y, ax, ay));
      if ((x > 2 && owner[t - 3] === me) || (x < w - 3 && owner[t + 3] === me) || (y > 2 && owner[t - 3 * w] === me) || (y < h - 3 && owner[t + 3 * w] === me)) score -= 40;
      for (const q of taken) if (d2(q % w, (q / w) | 0, x, y) <= cr2) score += NAVY_REACH.crowdPenalty;
      if (odds) {
        const short = odds(x, y);
        if (short > 0) {
          if (skip) continue;
          score += NAVY_REACH.dangerPenalty * short;
        }
      }
      if (score < bestScore || (score === bestScore && t < best)) {
        best = t;
        bestScore = score;
      }
    }
  }
  return best;
}

/**
 * Enemy coast for u to shell: the nation it aims at first (`aim`; a following ship: nearest the owner's main front
 * against it, anywhere in the sea; else near the ship, then anywhere in the sea); with `only` nothing else; else any
 * nation at war, near the ship first, then anywhere in the sea. -1 = none.
 */
function findCoast(state: GameState, u: Unit, aim: number, only: boolean): number {
  const foes = foesOf(state, u.owner);
  if (!foes.length) return -1;
  if (aim > 0 && foes.includes(aim)) {
    const front = unitFollows(state, u) ? mainFront(state, u.owner, aim) : -1;
    const t = front >= 0 ? roamCoast(state, u, [aim], front) : nearOrRoam(state, u, [aim], aim);
    if (t >= 0) return t;
  }
  if (only) return -1;
  return nearOrRoam(state, u, foes, 0);
}
function nearOrRoam(state: GameState, u: Unit, nations: readonly number[], aim: number): number {
  const t = pickCoast(state, u, u.x, u.y, NAVY_STATION_SEEK, aim, aim > 0);
  return t >= 0 ? t : roamCoast(state, u, nations, -1);
}

/** True when an own finished Port is within 8 tiles of u (where it mends). */
function portNear(state: GameState, u: Unit): boolean {
  const w = state.map.width;
  for (const b of buildingsOf(state, u.owner, 'port')) {
    if (b.owner !== u.owner || b.buildLeft > 0) continue;
    if (d2(b.tile % w, (b.tile / w) | 0, u.x, u.y) <= 64) return true;
  }
  return false;
}

/**
 * Follow my war: an 'auto' ship on station off its war target's coast far (over 2 x NAVY_SUPPORT_RANGE) from the
 * main front moves to the coast nearest it when that is clearly nearer (the war moved along the coast).
 */
function followMainFront(state: GameState, u: Unit, aim: number): void {
  const front = mainFront(state, u.owner, aim);
  if (front < 0 || u.station === undefined) return;
  const w = state.map.width;
  const fx = front % w;
  const fy = (front / w) | 0;
  const far = 2 * NAVY_SUPPORT_RANGE;
  const now = d2(u.station % w, (u.station / w) | 0, fx, fy);
  if (now <= far * far) return;
  const t = roamCoast(state, u, [aim], front);
  if (t < 0 || t === u.station) return;
  const better = Math.sqrt(d2(t % w, (t / w) | 0, fx, fy));
  if (better + NAVY_SUPPORT_RANGE < Math.sqrt(now)) goStation(state, u, t, true);
}

/** The own finished Port nearest u that touches its sea (tile), or -1. */
function repairPort(state: GameState, u: Unit): number {
  const w = state.map.width;
  const from = shipTile(state, u);
  let best = -1;
  let bestD = Infinity;
  for (const b of buildingsOf(state, u.owner, 'port')) {
    if (b.owner !== u.owner || b.buildLeft > 0 || !sameWater(state.map, from, b.tile)) continue;
    const d = d2(b.tile % w, (b.tile / w) | 0, u.x, u.y);
    if (d < bestD || (d === bestD && b.tile < best)) {
      bestD = d;
      best = b.tile;
    }
  }
  return best;
}

/** Sends a damaged roaming ship to the nearest own finished Port of its sea (state 1; it mends there). False = none. */
function goRepair(state: GameState, u: Unit): boolean {
  const best = repairPort(state, u);
  if (best < 0) return false;
  const from = shipTile(state, u);
  const water = stationWaterFor(state, from, best);
  if (water < 0 || !sail(state, u, water)) return sailFailed(state, u);
  u.state = 1;
  u.station = undefined;
  u.chase = 0;
  u.chaseLost = 0;
  return true;
}

/**
 * AI ships from Normal up: a damaged ship at an own Port (portNear) with at least NAVY_REACH.repairBelow of its hp
 * guards it: it may chase hostile surface warships at war off the Port (it stays on 'auto' there, aiNeedsRepair, so
 * its leash keeps it near the Port and the odds are weighed), when there is one within NAVY_REACH.oddsRadius on its
 * sea and our surface ships there (it included) match their strength (hp x damage against them). Outnumbered, or
 * badly damaged, it mends at the Port as before. `ships`: the warships to look at (warshipThink's list).
 */
function aiGuardsPort(state: GameState, u: Unit, ships: readonly Unit[]): boolean {
  const p = state.players[u.owner];
  if (!p || p.isHuman || aiAttackLevel(state) < 1 || u.hp < NAVY_REACH.repairBelow * warshipMaxHp(u)) return false;
  const r2 = NAVY_REACH.oddsRadius * NAVY_REACH.oddsRadius;
  const here = shipTile(state, u);
  let ref: Unit | null = null;
  let foes = 0;
  const near: Unit[] = [];
  for (const e of ships) {
    if (e.type !== 'warship' || e.hp <= 0 || e.variant === 'submarine' || d2(e.x, e.y, u.x, u.y) > r2) continue;
    if (e.owner === u.owner) {
      if (e.variant !== 'carrier') near.push(e);
      continue;
    }
    if (!atWar(state, u.owner, e.owner) || !sameWater(state.map, here, shipTile(state, e))) continue;
    if (!ref) ref = e;
    foes += e.hp * navalDamageMul(e, u);
  }
  if (!ref) return false;
  let mine = 0;
  for (const m of near) if (m === u || sameWater(state.map, here, shipTile(state, m))) mine += m.hp * navalDamageMul(m, ref);
  return mine >= foes;
}

/** True while a damaged 'auto' / 'hunt' ship sits at an own Port mending (units.ts: it doesn't wander off). */
export function mendingInPort(state: GameState, u: Unit): boolean {
  const st = warshipStance(u);
  return (st === 'auto' || st === 'hunt') && u.hp < warshipMaxHp(u) - 1e-9 && portNear(state, u);
}

/**
 * True when roaming ship u should mend now: damaged and at an own Port, or badly damaged with an own Port on its sea
 * to sail to (without one it fights on).
 */
function mending(state: GameState, u: Unit): boolean {
  const max = warshipMaxHp(u);
  if (u.hp >= max - 1e-9) return false;
  if (portNear(state, u)) return true;
  return u.hp < NAVY_REACH.repairBelow * max && repairPort(state, u) >= 0;
}

function escortsOf(state: GameState, id: number): number {
  let n = 0;
  for (const e of state.units) if (e.type === 'warship' && e.hp > 0 && e.state === 4 && e.station === id) n++;
  return n;
}

/** Escort: the own transport (first) or trade ship to stick to, nearest within NAVY_ESCORT_PICK; null = none. */
function pickEscorted(state: GameState, u: Unit): Unit | null {
  const r2 = NAVY_ESCORT_PICK * NAVY_ESCORT_PICK;
  let best: Unit | null = null;
  let bestRank = 9;
  let bestD = Infinity;
  for (const s of state.units) {
    if (s.owner !== u.owner || s.hp <= 0 || (s.type !== 'transport' && s.type !== 'tradeShip')) continue;
    const rank = s.type === 'transport' ? 0 : 1;
    if (rank > bestRank) continue;
    const d = d2(s.x, s.y, u.x, u.y);
    if (d > r2 || (rank === bestRank && d >= bestD)) continue;
    if (!sameWater(state.map, shipTile(state, u), shipTile(state, s))) continue;
    if (escortsOf(state, s.id) >= NAVY_ESCORT_MAX) continue;
    best = s;
    bestRank = rank;
    bestD = d;
  }
  return best;
}

/** Where an escort heads: a few tiles ahead on the escorted ship's route. */
function escortAim(s: Unit, state: GameState): number {
  if (s.path.length) return s.path[Math.min(s.path.length - 1, s.pathPos + 4)];
  return Math.round(s.y) * state.map.width + Math.round(s.x);
}

const ESCORT_FOLLOW_TICKS = 5;
/** Ships on station off another nation than their aim look for the aim's coast every this many thinks. */
const FOLLOW_RECHECK_THINKS = 3;

/**
 * One warship's stance logic, called by units.updateWarship every tick before it moves (most work only every
 * NAVY_THINK_TICKS, staggered by id). Replaces navy.interceptStep there (auto and hunt call it).
 */
export function warshipThink(state: GameState, u: Unit, ships: readonly Unit[], wars: Set<number>): void {
  const st = warshipStance(u);
  // Only auto / hunt / hold chase ships: a chase left over from before a stance change ends here.
  if (u.state === 2 && st !== 'auto' && st !== 'hunt' && st !== 'hold') {
    u.state = 0;
    u.chase = 0;
    u.chaseLost = 0;
    u.path = [];
    u.pathPos = 0;
  }
  // Escorts re-aim often (their charge moves fast).
  if (u.state === 4) {
    if ((state.tick + u.id) % ESCORT_FOLLOW_TICKS !== 0) return;
    const s = u.station !== undefined ? state.units.find((q) => q.id === u.station) : undefined;
    if ((st !== 'escort' && !autoEscorts(state, u)) || !s || s.hp <= 0 || s.owner !== u.owner) {
      // Its charge landed, sank or got home: the escort stays on post right here (it supports the landing).
      u.state = 0;
      u.station = undefined;
      u.path = [];
      u.pathPos = 0;
      u.cargo = shipTile(state, u);
      return;
    }
    if (d2(s.x, s.y, u.x, u.y) > 4) sail(state, u, escortAim(s, state), 4 * NAVY_ESCORT_PICK);
    else {
      u.path = [];
      u.pathPos = 0;
    }
    return;
  }
  const roams = st === 'auto' || st === 'hunt';
  // A submarine in danger (a destroyer near its sonar range, guns that see it and outmatch it) dives away
  // (navalroles.ts): AI ones on any stance, a player's on 'auto'.
  const sub = u.variant === 'submarine' && rolesOn(state, u.owner);
  if (sub && (state.tick + u.id) % WARSHIP_SCAN_TICKS === 0 && evades(state, u)) {
    const threat = subThreat(state, u, ships);
    if (threat && evade(state, u, threat.x, threat.y)) return;
  }
  // Hit by a submarine it cannot see: a destroyer heads for it (its sonar finds it there), others run to an own
  // warship nearby (with company they are no soft prey), else sail away.
  if (!sub && (state.tick + u.id) % WARSHIP_SCAN_TICKS === 0) {
    const hidden = unseenAttacker(state, u, ships);
    if (hidden) {
      const w = state.map.width;
      if (u.variant === 'destroyer') {
        if (sailNear(state, u, Math.round(hidden.y) * w + Math.round(hidden.x))) return;
      } else {
        const f = friendTile(state, u, ships);
        if (f >= 0 && d2(f % w, (f / w) | 0, u.x, u.y) > 16 && sailNear(state, u, f)) return;
        if (f < 0 && evade(state, u, hidden.x, hidden.y)) return;
      }
    }
  }
  if (st === 'auto' || st === 'hunt' || st === 'hold') {
    if (roams && u.hp < warshipMaxHp(u) - 1e-9 && (state.tick + u.id) % WARSHIP_SCAN_TICKS === 0 && mending(state, u) && !(portNear(state, u) && aiGuardsPort(state, u, ships))) {
      // Badly damaged (or mending at a Port): no chases; the think below sends it to a Port. An AI ship at a Port
      // with an enemy it matches off it (from Normal up) still chases it (aiGuardsPort).
      if (u.state === 2) {
        u.state = 0;
        u.chase = 0;
        u.chaseLost = 0;
        u.path = [];
        u.pathPos = 0;
      }
    } else {
      const hunt = st === 'hunt';
      // A player's 'auto' ship weighs the odds: no chase where enemy warships outnumber ours (navy.outnumbered).
      const odds = st === 'auto' && weighsOdds(state, u.owner) && !sub; // a submarine weighs its own dangers (navalroles.ts)
      interceptStep(state, u, ships, wars, (hunt ? NAVY_HUNT_DETECT : WARSHIP_DETECT_RANGE) * navalDetectMul(u), WARSHIP_LEASH, hunt, odds);
    }
    if (u.state === 1 || u.state === 2) return;
  }
  if ((state.tick + u.id * 3) % NAVY_THINK_TICKS !== 0) return;
  repairAtPort(state, u);
  if (u.state === 1 || u.state === 2) return; // under orders / chasing
  // A player's 'auto' ship outnumbered by enemy warships around it falls back to a Port of its sea.
  // It then waits NAVY_REACH.regroupSeconds before the next coast search (no trips straight back to the same fight).
  if (st === 'auto' && !sub && weighsOdds(state, u.owner) && !portNear(state, u) && outnumbered(state, u, u, ships) && (u.retryTick ?? 0) <= state.tick && goRepair(state, u)) {
    u.retryTick = state.tick + NAVY_REACH.regroupSeconds * TICKS_PER_SECOND;
    return;
  }
  // Roaming ships mend at a Port of their sea: badly damaged ones sail there, damaged ones there stay until whole.
  if (roams && mending(state, u)) {
    if (portNear(state, u)) {
      if (u.state === 3) settle(state, u);
      return;
    }
    if ((u.retryTick ?? 0) <= state.tick && goRepair(state, u)) return;
  }
  // Follow my war / Fixed (warTarget.ts): the nation it aims at (0 = any war), and whether only that one counts.
  if (u.fixed && !state.players[u.fixed]?.alive) delete u.fixed; // the pinned nation is gone: back to Follow
  const aim = shipWarTarget(state, u);
  const only = !!u.fixed && u.fixed > 0;
  const owners = state.map.owner;
  // On station off another nation than the aim: look for the aim's coast every FOLLOW_RECHECK_THINKS thinks.
  const due = (((state.tick + u.id * 3) / NAVY_THINK_TICKS) | 0) % FOLLOW_RECHECK_THINKS === 0;
  const recheck = aim > 0 && u.state === 3 && u.station !== undefined && owners[u.station] !== aim && due && (u.retryTick ?? 0) <= state.tick;
  const keep = (valid: boolean): boolean => valid && (!only || owners[u.station!] === aim);
  // A ship whose last coast search found nothing waits NAVY_REACH.retrySeconds before the next one.
  const waiting = (u.retryTick ?? 0) > state.tick;
  const search = (): number => {
    if (waiting) return -1;
    const t = findCoast(state, u, aim, only);
    if (t < 0 && foesOf(state, u.owner).length) u.retryTick = state.tick + NAVY_REACH.retrySeconds * TICKS_PER_SECOND;
    return t;
  };
  switch (st) {
    case 'hunt':
      if (u.state === 3) settle(state, u); // left over from another stance
      return;
    case 'hold':
      if (u.state === 3) backToPost(state, u); // left over from another stance
      return;
    case 'auto': {
      // Each type's job first (navalroles.ts): destroyers escort and sweep, ships cover own landings, submarines raid
      // and blockade from hiding instead of parking off a coast they cannot shell.
      if (autoJob(state, u, wars)) return;
      if (sub) {
        subBlockade(state, u, aim, only, recheck, ships, true);
        return;
      }
      if (u.state === 3) {
        if (u.station !== undefined && keep(validBombard(state, u, u.station))) {
          if (recheck) {
            const t = findCoast(state, u, aim, true);
            if (t >= 0 && t !== u.station) goStation(state, u, t, true);
          } else if (due && aim > 0 && (u.retryTick ?? 0) <= state.tick && unitFollows(state, u)) followMainFront(state, u, aim);
          return;
        }
        // The coast fell or the war ended: other enemy coast in our sea, else patrol right here.
        const next = search();
        if (next < 0 || !goStation(state, u, next, true)) settle(state, u);
        return;
      }
      // Patrolling with nothing to chase: at war, take up station off enemy coast anywhere in our sea and shell it.
      const t = search();
      if (t >= 0) goStation(state, u, t, true);
      return;
    }
    case 'bombard': {
      if (!state.players[u.owner].isHuman && coverLanding(state, u, (t) => sailNear(state, u, t))) return; // AI: cover own landings
      if (u.state === 3 && u.station !== undefined && keep(validBombard(state, u, u.station))) {
        if (!recheck) return;
        const t = findCoast(state, u, aim, true);
        if (t >= 0 && t !== u.station) goStation(state, u, t);
        return;
      }
      const t = search();
      if (t >= 0 && goStation(state, u, t)) return;
      if (u.state === 3) backToPost(state, u);
      return;
    }
    case 'blockade': {
      if (sub) {
        subBlockade(state, u, aim, only, recheck, ships, false);
        return;
      }
      if (u.state === 3 && u.station !== undefined && keep(validBlockade(state, u, u.station))) {
        if (!recheck) return;
        const t = pickPort(state, u, Infinity, aim, true);
        if (t >= 0 && t !== u.station) goStation(state, u, t);
        return;
      }
      // The aim's ports first, then its coast; other wars only when it has neither in our sea.
      const t = pickPort(state, u, Infinity, aim, only);
      const tOn = t >= 0 && (aim <= 0 || owners[t] === aim);
      if (tOn && goStation(state, u, t)) return;
      // No enemy port in reach: shell its coast meanwhile.
      const onCoast = u.state === 3 && u.station !== undefined && keep(validBombard(state, u, u.station));
      if (onCoast && (aim <= 0 || owners[u.station!] === aim || !recheck)) return;
      const c = search();
      const cOn = c >= 0 && (aim <= 0 || owners[c] === aim);
      if (cOn && goStation(state, u, c)) return;
      if (onCoast) return;
      if (!tOn && t >= 0 && goStation(state, u, t)) return;
      if (!cOn && c >= 0 && goStation(state, u, c)) return;
      if (u.state === 3) backToPost(state, u);
      return;
    }
    case 'escort': {
      const s = pickEscorted(state, u);
      if (s) {
        u.state = 4;
        u.station = s.id;
        u.chase = 0;
        sail(state, u, escortAim(s, state), 4 * NAVY_ESCORT_PICK);
      }
      return;
    }
  }
}

/** Sails u to water off `tile` (a coast or port tile; state 1, it patrols there on arrival). False = no route. */
function sailNear(state: GameState, u: Unit, tile: number): boolean {
  if ((u.retryTick ?? 0) > state.tick) return false;
  const water = stationWater(state, u, tile);
  if (water < 0 || !sail(state, u, water)) return sailFailed(state, u);
  u.state = 1;
  u.station = undefined;
  u.chase = 0;
  u.chaseLost = 0;
  return true;
}

/** 'auto' jobs of a ship's type (navalroles.ts): a destroyer's escort / sweep, cover for an own landing. True = busy. */
function autoJob(state: GameState, u: Unit, wars: Set<number>): boolean {
  const escort = (s: Unit): void => {
    u.state = 4;
    u.station = s.id;
    u.chase = 0;
    u.chaseLost = 0;
    sail(state, u, escortAim(s, state), 4 * NAVY_ESCORT_PICK);
  };
  if (destroyerJob(state, u, wars, escort, (t) => sailNear(state, u, t))) return true;
  return coverLanding(state, u, (t) => sailNear(state, u, t));
}

/**
 * A submarine's blockade (stance 'blockade', and 'auto' at war): a port of the nation it aims at first (others when
 * `only` is off), not one a hostile destroyer guards, taken from a hidden spot (goStation); it never parks off a coast
 * (it can't shell). After diving away it keeps off stations for a while (retryTick). Nothing to blockade: an 'auto'
 * submarine patrols where it is (it still hunts trade ships and transports), a 'blockade' one goes back to its post.
 */
function subBlockade(state: GameState, u: Unit, aim: number, only: boolean, recheck: boolean, ships: readonly Unit[], roam: boolean): void {
  const owners = state.map.owner;
  const guarded = (port: number): boolean => portGuarded(state, u, port, ships);
  const leave = (): void => {
    if (u.state !== 3) return;
    if (roam) settle(state, u);
    else backToPost(state, u);
  };
  if (u.state === 3 && u.station !== undefined && validBlockade(state, u, u.station) && (!only || owners[u.station] === aim)) {
    if (guarded(u.station)) {
      leave();
      return;
    }
    if (!recheck) return;
    const t = pickPort(state, u, Infinity, aim, true, guarded);
    if (t >= 0 && t !== u.station) goStation(state, u, t, roam);
    return;
  }
  if ((u.retryTick ?? 0) > state.tick) {
    leave();
    return;
  }
  const t = pickPort(state, u, Infinity, aim, only, guarded);
  if (t >= 0 && goStation(state, u, t, roam)) return;
  if (t < 0 && foesOf(state, u.owner).length) u.retryTick = state.tick + NAVY_REACH.retrySeconds * TICKS_PER_SECOND;
  leave();
}

/** Warships near an own finished port mend (NAVY_PORT_REPAIR hp/s, up to their max). */
function repairAtPort(state: GameState, u: Unit): void {
  const max = warshipMaxHp(u);
  if (u.hp >= max) return;
  const w = state.map.width;
  for (const b of buildingsOf(state, u.owner, 'port')) {
    if (b.owner !== u.owner || b.buildLeft > 0) continue;
    if (d2(b.tile % w, (b.tile / w) | 0, u.x, u.y) > 64) continue;
    u.hp = Math.min(max, u.hp + NAVY_PORT_REPAIR * NAVY_THINK_TICKS * TICK_SECONDS);
    return;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------------------------------------------

/**
 * AI nations (ai.updateAI on their decision ticks, through applyAction): give the fleet jobs. At war with a coastal
 * enemy: roles by ship id order: blockade the enemy's ports, bombard its coast near our fronts, the rest 'auto'
 * (they intercept and roam to enemy coast anywhere in their sea); admirals also hunt. Transports at sea get escorts.
 * At peace: all 'auto'.
 */
export function aiNavy(state: GameState, id: number, act: (a: Action) => ActionResult): void {
  const p = state.players[id];
  if (!p || !p.alive || p.isHuman || isTribe(p)) return;
  const fleet = state.units.filter((u) => u.type === 'warship' && u.owner === id && u.hp > 0).sort((a, b) => a.id - b.id);
  if (!fleet.length) return;
  const personality = p.personality ?? 'balanced';
  // The main enemy: the nation we fight with the most troops (either way), with a port or a coast.
  let foe = 0;
  let foeScore = 0;
  for (const a of state.attacks) {
    const other = a.attacker === id ? a.target : a.target === id ? a.attacker : 0;
    if (other <= 0 || !hostile(state, id, other)) continue;
    const t = a.troops;
    const score = (t.infantry + t.armor + t.artillery) * (isTribe(state.players[other]) ? 0.2 : 1) * (a.attacker === id ? 1 : 0.8);
    if (score > foeScore || (score === foeScore && other < foe)) {
      foe = other;
      foeScore = score;
    }
  }
  const want = new Map<WarshipStance, number[]>();
  const assign = (u: Unit, s: WarshipStance): void => {
    if (warshipStance(u) === s) return;
    let l = want.get(s);
    if (!l) want.set(s, (l = []));
    l.push(u.id);
  };
  const free = new Set(fleet.map((u) => u.id));
  // Damaged ships mend first, whatever their job: 'auto' sails a badly damaged ship to a Port of its sea and keeps a
  // damaged one there until whole (mending), instead of bombarding or blockading until it sinks.
  for (const u of fleet) {
    if (!aiNeedsRepair(state, u)) continue;
    free.delete(u.id);
    assign(u, 'auto');
  }
  // Escorts for transports at sea (one each, nearest free ships first; from Normal up a destroyer when one is in
  // reach: its sonar sweeps the lane for submarines, navalroles.ts).
  const roles = rolesOn(state, id);
  const transports = state.units.filter((u) => u.type === 'transport' && u.owner === id && u.hp > 0);
  for (const t of transports) {
    if (escortsOf(state, t.id) > 0) {
      for (const e of fleet) if (e.state === 4 && e.station === t.id) free.delete(e.id);
      continue;
    }
    let best: Unit | null = null;
    let bestD = NAVY_ESCORT_PICK * NAVY_ESCORT_PICK;
    for (const e of fleet) {
      if (!free.has(e.id) || e.state === 2) continue;
      const raw = d2(e.x, e.y, t.x, t.y);
      if (raw >= NAVY_ESCORT_PICK * NAVY_ESCORT_PICK) continue;
      const d = raw * (roles && e.variant !== 'destroyer' ? 4 : 1);
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    if (best) {
      free.delete(best.id);
      assign(best, 'escort');
    }
  }
  // From Normal up: enemy warships off our ports are met by enough of our ships to outnumber them (aiHomeDefence).
  if (aiAttackLevel(state) >= 1) aiHomeDefence(state, id, fleet, free, assign);
  const rest = fleet.filter((u) => free.has(u.id));
  const foePorts = foe ? buildingsOf(state, foe, 'port').filter((b) => b.owner === foe).length : 0;
  // A dug-in land front with the foe (trenches.ts): the patrolling ships bombard instead (they flatten coastal trenches).
  const foeDug = foe > 0 && !isTribe(state.players[foe]) ? frontTrench(state, id, foe) >= AI_NAVY_DUG_LEVEL : false;
  // From Normal up: a foe at war with Submarines keeps every other destroyer on 'auto' (they escort and sweep own
  // waters, navalroles.ts); submarines blockade only a port of the foe on their own sea (else they hunt).
  let subFoe = false;
  if (roles) for (const q of foesOf(state, id)) if (hasTech(state.players[q], 'submarines')) subFoe = true;
  const foePortTiles = roles && foe ? buildingsOf(state, foe, 'port').filter((b) => b.owner === foe).map((b) => b.tile) : [];
  for (const u of rest) {
    if (!foe) assign(u, 'auto');
    else {
      // Variants have their job (variants.ts): submarines raid trade (blockade / hunt), battleships bombard, carriers
      // stay on post (their wings strike from there).
      if (u.variant === 'submarine') {
        const portHere = !roles ? foePorts > 0 : foePortTiles.some((t) => sameWater(state.map, shipTile(state, u), t));
        assign(u, portHere && u.id % 2 === 0 ? 'blockade' : 'hunt');
        continue;
      }
      if (u.variant === 'destroyer' && subFoe && u.id % 2 === 1) {
        assign(u, 'auto');
        continue;
      }
      if (u.variant === 'battleship') {
        assign(u, 'bombard');
        continue;
      }
      if (u.variant === 'carrier') {
        assign(u, 'auto');
        continue;
      }
      // A fixed role per ship (by id), so stances don't shuffle as escorts come and go.
      const role = u.id % (personality === 'admiral' ? 4 : 3);
      if (role === 0 && foePorts > 0) assign(u, 'blockade');
      else if (role === 1) assign(u, 'bombard');
      else if (role === 3) assign(u, 'hunt');
      else assign(u, foeDug ? 'bombard' : 'auto');
    }
  }
  for (const [s, ids] of want) {
    for (let i = 0; i < ids.length; i += MAX_GROUP_UNITS) act({ type: 'setUnitStance', unitIds: ids.slice(i, i + MAX_GROUP_UNITS), stance: s });
  }
  // 'auto' ships at war find enemy coast anywhere in their sea by themselves (warshipThink): no post moves needed.
}

/** AI home waters: hostile warships within this many tiles of an own finished Port on their sea. */
export const AI_HOME_WATERS = 40;
/**
 * AI home defence (aiHomeDefence), by aiAttackLevel (Easy unused, Normal, Hard up): own ships on the intruder's sea
 * within this many tiles of it are counted and sent. Ships beyond NAVY_HUNT_DETECT gather short of it first
 * (AI_HOME_RALLY). Normal: about a minute of sailing; Hard up: the whole sea.
 */
export const AI_HOME_RECALL = [NAVY_HUNT_DETECT, 3 * NAVY_HUNT_DETECT, Infinity] as const;
/**
 * Far defenders gather this many tiles from the intruder (on their route to it) before the fight: within
 * NAVY_HUNT_DETECT, outside the 'hold' leash (WARSHIP_LEASH) they wait on there.
 */
const AI_HOME_RALLY = 140;
/** Defenders chasing a hostile warship within this many tiles of an own Port keep chasing (no release mid-fight). */
const AI_HOME_HOLD = 2 * AI_HOME_WATERS;

function finishedPorts(state: GameState, id: number): number[] {
  const ports: number[] = [];
  for (const b of buildingsOf(state, id, 'port')) if (b.owner === id && b.buildLeft <= 0) ports.push(b.tile);
  return ports;
}

/**
 * Sends AI ship u towards the intruder at water tile `at` on its sea, stopping on its route AI_HOME_RALLY tiles short
 * of the nearest of the enemy ships `foes` there (state 1, it waits there on arrival). False = no route (it waits
 * NAVY_REACH.sailRetry seconds).
 */
function sailRally(state: GameState, u: Unit, at: number, foes: readonly Unit[]): boolean {
  if ((u.retryTick ?? 0) > state.tick) return false;
  const path = waterPath(state.map, shipTile(state, u), at, undefined, FAR_SAIL_BUDGET);
  if (!path || !path.length) return sailFailed(state, u);
  const w = state.map.width;
  const r2 = AI_HOME_RALLY * AI_HOME_RALLY;
  let end = path.length - 1;
  for (let i = 0; i < path.length && end === path.length - 1; i++) {
    const x = path[i] % w;
    const y = (path[i] / w) | 0;
    for (const e of foes) {
      if (d2(x, y, e.x, e.y) <= r2) {
        end = i;
        break;
      }
    }
  }
  u.path = path.slice(0, end + 1);
  u.pathPos = 0;
  u.target = u.path[end];
  u.state = 1;
  u.station = undefined;
  u.chase = 0;
  u.chaseLost = 0;
  return true;
}

/** Hostile surface warship e (at war with `id`) near one of `ports` on its own sea: the Port it threatens (nearest), else -1. */
function threatenedPort(state: GameState, id: number, ports: readonly number[], e: Unit, r: number): number {
  if (e.type !== 'warship' || e.hp <= 0 || e.owner === id || e.variant === 'submarine' || !atWar(state, id, e.owner)) return -1;
  const w = state.map.width;
  const at = shipTile(state, e);
  let best = -1;
  let bestD = r * r;
  for (const t of ports) {
    const d = d2(t % w, (t / w) | 0, e.x, e.y);
    // A ship across land from the Port (another sea) can't blockade or shell it: not an intruder.
    if (d > bestD || (d === bestD && best >= 0 && t > best) || !sameWater(state.map, t, at)) continue;
    best = t;
    bestD = d;
  }
  return best;
}

/** Hostile surface warships (of nations at war with `id`) within AI_HOME_WATERS tiles of one of its finished Ports, on that Port's sea. */
export function aiHomeIntruders(state: GameState, id: number): number {
  const ports = finishedPorts(state, id);
  if (!ports.length) return 0;
  let n = 0;
  for (const e of state.units) if (threatenedPort(state, id, ports, e, AI_HOME_WATERS) >= 0) n++;
  return n;
}

/** The own finished Port an enemy fleet sits off (the one nearest a hostile surface warship within AI_HOME_WATERS on its sea), or -1. */
export function aiHomeThreatPort(state: GameState, id: number): number {
  const ports = finishedPorts(state, id);
  if (!ports.length) return -1;
  const w = state.map.width;
  let best = -1;
  let bestD = Infinity;
  for (const e of state.units) {
    const t = threatenedPort(state, id, ports, e, AI_HOME_WATERS);
    if (t < 0) continue;
    const d = d2(t % w, (t / w) | 0, e.x, e.y);
    if (d < bestD || (d === bestD && t < best)) {
      best = t;
      bestD = d;
    }
  }
  return best;
}

/**
 * Where AI `id` (from Normal up) orders a new warship while an enemy fleet sits off one of its Ports (ai.naval), among
 * its finished Ports `ports`. Per Port, the hostile surface warships at war on its sea within WARSHIP_DETECT_RANGE of
 * it (they would chase a new ship down there) against our surface ships already there (within NAVY_REACH.oddsRadius
 * of the Port, on its sea) plus the new one (a standard warship's strength; hp x damage against them):
 * `safe`: no such enemy; `matched`: we match them (safe ones included). Ships further away are not counted: they
 * can't join before a new ship under the enemy's guns sinks. `prefer`: on the sea of the intruder off the threatened
 * Port (a ship built on another sea never meets it), the safe Port nearest the intruder (new ships gather there until
 * aiHomeDefence can send them), else the matched one nearest it, else -1. Pure read.
 */
export function aiWarshipPorts(state: GameState, id: number, ports: readonly number[]): { prefer: number; safe: number[]; matched: number[] } {
  const w = state.map.width;
  const hostiles = state.units.filter((e) => e.type === 'warship' && e.hp > 0 && e.owner !== id && e.variant !== 'submarine' && atWar(state, id, e.owner));
  const det2 = WARSHIP_DETECT_RANGE * WARSHIP_DETECT_RANGE;
  const odds2 = NAVY_REACH.oddsRadius * NAVY_REACH.oddsRadius;
  const safe: number[] = [];
  const matched: number[] = [];
  for (const t of ports) {
    const tx = t % w;
    const ty = (t / w) | 0;
    // Strength in a gun fight: hp x damage against a surface warship (any one of them as the target).
    let ref: Unit | null = null;
    let theirs = 0;
    for (const e of hostiles) {
      if (d2(tx, ty, e.x, e.y) > det2 || !sameWater(state.map, t, shipTile(state, e))) continue;
      ref ??= e;
      theirs += e.hp * navalDamageMul(e, ref);
    }
    if (!ref) {
      safe.push(t);
      matched.push(t);
      continue;
    }
    let ours = UNITS.warship.hp;
    for (const u of state.units) {
      if (u.type !== 'warship' || u.owner !== id || u.hp <= 0 || u.variant === 'submarine' || u.variant === 'carrier') continue;
      if (d2(tx, ty, u.x, u.y) <= odds2 && sameWater(state.map, t, shipTile(state, u))) ours += u.hp * navalDamageMul(u, ref);
    }
    if (ours >= theirs) matched.push(t);
  }
  const home = aiHomeThreatPort(state, id);
  if (home < 0) return { prefer: -1, safe, matched };
  // The intruder off that Port: the hostile surface warship nearest it on its sea (not one across land).
  let t0: Unit | null = null;
  let t0D = Infinity;
  for (const e of hostiles) {
    if (!sameWater(state.map, home, shipTile(state, e))) continue;
    const d = d2(home % w, (home / w) | 0, e.x, e.y);
    if (d < t0D || (d === t0D && t0 && e.id < t0.id)) {
      t0 = e;
      t0D = d;
    }
  }
  if (!t0) return { prefer: -1, safe, matched };
  const th = t0;
  const at = shipTile(state, th);
  const nearest = (list: readonly number[]): number => {
    let best = -1;
    let bestD = Infinity;
    for (const t of list) {
      if (!sameWater(state.map, t, at)) continue;
      const d = d2(t % w, (t / w) | 0, th.x, th.y);
      if (d < bestD || (d === bestD && t < best)) {
        best = t;
        bestD = d;
      }
    }
    return best;
  };
  const s0 = nearest(safe);
  return { prefer: s0 >= 0 ? s0 : nearest(matched), safe, matched };
}

/**
 * AI fleets from Normal up (aiNavy): an enemy fleet in our home waters (hostile surface warships within AI_HOME_WATERS
 * tiles of one of our finished Ports, on its sea) is met by our free surface warships on its sea within
 * AI_HOME_RECALL tiles of the intruder nearest a Port: nearest first until their strength (hp x damage against
 * warships) matches the enemy's within NAVY_REACH.oddsRadius of that intruder, one ship more from Hard up. Weaker than
 * the enemy there with every ship in recall: no ship goes (a lone ship sent at a stronger fleet only sinks), and
 * carriers keep their post (their wings strike from there).
 * The fleet gathers first: picked ships further than NAVY_HUNT_DETECT sail on 'hold' to a point AI_HOME_RALLY tiles
 * short of the enemy fleet (sailRally) and wait there; the picked near ones keep their jobs. While ships gather, the
 * threat counts out to AI_HOME_HOLD (no flip-flop when the intruder bobs at the edge of home waters). Once the picked
 * ships within NAVY_HUNT_DETECT match the enemy they all go 'hunt', each chasing the enemy fleet's ship nearest it
 * (not a transport elsewhere on the sea): no piecemeal arrivals into a stronger fleet. Ships already on 'hunt' near
 * the intruder or chasing one of the intruders keep that job and count first, and 'hunt' or 'auto' ships chasing a
 * hostile warship within AI_HOME_HOLD tiles of a Port keep chasing, so the defence holds through the fight. A Port
 * blockaded by an unseen fleet (submarines) gets the nearest free destroyer on its sea on 'auto'
 * (navalroles.destroyerJob sweeps it with sonar).
 * Before (v55) only ships within NAVY_HUNT_DETECT were counted or sent, one by one as they came. Deterministic (ids,
 * tiles). Returns the defenders' ids.
 */
export function aiHomeDefence(state: GameState, id: number, fleet: readonly Unit[], free: Set<number>, assign: (u: Unit, s: WarshipStance) => void): number[] {
  const w = state.map.width;
  const ports = finishedPorts(state, id);
  if (!ports.length) return [];
  const level = Math.min(2, Math.max(0, aiAttackLevel(state)));
  const out: number[] = [];
  let byId: Map<number, Unit> | null = null;
  const unitById = (uid: number): Unit | undefined => {
    if (!byId) {
      byId = new Map();
      for (const q of state.units) if (q.type === 'warship') byId.set(q.id, q);
    }
    return byId.get(uid);
  };
  // Ships gathering on 'hold' (only home defence puts AI ships on it): the threat counts out to AI_HOME_HOLD, so an
  // intruder bobbing at the edge of home waters doesn't flip them between gathering and their jobs every decision.
  const threatR = fleet.some((u) => warshipStance(u) === 'hold') ? AI_HOME_HOLD : AI_HOME_WATERS;
  // The surface intruder nearest one of our Ports (on its sea) first: the gun fight.
  const meet = (): void => {
    let threat: Unit | null = null;
    let threatD = Infinity;
    const intruders: Unit[] = [];
    for (const e of state.units) {
      if (e.type !== 'warship' || e.hp <= 0 || e.owner === id || e.variant === 'submarine' || !atWar(state, id, e.owner)) continue;
      intruders.push(e);
      const t = threatenedPort(state, id, ports, e, threatR);
      if (t < 0) continue;
      const d = d2(t % w, (t / w) | 0, e.x, e.y);
      if (d < threatD || (d === threatD && threat && e.id < threat.id)) {
        threatD = d;
        threat = e;
      }
    }
    if (!threat) return;
    const th = threat;
    const at = shipTile(state, th);
    // Strength of a ship in a gun fight: its hp x its damage against surface warships (variants.ts).
    const power = (u: Unit): number => u.hp * navalDamageMul(u, th);
    const odds2 = NAVY_REACH.oddsRadius * NAVY_REACH.oddsRadius;
    // The enemy fleet there: its surface warships near the intruder, on its sea (not across land).
    const theirs: Unit[] = [];
    let foes = 0;
    for (const e of intruders) {
      if (d2(e.x, e.y, th.x, th.y) > odds2 || !sameWater(state.map, shipTile(state, e), at)) continue;
      theirs.push(e);
      foes += power(e);
    }
    const theirIds = new Set(theirs.map((e) => e.id));
    const reach2 = NAVY_HUNT_DETECT * NAVY_HUNT_DETECT;
    const recall2 = AI_HOME_RECALL[level] * AI_HOME_RECALL[level];
    const fit = (u: Unit): boolean => free.has(u.id) && u.variant !== 'submarine' && u.variant !== 'carrier' && sameWater(state.map, shipTile(state, u), at);
    const dist = (u: Unit): number => d2(u.x, u.y, th.x, th.y);
    const close = (u: Unit): boolean => dist(u) <= reach2;
    // In the fight already: hunting near the intruder, or chasing one of them. They keep the job and count first.
    const st = (u: Unit): WarshipStance => warshipStance(u);
    const core = fleet.filter((u) => fit(u) && ((st(u) === 'hunt' && close(u)) || ((st(u) === 'hunt' || st(u) === 'hold') && u.state === 2 && theirIds.has(u.chase ?? 0))));
    const inCore = new Set(core.map((u) => u.id));
    // The rest in recall, nearest first: ships gathering on 'hold' (on the way or waiting) among them.
    const spare = fleet
      .filter((u) => fit(u) && !inCore.has(u.id) && u.state !== 2 && dist(u) <= recall2)
      .sort((a, b) => dist(a) - dist(b) || a.id - b.id);
    let have = 0;
    for (const u of core) have += power(u);
    let all = have;
    for (const u of spare) all += power(u);
    if (all < foes) return;
    const picked: Unit[] = [];
    let extra = level >= 2 ? 1 : 0;
    for (const u of spare) {
      if (have >= foes) {
        if (extra <= 0) break;
        extra--;
      }
      picked.push(u);
      have += power(u);
    }
    // Together yet? The fight is joined (all near ones hunt) once the ships near the intruder match it. Until then the
    // near ones keep their jobs (or wait at the gathering point) and the far ones sail to it.
    let ready = 0;
    for (const u of core) ready += power(u);
    for (const u of picked) if (close(u)) ready += power(u);
    const together = ready >= foes;
    // Joining the fight: the defender goes for the enemy fleet (its member nearest it), not for whatever 'hunt' would
    // rank first anywhere on the sea (a transport far away), so the gathered ships arrive together. A chase on one of
    // them, or on a ship near the intruder, is kept.
    const engage = (u: Unit): void => {
      if (u.state === 2 && u.chase) {
        if (theirIds.has(u.chase)) return;
        const c = unitById(u.chase);
        if (c && c.hp > 0 && dist(c) <= reach2) return;
      }
      let best: Unit | null = null;
      let bestD = Infinity;
      for (const e of theirs) {
        const d = d2(e.x, e.y, u.x, u.y);
        if (d < bestD || (d === bestD && best && e.id < best.id)) {
          best = e;
          bestD = d;
        }
      }
      if (!best) return;
      // A chase (state 2) with no route yet: interceptStep routes it at its next scan (navy.chaseTo).
      u.state = 2;
      u.chase = best.id;
      u.chaseLost = 0;
      u.station = undefined;
      u.path = [];
      u.pathPos = 0;
      u.cargo = shipTile(state, u);
    };
    for (const u of core) {
      if (together && st(u) === 'hunt') engage(u);
      free.delete(u.id);
      out.push(u.id);
    }
    for (const u of picked) {
      const gathering = st(u) === 'hold';
      if (close(u)) {
        if (together) {
          engage(u);
          assign(u, 'hunt');
        } else if (!gathering) continue; // keeps its job until the fleet has gathered
      } else if (!(gathering && u.state === 1) && !sailRally(state, u, at, theirs)) continue; // no route (it waits sailRetry): keeps its job
      else assign(u, 'hold');
      free.delete(u.id);
      out.push(u.id);
    }
  };
  meet();
  // Ships in a fight off our ports stay in it, even when the enemy drifts out of home waters for a moment: hunters,
  // and 'auto' ships (one that guarded its Port damaged, aiGuardsPort, would else be sent back to its role mid-chase).
  const hold2 = AI_HOME_HOLD * AI_HOME_HOLD;
  for (const u of fleet) {
    if (!free.has(u.id) || u.state !== 2 || !u.chase) continue;
    const s0 = warshipStance(u);
    if (s0 !== 'hunt' && s0 !== 'auto') continue;
    const t = unitById(u.chase);
    if (!t || t.hp <= 0 || !atWar(state, id, t.owner)) continue;
    if (!ports.some((p) => d2(p % w, (p / w) | 0, t.x, t.y) <= hold2)) continue;
    free.delete(u.id);
    out.push(u.id);
  }
  // Ports blockaded by ships we can't see (no hostile surface warship near): a destroyer sweeps them.
  const near2 = AI_HOME_WATERS * AI_HOME_WATERS;
  for (const port of blockadedPorts(state, id)) {
    const px = port % w;
    const py = (port / w) | 0;
    if (state.units.some((e) => e.type === 'warship' && e.hp > 0 && e.variant !== 'submarine' && e.owner !== id && hostile(state, id, e.owner) && d2(e.x, e.y, px, py) <= near2)) continue;
    let best: Unit | null = null;
    let bestD = AI_HOME_RECALL[level] * AI_HOME_RECALL[level];
    for (const u of fleet) {
      if (!free.has(u.id) || u.variant !== 'destroyer' || u.state === 2 || !sameWater(state.map, port, shipTile(state, u))) continue;
      const d = d2(u.x, u.y, px, py);
      if (d < bestD || (d === bestD && best && u.id < best.id)) {
        best = u;
        bestD = d;
      }
    }
    if (!best) continue;
    free.delete(best.id);
    assign(best, 'auto');
    out.push(best.id);
  }
  return out;
}

/**
 * AI fleets: true when warship u should go and mend now (aiNavy puts it on 'auto', which sails it to a Port of its sea
 * and keeps it there until whole): badly damaged (under NAVY_REACH.repairBelow of its hp) with an own Port on its
 * sea, or damaged and already at a Port.
 */
export function aiNeedsRepair(state: GameState, u: Unit): boolean {
  const max = warshipMaxHp(u);
  if (u.hp >= max - 1e-9) return false;
  if (portNear(state, u)) return true;
  return u.hp < NAVY_REACH.repairBelow * max && repairPort(state, u) >= 0;
}

/** Ticks a warship order takes at the port on `site` (navy.orderWarship): faster at higher port levels. */
export function warshipBuildTicks(state: GameState, site: number, baseSeconds: number): number {
  const b = buildingAt(state, site);
  return Math.round(baseSeconds * portBuildMul(b && b.type === 'port' ? b.level : 1) * TICKS_PER_SECOND);
}
