// Mobile units: transports, warships, trade ships, bombers, fighters, rockets, atom bombs, cargo planes with
// paratroopers (DESIGN section 7).
//
// Positions are float tile coordinates (x, y of the tile; the renderer adds 0.5 for the tile centre). Effects use
// tile-centre coordinates (+0.5). Ships follow `path` (water tiles); aircraft and missiles fly straight.
//
// How each unit type uses the generic Unit fields:
//   transport  home = launch tile, target = landing tile, troops = cargo, cargo = speed (tiles/s),
//              targetOwner = owner of the landing tile at launch
//   warship    home = its port, target = current destination, cargo = patrol centre tile,
//              state 0 = patrolling around the centre, 1 = sailing to a commanded tile (becomes the new centre)
//   tradeShip  home = origin port tile, target = destination port tile, targetOwner = its owner,
//              cargo = gold paid to each owner on arrival
//   bomber     home = airfield tile, target = where it is flying now, state 0 = outbound, 1 = returning
//   rocket / atomBomb  home = silo tile, target = impact tile, targetOwner = owner of that tile at launch
//   cruiseMissile      home = the ship's tile at launch, target = impact tile, targetOwner = owner of that tile at
//                      launch, cargo = id of the ship that fired it (x, y start at the ship)
//   transportPlane     home = airfield tile, target = drop tile, troops = paratroopers (infantry),
//                      targetOwner = owner of the drop tile at launch
//   stealthBomber      home = airfield tile, target = where it is flying now, state 0 = outbound, 1 = returning,
//                      targetOwner = owner of the target at launch, cargo = 1 once the target has been warned (it is
//                      shown to the target side from then: stealthSight.ts)
// Fighters are never units: they stay stored on their airfield (Building.fighters) and intercept from there.
import { iceBlocks, inIce } from './seasons';
import {
  aircraftCap,
  airfieldRadius,
  armyTotalOf,
  buildingAt,
  buildingsOf,
  chargesReady,
  countBuildings,
  destroyBuilding,
  isDisabled,
  nextChargeIn,
  reloadTick,
  samRadius,
  useCharge,
  watchtowerRadiusOf,
} from './buildings';
import { landingBlock, launchAttack } from './combat';
import {
  ATOM_CORE_RADIUS,
  ATOM_KILL_SHARE,
  ATOM_RADIUS,
  ATOM_SILO_SLOTS,
  BOMBER_BUILDING_HIT,
  BOMBER_MIN_KILL,
  BOMBER_RADIUS,
  BOMBER_TROOP_KILL,
  BUILDINGS,
  CRUISE,
  COUNTER,
  STEALTH,
  FALLOUT_SECONDS,
  FIGHTER_COOLDOWN,
  MIN_ATTACK_TROOPS,
  NAVIGATION_TRANSPORT_SPEED,
  NUKE_OPINION_PENALTY,
  PARADROP_ARMY_SHARE_PER_LEVEL,
  PARADROP_COOLDOWN,
  PARADROP_MIN_TROOPS,
  PARADROP_RANGE,
  PARADROP_RANGE_PER_LEVEL,
  PARADROP_TROOPS_PER_LEVEL,
  PORT_LEVEL_TRADE,
  PORT_TRANSPORT_SPEED,
  ROCKET_KILL_MIN,
  ROCKET_RADIUS,
  TICK_SECONDS,
  TICKS_PER_SECOND,
  TRADE_GOLD_PER_TILE,
  ALLY_TRADE_BONUS,
  TRADE_INTERVAL,
  TRANSPORT_MAX_AT_SEA,
  TRANSPORT_PER_PORT,
  UNITS,
  WARSHIP_BOMBARD_KILL,
  DEFENSE,
  DOCTRINE_PERKS,
  WARSHIP_DAMAGE_PER_S,
  WARSHIP_RANGE,
  WARSHIP_SHELL_RANGE,
  TECHS,
} from './config';
import { stealthRevealedTo } from './stealthSight';
import { shelterPreview } from './counter';
import { antiRadarArrived, noteSamFire } from './antiRadar';
import { unitSeen } from './fog';
import { areAllied, canTrade, changeOpinion } from './diplomacy';
import { atPeace, peaceReason, unitRule } from './rules';
import { forEachInRadius, neighbors4, sameWater, waterPath, waterSearchSpent } from './grid';
import { flattenDisc } from './trenches';
import { flakCut, flakNote, shellBattery, shellBatteryTarget, stealthLost, updateBatteries, updateFlak, updateRadar } from './defense';
import { recordTileChange } from './changes';
import { addEvent, newId, setOwner } from './state';
import { onFalloutChange, ownedTilesOf } from './territory';
import { hasTech } from './tech';
import {
  interceptByCarriers,
  strategicBurn,
  techAirSpeedMul,
  techBombBuildingHit,
  techBombRadiusMul,
  techBomberExtraHp,
  techShipDamageMul,
  techTradeGoldMul,
} from './techtree';
import { chaseTargetInRange } from './navy';
import { blockadeTradeMul, warSet, onShipKilled, shellingMul, shipDamageMul, mendingInPort, warshipSpeedMul, warshipThink } from './naval2';
import { bombDivisions } from './tanks';
import { airParadropMul, airWingRange, escortAbsorbs, escortCargo, interceptBySuperiority, raid, superiorityBombMul, superiorityNote } from './airwings';
import { bomberArrived } from './airstrike';
import { doctrineLess, doctrineLever, doctrineMore, doctrinePerk } from './doctrines';
import { TROOP_TYPES, isFighterTarget, isWater } from './types';
import { airBomberExtraHp, airVariantOf, carrierFor, navalCanTarget, navalShellMul, navalShellRangeMul } from './variants';
import { gunRank } from './navalroles';
import { dropTanksParadropMul, earlyWarningMul, earlyWarningWarnMul, mineLandingLoss, nightDodges, nightEffectMul, nightRadiusMul } from './specials';
import { damageSupplyHubs } from './supplylines';
import type { ActionResult, Building, BuildingType, GameState, Troops, Unit, UnitType } from './types';

const FAIL = (reason: string): ActionResult => ({ ok: false, reason });

// ---------- tuning that config.ts leaves to this module ----------
/** Warships on patrol wander to water tiles within this many tiles of their patrol centre. */
export const WARSHIP_PATROL_RADIUS = 15;
/** Warships look for targets and shoot every this many ticks (staggered by id), with that many ticks of damage. */
const WARSHIP_FIGHT_TICKS = 5;
/** Chance per tick that an idle patrolling warship picks a new wander point (about 1 s pause on average). */
const WARSHIP_WANDER_CHANCE = 0.1;
/** Rocket troop kill: this share of the army living in the blast area (at least ROCKET_KILL_MIN, at most the army). */
export const ROCKET_TROOP_KILL = 0.25;
/** At most one 'tradeDelivered' event per human player per this many seconds. */
const TRADE_EVENT_SECONDS = 60;
/** Cached water paths between ports (terrain never changes); the cache is cleared when it grows past this. */
const PATH_CACHE_MAX = 4096;
/** New (uncached) trade route searches per tick; ports over the budget retry next tick (spreads the cost). */
const TRADE_SEARCHES_PER_TICK = 1;
/** Partner ports a port trades with (a stable subset of the reachable foreign ports). */
const TRADE_PARTNERS = 6;
/** Search effort (tiles expanded) allowed per trade route; routes that need more are treated as unreachable. */
const TRADE_SEARCH_BUDGET = 15000;
/** Search effort allowed for a transport's route (all attempts together): AIs, and humans (a click may go far). */
const TRANSPORT_SEARCH_BUDGET_AI = 25000;
const TRANSPORT_SEARCH_BUDGET_HUMAN = 300000;

// ---------- per-unit bookkeeping that does not need to live in GameState ----------
interface UnitMemo {
  /** human player ids already warned about this unit by a watchtower */
  warned: Set<number>;
}
const memos = new WeakMap<Unit, UnitMemo>();
function memo(u: Unit): UnitMemo {
  let m = memos.get(u);
  if (!m) {
    m = { warned: new Set() };
    memos.set(u, m);
  }
  return m;
}

// ---------- small helpers ----------
const zeroTroops = (): Troops => ({ infantry: 0, armor: 0, artillery: 0 });
function troopTotal(t: Troops): number {
  return t.infantry + t.armor + t.artillery;
}
function isTile(state: GameState, t: number): boolean {
  return Number.isInteger(t) && t >= 0 && t < state.map.width * state.map.height;
}
function isFinished(b: Building | undefined, owner: number, type: BuildingType): b is Building {
  return !!b && b.owner === owner && b.type === type && b.buildLeft <= 0;
}
/**
 * Price of a unit for playerId (UNITS, rounded): the Naval doctrine makes warships cheaper, the Air doctrine bombers,
 * fighters and paradrop cargo planes.
 */
export function unitCost(state: GameState, playerId: number, type: UnitType): { gold: number; iron: number; oil: number } {
  const c = UNITS[type];
  const lever = type === 'warship' ? 'warshipCost' : type === 'bomber' || type === 'fighter' || type === 'transportPlane' ? 'aircraftCost' : null;
  const k = lever ? doctrineLess(state, playerId, lever) : 1;
  return { gold: Math.round(c.gold * k), iron: Math.round(c.iron * k), oil: Math.round(c.oil * k) };
}
function canPay(state: GameState, playerId: number, type: UnitType): string | null {
  const p = state.players[playerId];
  const c = unitCost(state, playerId, type);
  if (p.gold < c.gold) return `Not enough gold (${c.gold})`;
  if (p.iron < c.iron) return `Not enough iron (${c.iron})`;
  if (p.oil < c.oil) return `Not enough oil (${c.oil})`;
  return null;
}
function pay(state: GameState, playerId: number, type: UnitType): void {
  const p = state.players[playerId];
  const c = unitCost(state, playerId, type);
  p.gold -= c.gold;
  p.iron -= c.iron;
  p.oil -= c.oil;
}
function makeUnit(state: GameState, type: UnitType, owner: number, home: number, target: number): Unit {
  const w = state.map.width;
  return {
    id: newId(state),
    type,
    owner,
    x: home % w,
    y: (home / w) | 0,
    target,
    home,
    path: [],
    pathPos: 0,
    troops: zeroTroops(),
    hp: UNITS[type].hp,
    cargo: 0,
    state: 0,
    targetOwner: 0,
  };
}
/** A new unit (not added to state.units) and its price paid: for launchers outside this file (antiRadar.ts). */
export function buyUnit(state: GameState, type: UnitType, owner: number, home: number, target: number): Unit {
  pay(state, owner, type);
  return makeUnit(state, type, owner, home, target);
}
/** Why owner cannot pay for one `type` now (null = it can). */
export function unitPriceReason(state: GameState, owner: number, type: UnitType): string | null {
  return canPay(state, owner, type);
}
/** Squared distance from a unit to a tile. */
function d2To(state: GameState, u: Unit, tile: number): number {
  const w = state.map.width;
  const dx = (tile % w) - u.x;
  const dy = ((tile / w) | 0) - u.y;
  return dx * dx + dy * dy;
}
function unitTile(state: GameState, u: Unit): number {
  return Math.round(u.y) * state.map.width + Math.round(u.x);
}
/** Water tile a ship is on (or heading to). */
function shipTile(state: GameState, u: Unit): number {
  if (u.path.length) return u.path[Math.min(u.pathPos, u.path.length - 1)];
  return unitTile(state, u);
}
/** Hostile = two different real players that are not allied. */
function hostile(state: GameState, a: number, b: number): boolean {
  return a !== b && a > 0 && b > 0 && !areAllied(state, a, b) && !atPeace(state, a, b);
}

/** Straight-line move toward a tile; returns true on arrival. */
function moveStraight(state: GameState, u: Unit, tile: number, speed: number): boolean {
  const w = state.map.width;
  const tx = tile % w;
  const ty = (tile / w) | 0;
  const dx = tx - u.x;
  const dy = ty - u.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  const step = speed * TICK_SECONDS;
  if (d <= step) {
    u.x = tx;
    u.y = ty;
    return true;
  }
  u.x += (dx / d) * step;
  u.y += (dy / d) * step;
  return false;
}
/**
 * Moves along u.path; returns true when the end of the path is reached. Sea ice (seasons.ts, winter with Season
 * effects on): a ship does not sail from open water onto ice; it waits at the edge until the ice melts. A ship already
 * in the ice when it froze sails on.
 */
function followPath(state: GameState, u: Unit, speed: number): boolean {
  const w = state.map.width;
  let step = speed * TICK_SECONDS;
  const ice = u.pathPos < u.path.length ? iceBlocks(state) : null;
  const caught = ice !== null && inIce(ice, Math.round(u.y) * w + Math.round(u.x));
  while (step > 0 && u.pathPos < u.path.length) {
    const t = u.path[u.pathPos];
    if (ice && !caught && inIce(ice, t)) break;
    const dx = (t % w) - u.x;
    const dy = ((t / w) | 0) - u.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d <= step) {
      u.x = t % w;
      u.y = (t / w) | 0;
      u.pathPos++;
      step -= d;
    } else {
      u.x += (dx / d) * step;
      u.y += (dy / d) * step;
      step = 0;
    }
  }
  return u.pathPos >= u.path.length;
}

/**
 * Kills up to `amount` units of a player's home army. infantryFirst: infantry, then artillery, then armor
 * (warship shelling hits the coast garrison); otherwise split by composition. Updates stats; returns units killed.
 */
function killTroops(state: GameState, victim: number, amount: number, killer: number, infantryFirst: boolean): number {
  if (victim <= 0 || amount <= 0) return 0;
  const p = state.players[victim];
  if (!p || !p.alive) return 0;
  const t = p.troops;
  const tot = troopTotal(t);
  const u = Math.min(amount, tot);
  if (u <= 0) return 0;
  if (infantryFirst) {
    let left = u;
    for (const k of ['infantry', 'artillery', 'armor'] as const) {
      const take = Math.min(left, t[k]);
      t[k] -= take;
      left -= take;
    }
  } else {
    for (const k of TROOP_TYPES) t[k] = Math.max(0, t[k] - (u * t[k]) / tot);
  }
  p.stats.troopsLost += u;
  if (killer > 0 && killer !== victim) state.players[killer].stats.troopsKilled += u;
  return u;
}

// ---------- water path cache (trade routes repeat) ----------
const pathCaches = new WeakMap<GameState, Map<number, number[] | null>>();
/**
 * Water path from the cache, else searched if budget.searches allows (and cached).
 * Returns undefined when the path is not cached and the budget is spent.
 */
function cachedWaterPath(state: GameState, from: number, to: number, budget: { searches: number }): number[] | null | undefined {
  let cache = pathCaches.get(state);
  if (!cache) {
    cache = new Map();
    pathCaches.set(state, cache);
  }
  const key = from * state.map.width * state.map.height + to;
  let p = cache.get(key);
  if (p === undefined) {
    if (budget.searches <= 0) return undefined;
    budget.searches--;
    if (cache.size >= PATH_CACHE_MAX) cache.clear();
    p = waterPath(state.map, from, to, undefined, TRADE_SEARCH_BUDGET);
    cache.set(key, p);
  }
  return p ? p.slice() : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Transports
// ---------------------------------------------------------------------------------------------------------------

/** Max transports a player may have at sea: base + per finished Port (+1 with Navigation). */
export function transportLimit(state: GameState, playerId: number): number {
  const p = state.players[playerId];
  if (!p) return 0;
  return TRANSPORT_MAX_AT_SEA + TRANSPORT_PER_PORT * countBuildings(state, playerId, 'port') + (hasTech(p, 'navigation') ? 1 : 0);
}
/** Transports of playerId currently at sea. */
export function transportsAtSea(state: GameState, playerId: number): number {
  let n = 0;
  for (const u of state.units) if (u.type === 'transport' && u.owner === playerId && u.hp > 0) n++;
  return n;
}
function isOwnPort(state: GameState, playerId: number, tile: number): boolean {
  return isFinished(buildingAt(state, tile), playerId, 'port');
}

/**
 * Own coastal tile with the fastest water route to `to`, with its path: the nearest own coasts on the same sea by
 * straight line (a finished own port counts as PORT_TRANSPORT_SPEED times closer) are tried with grid.waterPath.
 * Never scans the map.
 */
function findLaunchTile(state: GameState, playerId: number, to: number, budget: { left: number }): { from: number; path: number[] } | null {
  const map = state.map;
  const coast = ownedTilesOf(state, playerId, 'coast');
  if (!coast.length) return null;
  const w = map.width;
  const tx = to % w;
  const ty = (to / w) | 0;
  // The three best candidates by straight-line cost.
  const best = [-1, -1, -1];
  const cost = [Infinity, Infinity, Infinity];
  for (const c of coast) {
    if (map.owner[c] !== playerId || !sameWater(map, c, to)) continue;
    const dx = (c % w) - tx;
    const dy = ((c / w) | 0) - ty;
    const d = Math.sqrt(dx * dx + dy * dy) / (isOwnPort(state, playerId, c) ? PORT_TRANSPORT_SPEED : 1);
    if (d >= cost[2]) continue;
    let k = 2;
    while (k > 0 && d < cost[k - 1]) {
      cost[k] = cost[k - 1];
      best[k] = best[k - 1];
      k--;
    }
    cost[k] = d;
    best[k] = c;
  }
  for (const c of best) {
    if (c < 0 || budget.left <= 0) continue;
    const path = budgetedPath(map, c, to, budget);
    if (path) return { from: c, path };
  }
  return null;
}

/** waterPath with a shared search budget (tiles expanded) that it uses up. */
function budgetedPath(map: GameState['map'], from: number, to: number, budget: { left: number }): number[] | null {
  const before = waterSearchSpent();
  const path = waterPath(map, from, to, undefined, budget.left);
  budget.left -= waterSearchSpent() - before;
  return path;
}

/** from: an own coastal tile (a Port tile gives the port bonus), to: a coastal land tile of anyone but you/allies (or neutral). */
export function launchTransport(state: GameState, playerId: number, from: number, to: number, troops: Troops): ActionResult {
  const p = state.players[playerId];
  if (!p || playerId === 0 || !p.alive) return FAIL('No such player');
  const map = state.map;
  if (!isTile(state, to)) return FAIL('Invalid tile');
  if (isWater(map.terrain[to]) || !map.coastal[to]) return FAIL('Transports must land on a coastal land tile');
  const target = map.owner[to];
  if (target === playerId) return FAIL('That is your own land');
  if (target !== 0 && areAllied(state, playerId, target)) return FAIL('You cannot invade an ally');
  const peace = peaceReason(state, playerId, target);
  if (peace) return FAIL(peace);

  const sent = zeroTroops();
  for (const k of TROOP_TYPES) {
    const v = troops?.[k];
    sent[k] = typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
    if (sent[k] > p.troops[k] + 1e-6) return FAIL(`Not enough ${k}`);
    sent[k] = Math.min(sent[k], p.troops[k]);
  }
  if (troopTotal(sent) < MIN_ATTACK_TROOPS) return FAIL(`Send at least ${MIN_ATTACK_TROOPS} troops`);
  const limit = transportLimit(state, playerId);
  if (transportsAtSea(state, playerId) >= limit) return FAIL(`At most ${limit} transports at sea (Ports raise the limit)`);

  // Launch site: the given own coastal tile if it reaches the target, else the best own coastal tile.
  let route: { from: number; path: number[] } | null = null;
  // No port and no gold: no route search at all.
  if (p.gold < UNITS.transport.gold && countBuildings(state, playerId, 'port') === 0) return FAIL(`Not enough gold (${UNITS.transport.gold})`);
  const budget = { left: p.isHuman ? TRANSPORT_SEARCH_BUDGET_HUMAN : TRANSPORT_SEARCH_BUDGET_AI };
  if (isTile(state, from) && map.owner[from] === playerId && map.coastal[from]) {
    const path = budgetedPath(map, from, to, budget);
    if (path) route = { from, path };
  }
  route ??= findLaunchTile(state, playerId, to, budget);
  if (!route) return FAIL('No sea route from your coast to there');

  const fromPort = isOwnPort(state, playerId, route.from);
  if (!fromPort) {
    if (p.gold < UNITS.transport.gold) return FAIL(`Not enough gold (${UNITS.transport.gold})`);
    p.gold -= UNITS.transport.gold;
  }
  for (const k of TROOP_TYPES) p.troops[k] = Math.max(0, p.troops[k] - sent[k]);

  const u = makeUnit(state, 'transport', playerId, route.from, to);
  u.path = route.path;
  u.troops = sent;
  u.cargo =
    UNITS.transport.speed *
    (fromPort ? PORT_TRANSPORT_SPEED : 1) *
    (hasTech(p, 'navigation') ? NAVIGATION_TRANSPORT_SPEED : 1) *
    doctrineMore(state, playerId, 'transportSpeed');
  u.hp += doctrineLever(state, playerId, 'transportHp'); // Naval: harder to sink
  u.targetOwner = target;
  state.units.push(u);
  return { ok: true };
}

/**
 * The force cannot land here (combat.landingBlock: blitz-held land, a protected nation): the troops come home
 * unharmed and an event says why. True when that happened.
 */
function turnedBack(state: GameState, u: Unit, troops: Troops, who: 'landing' | 'paratroopers'): boolean {
  const owner = state.map.owner[u.target];
  const why = owner === u.owner ? '' : landingBlock(state, owner, u.target);
  if (!why) return false;
  const p = state.players[u.owner];
  for (const k of TROOP_TYPES) p.troops[k] += troops[k];
  addEvent(state, 'info', `${p.name}'s ${who} turned back: ${why}. The troops came home`, [u.owner, owner], u.target);
  return true;
}

/** Transport reached the water next to its landing tile. */
function landTransport(state: GameState, u: Unit): void {
  const map = state.map;
  const p = state.players[u.owner];
  const tile = u.target;
  const owner = map.owner[tile];
  const troops = u.troops;
  u.troops = zeroTroops();
  u.hp = 0;
  if (owner === u.owner || (owner !== 0 && (areAllied(state, u.owner, owner) || atPeace(state, u.owner, owner)))) {
    // Became own or allied land on the way (or a nation's during peace time): the troops just come home.
    for (const k of TROOP_TYPES) p.troops[k] += troops[k];
    return;
  }
  if (turnedBack(state, u, troops, 'landing')) return;
  u.troops = troops;
  mineLandingLoss(state, u); // Naval Mines (specials.ts): invasions through a minefield lose troops
  u.troops = zeroTroops();
  const res = launchAttack(state, u.owner, tile, troops, true);
  if (!res.ok) {
    // Own/allied land was handled above, so a failure means the landing was repelled (combat counted the losses).
    addEvent(state, 'unitLost', `${p.name}'s landing was repelled`, owner ? [u.owner, owner] : [u.owner], tile);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Warships
// ---------------------------------------------------------------------------------------------------------------

export function buildWarship(state: GameState, playerId: number, portTile: number): ActionResult {
  const p = state.players[playerId];
  if (!p || playerId === 0 || !p.alive) return FAIL('No such player');
  if (!isTile(state, portTile)) return FAIL('Invalid tile');
  const port = buildingAt(state, portTile);
  const ruled = unitRule(state, 'warship');
  if (ruled) return FAIL(ruled);
  if (!isFinished(port, playerId, 'port')) return FAIL('Warships are built at a finished Port of yours');
  if (!hasTech(p, 'navigation')) return FAIL('Needs research: Navigation');
  const bad = canPay(state, playerId, 'warship');
  if (bad) return FAIL(bad);
  const nb: number[] = [];
  const k = neighbors4(state.map, portTile, nb);
  let water = -1;
  for (let q = 0; q < k && water < 0; q++) if (isWater(state.map.terrain[nb[q]])) water = nb[q];
  if (water < 0) return FAIL('This port has no open water');
  pay(state, playerId, 'warship');
  const u = makeUnit(state, 'warship', playerId, portTile, water);
  const w = state.map.width;
  u.x = water % w;
  u.y = (water / w) | 0;
  u.path = [water];
  u.pathPos = 1;
  u.cargo = water;
  state.units.push(u);
  return { ok: true };
}

/**
 * A warship of `owner` appears on water tile `water` (home = the port tile), patrolling there. Used by queued orders
 * (navy.ts) and the owner console.
 */
export function spawnWarshipAt(state: GameState, owner: number, port: number, water: number): Unit {
  const u = makeUnit(state, 'warship', owner, port, water);
  const w = state.map.width;
  u.x = water % w;
  u.y = (water / w) | 0;
  u.path = [water];
  u.pathPos = 1;
  u.cargo = water;
  state.units.push(u);
  return u;
}

export function moveWarship(state: GameState, playerId: number, unitId: number, tile: number): ActionResult {
  const u = state.units.find((q) => q.id === unitId);
  if (!u || u.type !== 'warship' || u.owner !== playerId || u.hp <= 0) return FAIL('No such warship');
  if (!isTile(state, tile)) return FAIL('Invalid tile');
  const map = state.map;
  if (!isWater(map.terrain[tile]) && !map.coastal[tile]) return FAIL('Warships sail on water');
  const budget = state.players[playerId].isHuman ? TRANSPORT_SEARCH_BUDGET_HUMAN : TRANSPORT_SEARCH_BUDGET_AI;
  const path = waterPath(map, shipTile(state, u), tile, undefined, budget);
  if (!path) return FAIL('Your warship cannot reach there');
  u.path = path;
  u.pathPos = 0;
  u.target = path[path.length - 1];
  u.state = 1;
  u.chase = 0;
  u.chaseLost = 0;
  return { ok: true };
}

/** Picks a random reachable water tile near the patrol centre. */
function wander(state: GameState, u: Unit): void {
  const map = state.map;
  const w = map.width;
  // Far from its post (a chase or a station trip cut short): it patrols where it is (its post moves here); a route
  // back within the patrol search would only fail, at a cost, every time.
  const here = shipTile(state, u);
  if (d2Tiles(state, here, u.cargo) > 4 * WARSHIP_PATROL_RADIUS * WARSHIP_PATROL_RADIUS) u.cargo = here;
  const cx = u.cargo % w;
  const cy = (u.cargo / w) | 0;
  const r = WARSHIP_PATROL_RADIUS;
  for (let tries = 0; tries < 6; tries++) {
    const x = cx + Math.round((state.rng() * 2 - 1) * r);
    const y = cy + Math.round((state.rng() * 2 - 1) * r);
    if (x < 0 || y < 0 || x >= w || y >= map.height) continue;
    const t = y * w + x;
    if (!isWater(map.terrain[t]) || (x - cx) * (x - cx) + (y - cy) * (y - cy) > r * r) continue;
    const path = waterPath(map, shipTile(state, u), t, 3 * r, 4000);
    if (!path) continue;
    u.path = path;
    u.pathPos = 0;
    u.target = t;
    return;
  }
}

function isShip(u: Unit): boolean {
  return u.type === 'transport' || u.type === 'warship' || u.type === 'tradeShip';
}

/** Ship lost to a warship: troops aboard die, event. */
function sinkUnit(state: GameState, u: Unit, killer: number): void {
  u.hp = 0;
  const p = state.players[u.owner];
  const aboard = troopTotal(u.troops);
  if (aboard > 0) {
    p.stats.troopsLost += aboard;
    state.players[killer].stats.troopsKilled += aboard;
    u.troops = zeroTroops();
  }
  state.effects.push({ kind: 'explosion', x: u.x + 0.5, y: u.y + 0.5, radius: 1.5, tick: state.tick });
  const kp = state.players[killer];
  // Trade ships sink often; only tell humans about theirs (the event log is shared and capped).
  if (u.type === 'tradeShip' && !p.isHuman && !kp.isHuman) return;
  const what = u.type === 'transport' ? `transport with ${Math.round(aboard)} troops` : UNITS[u.type].name.toLowerCase();
  addEvent(state, 'unitLost', `${p.name} lost a ${what} to ${kp.name}'s warship`, [u.owner, killer], unitTile(state, u));
}

/** Players with an attack running against each other, as a*1024+b in both orders. */
function warPairs(state: GameState): Set<number> {
  // Running attacks plus the recent-war memory (naval2.ts), so fleets keep working between two attacks.
  return warSet(state);
}

function updateWarship(state: GameState, u: Unit, ships: Unit[], wars: Set<number>): void {
  // Auto-intercept (navy.ts): a patrolling ship may leave its post to chase an enemy ship (state 2), then return.
  // Stances (naval2.ts): auto / hunt intercept (navy.interceptStep), escort, bombard and blockade stations.
  warshipThink(state, u, ships, wars);
  // Movement: sail to the commanded point, then patrol around it.
  if (followPath(state, u, UNITS.warship.speed * doctrineMore(state, u.owner, 'warshipSpeed') * warshipSpeedMul(u))) {
    if (u.state === 1) {
      u.state = 0;
      u.cargo = shipTile(state, u);
    } else if (u.state === 0 && !mendingInPort(state, u) && state.rng() < WARSHIP_WANDER_CHANCE) {
      wander(state, u);
    }
  }

  // Fighting is resolved every WARSHIP_FIGHT_TICKS ticks per ship (staggered by id) with that many ticks of damage:
  // the same totals, a fraction of the cost with hundreds of ships at sea.
  if ((state.tick + u.id) % WARSHIP_FIGHT_TICKS !== 0) return;
  const dt = TICK_SECONDS * WARSHIP_FIGHT_TICKS;
  const navalPerk = doctrinePerk(state, u.owner, 'naval');
  // Naval level 3: warships repair at sea.
  if (navalPerk && u.hp < UNITS.warship.hp) u.hp = Math.min(UNITS.warship.hp, u.hp + DOCTRINE_PERKS.naval.warshipRepair * dt);
  // Shoot the nearest hostile ship in range, by its type's preference (navalroles.gunRank: submarines go for
  // transports and trade ships, destroyers for submarines). Trade ships bound for us or an ally are left alone.
  let target: Unit | null = null;
  let bestD = WARSHIP_RANGE * WARSHIP_RANGE;
  let bestRank = 99;
  for (const s of ships) {
    if (s === u || s.hp <= 0 || !hostile(state, u.owner, s.owner)) continue;
    if (s.type === 'tradeShip' && (s.targetOwner === u.owner || areAllied(state, s.targetOwner, u.owner))) continue;
    const dx = s.x - u.x;
    const dy = s.y - u.y;
    const d = dx * dx + dy * dy;
    if (d > WARSHIP_RANGE * WARSHIP_RANGE) continue;
    const rank = gunRank(u, s);
    if (rank > bestRank || (rank === bestRank && d > bestD)) continue;
    if (!navalCanTarget(state, u, s)) continue; // hidden submarines (variants.ts)
    bestD = d;
    bestRank = rank;
    target = s;
  }
  // A chasing ship shoots the ship it chases once it is in range.
  const chased = chaseTargetInRange(u, ships, WARSHIP_RANGE);
  if (chased && navalCanTarget(state, u, chased)) target = chased;
  const showShot = (state.tick + u.id) % (WARSHIP_FIGHT_TICKS * 2) === 0;
  if (target) {
    // Submarines (techtree.ts); veterancy and escorts (naval2.ts)
    target.hp -= WARSHIP_DAMAGE_PER_S * dt * techShipDamageMul(state, u.owner) * shipDamageMul(state, u, target);
    if (showShot) state.effects.push({ kind: 'shot', x: u.x + 0.5, y: u.y + 0.5, x2: target.x + 0.5, y2: target.y + 0.5, radius: 0.5, tick: state.tick });
    if (target.hp <= 1e-9) {
      // Veterancy; trade ships of a blockaded nation are captured (cargo to us) (naval2.ts).
      onShipKilled(state, u, target);
      sinkUnit(state, target, u.owner);
    }
    return;
  }

  // No ship to fight: shell the nearest coast within half range of a player we are at war with.
  if (!wars.size || navalShellMul(u) <= 0) return; // submarines never shell (variants.ts)
  const map = state.map;
  const w = map.width;
  const reach = WARSHIP_SHELL_RANGE * navalShellRangeMul(state, u); // battleships reach further
  // Coastal Batteries (defense.ts): AI ships and a player's auto / bombard ships silence a battery in reach first.
  const bat = shellBatteryTarget(state, u, reach, wars);
  if (bat) {
    const amount = shellingMul(state, u, dt) * dt;
    killTroops(state, bat.owner, WARSHIP_BOMBARD_KILL * (navalPerk ? DOCTRINE_PERKS.naval.shelling : 1) * amount, u.owner, true);
    shellBattery(state, u, bat, amount);
    if (showShot) state.effects.push({ kind: 'shot', x: u.x + 0.5, y: u.y + 0.5, x2: (bat.tile % w) + 0.5, y2: ((bat.tile / w) | 0) + 0.5, radius: 0.5, tick: state.tick });
    return;
  }
  let bestTile = -1;
  let bestDist = Infinity;
  forEachInRadius(map, unitTile(state, u), reach, (i, d) => {
    if (d >= bestDist || !map.coastal[i]) return;
    const o = map.owner[i];
    if (o === 0 || o === u.owner || !wars.has(u.owner * 1024 + o) || areAllied(state, u.owner, o) || atPeace(state, u.owner, o)) return;
    bestDist = d;
    bestTile = i;
  });
  if (bestTile < 0) return;
  // The 'bombard' stance shells harder; shelling earns veterancy (naval2.ts).
  killTroops(state, map.owner[bestTile], WARSHIP_BOMBARD_KILL * (navalPerk ? DOCTRINE_PERKS.naval.shelling : 1) * shellingMul(state, u, dt) * dt, u.owner, true);
  if (showShot) {
    state.effects.push({ kind: 'shot', x: u.x + 0.5, y: u.y + 0.5, x2: (bestTile % w) + 0.5, y2: ((bestTile / w) | 0) + 0.5, radius: 0.5, tick: state.tick });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Trade ships
// ---------------------------------------------------------------------------------------------------------------

const tradeEventTick = new WeakMap<GameState, Map<number, number>>();

/**
 * Port timer ran out: send a trade ship to a random reachable foreign port (allies weighted x2).
 * Returns false when the route search budget for this tick is spent (the caller retries next tick).
 */
function sendTradeShip(state: GameState, port: Building, ports: Building[], busy: Set<number>, budget: { searches: number }): boolean {
  if (busy.has(port.id)) return true; // one trade ship at sea per port
  // Each port trades with a stable handful of partner ports on its sea (the lowest hash of the pair), so the
  // number of distinct routes stays small and their paths stay cached, whatever the number of ports.
  const picks: { b: Building; h: number }[] = [];
  for (const other of ports) {
    if (other.owner === port.owner || !canTrade(state, port.owner, other.owner)) continue;
    if (!sameWater(state.map, port.tile, other.tile)) continue;
    let h = Math.imul(port.id * 73856093 ^ other.id * 19349663, 0x9e3779b1);
    h = (h ^ (h >>> 15)) >>> 0;
    picks.push({ b: other, h });
  }
  picks.sort((x, y) => x.h - y.h || x.b.id - y.b.id);
  if (picks.length > TRADE_PARTNERS) picks.length = TRADE_PARTNERS;
  const cands: Building[] = [];
  const weights: number[] = [];
  let sum = 0;
  for (const { b: other } of picks) {
    const wgt = areAllied(state, port.owner, other.owner) ? 2 : 1;
    cands.push(other);
    weights.push(wgt);
    sum += wgt;
  }
  // A few weighted draws; unreachable ports (other oceans) are dropped from the draw.
  for (let tries = 0; tries < 4 && cands.length; tries++) {
    let r = state.rng() * sum;
    let k = 0;
    while (k < cands.length - 1 && r >= weights[k]) r -= weights[k++];
    const dest = cands[k];
    const path = cachedWaterPath(state, port.tile, dest.tile, budget);
    if (path === undefined) return false;
    if (!path) {
      sum -= weights[k];
      cands.splice(k, 1);
      weights.splice(k, 1);
      continue;
    }
    const u = makeUnit(state, 'tradeShip', port.owner, port.tile, dest.tile);
    u.path = path;
    u.targetOwner = dest.owner;
    u.cargo = path.length * TRADE_GOLD_PER_TILE * (1 + PORT_LEVEL_TRADE * (port.level - 1));
    state.units.push(u);
    busy.add(port.id);
    return true;
  }
  return true;
}

/**
 * Gold to both owners (stats.goldEarned; the Merchant doctrine's tradeGold on top for its holder); a
 * 'tradeDelivered' event for humans at most once a minute.
 */
function deliverTrade(state: GameState, u: Unit): void {
  u.hp = 0;
  let last = tradeEventTick.get(state);
  if (!last) {
    last = new Map();
    tradeEventTick.set(state, last);
  }
  for (const id of u.targetOwner === u.owner ? [u.owner] : [u.owner, u.targetOwner]) {
    const p = state.players[id];
    if (!p || id === 0 || !p.alive) continue;
    // Allies trade on better terms (ALLY_TRADE_BONUS).
    const allied = u.targetOwner !== u.owner && areAllied(state, u.owner, u.targetOwner);
    const gold =
      u.cargo * doctrineMore(state, id, 'tradeGold') * (allied ? 1 + ALLY_TRADE_BONUS : 1) * techTradeGoldMul(state, id) * // Free Trade
      blockadeTradeMul(state, id, id === u.owner ? u.home : u.target); // a blockaded port earns less (naval2.ts)
    p.gold += gold;
    p.stats.goldEarned += gold;
    if (!p.isHuman) continue;
    const prev = last.get(id);
    if (prev !== undefined && state.tick - prev < TRADE_EVENT_SECONDS * TICKS_PER_SECOND) continue;
    last.set(id, state.tick);
    const partner = state.players[id === u.owner ? u.targetOwner : u.owner];
    addEvent(state, 'tradeDelivered', `Trade with ${partner?.name ?? 'a partner'} earned ${Math.round(gold)} gold`, [id], u.target);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Aircraft
// ---------------------------------------------------------------------------------------------------------------

/** Aircraft stored at an airfield plus its bombers out flying. */
function aircraftAt(state: GameState, b: Building): number {
  let n = b.bombers + b.fighters;
  for (const u of state.units) if (u.type === 'bomber' && u.home === b.tile && u.owner === b.owner && u.hp > 0) n++;
  return n;
}

/** Adds a stored bomber/fighter to an airfield (pay gold/iron/oil, at most aircraftCap: 6 per airfield level). */
export function buildAircraft(state: GameState, playerId: number, airfieldTile: number, kind: 'bomber' | 'fighter'): ActionResult {
  const p = state.players[playerId];
  if (!p || playerId === 0 || !p.alive) return FAIL('No such player');
  if (kind !== 'bomber' && kind !== 'fighter') return FAIL('Invalid aircraft');
  const ruled = unitRule(state, kind);
  if (ruled) return FAIL(ruled);
  if (!isTile(state, airfieldTile)) return FAIL('Invalid tile');
  const b = buildingAt(state, airfieldTile);
  if (!isFinished(b, playerId, 'airfield')) return FAIL('Aircraft are built at a finished Airfield of yours');
  const tech = UNITS[kind].tech;
  if (tech && !hasTech(p, tech)) return FAIL(`Needs research: ${TECHS[tech].name}`);
  if (aircraftAt(state, b) >= aircraftCap(b)) return FAIL(`This airfield holds at most ${aircraftCap(b)} aircraft (upgrade it for more)`);
  const bad = canPay(state, playerId, kind);
  if (bad) return FAIL(bad);
  pay(state, playerId, kind);
  if (kind === 'bomber') b.bombers++;
  else b.fighters++;
  return { ok: true };
}

/** Sends one stored bomber from the airfield to tile (enemy, not allied). */
export function launchBomber(state: GameState, playerId: number, airfieldTile: number, tile: number): ActionResult {
  const p = state.players[playerId];
  if (!p || playerId === 0 || !p.alive) return FAIL('No such player');
  if (!isTile(state, airfieldTile) || !isTile(state, tile)) return FAIL('Invalid tile');
  const b = buildingAt(state, airfieldTile);
  if (!isFinished(b, playerId, 'airfield')) return FAIL('Bombers fly from a finished Airfield of yours');
  if (b.bombers < 1) return FAIL('No bombers at this airfield');
  const target = state.map.owner[tile];
  if (target === 0) return FAIL('Nobody to bomb there');
  if (target === playerId) return FAIL('That is your own land');
  if (!state.players[target]?.alive) return FAIL('That nation is gone');
  if (areAllied(state, playerId, target)) return FAIL('You cannot bomb an ally');
  const peace = peaceReason(state, playerId, target);
  if (peace) return FAIL(peace);
  // Reach: the airfield's mission range (heavy bombers, Drop Tanks), or an own carrier near the aim (airwings.ts).
  const range = airWingRange(b, state);
  if (d2Tiles(state, airfieldTile, tile) > range * range && !carrierFor(state, playerId, tile)) return FAIL(`Too far from this airfield (reach ${Math.round(range)} tiles)`);
  b.bombers--;
  const u = makeUnit(state, 'bomber', playerId, airfieldTile, tile);
  if (doctrinePerk(state, playerId, 'air')) u.hp += DOCTRINE_PERKS.air.bomberExtraHp; // Air level 3: takes an extra hit
  u.hp += techBomberExtraHp(state, playerId); // Jet Engines (techtree.ts)
  u.hp += airBomberExtraHp(state, playerId); // heavy bombers (variants.ts)
  const airV = airVariantOf(state, playerId);
  if (airV) u.variant = airV;
  u.targetOwner = target;
  state.units.push(u);
  return { ok: true };
}

/** What a bomb drop did (airstrike.ts adds it to the airfield's last result). */
export interface DropResult {
  buildings: number;
  kills: number;
  gold: number;
  /** the victim's fighters guarded the aim (air superiority: less damage) */
  guarded?: boolean;
}

/** "2 buildings destroyed", "1 building damaged" (a supply hub the bombs hurt but left standing) or both. */
export function buildingsHit(destroyed: number, damaged: number): string {
  const n = (k: number): string => `${k} building${k === 1 ? '' : 's'}`;
  if (!damaged) return `${n(destroyed)} destroyed`;
  return destroyed ? `${n(destroyed)} destroyed, ${damaged} damaged` : `${n(damaged)} damaged`;
}

/**
 * Bombs fall (the raid part of a strike, airstrike.ts): each hostile building in BOMBER_RADIUS (x Strategic Bombing,
 * x Night Bombing, x `radiusMul`) is destroyed with BOMBER_BUILDING_HIT chance (x payload); each hostile player with
 * land there loses max(BOMBER_MIN_KILL x their share of the hit land, BOMBER_TROOP_KILL x army x tiles hit / their
 * tiles) troops (x payload), capped at their army. Works off the centre tile's owner: a scattered night drop still
 * hits the enemy land in the radius.
 */
export function dropBombs(state: GameState, u: Unit, radiusMul = 1, payload = 1, stealth = false): DropResult {
  const map = state.map;
  const tile = u.target;
  const w = map.width;
  const out: DropResult = { buildings: 0, kills: 0, gold: 0 };
  // Strategic Bombing (techtree.ts); Night Bombing (specials.ts): smaller, weaker
  const night = nightEffectMul(state, u.owner) * payload;
  const bombR = BOMBER_RADIUS * techBombRadiusMul(state, u.owner) * nightRadiusMul(state, u.owner) * radiusMul;
  const hitChance = Math.min(1, techBombBuildingHit(state, u.owner, BOMBER_BUILDING_HIT) * night);
  state.effects.push({ kind: 'explosion', x: (tile % w) + 0.5, y: ((tile / w) | 0) + 0.5, radius: bombR, tick: state.tick });
  let destroyed = 0;
  const hit = new Map<number, number>(); // hostile owner -> tiles in radius
  // Air superiority (airwings.ts): a nation whose fighters guard the aim takes this much of the bombs (per owner);
  // flak wear (defense.ts) cuts it further, never below DEFENSE.flakEffectFloor.
  const guard = new Map<number, number>();
  const sup = new Map<number, number>();
  const guardOf = (o: number): number => {
    let g = guard.get(o);
    if (g === undefined) {
      const s0 = superiorityBombMul(state, u.owner, o, tile);
      sup.set(o, s0);
      guard.set(o, (g = flakCut(u, s0)));
    }
    return g;
  };
  let hitTiles = 0;
  const targets: Building[] = [];
  forEachInRadius(map, tile, bombR, (i) => {
    const o = map.owner[i];
    if (!hostile(state, u.owner, o) || !state.players[o]?.alive) return;
    hit.set(o, (hit.get(o) ?? 0) + 1);
    hitTiles++;
    const b = buildingAt(state, i);
    if (b && hostile(state, u.owner, b.owner)) targets.push(b);
  });
  // Guards first (a guarding airfield hit by this very bomb still guarded it), then the buildings in the same order.
  for (const o of hit.keys()) guardOf(o);
  for (const b of targets) guardOf(b.owner);
  for (const b of targets) {
    if (state.rng() < hitChance * guardOf(b.owner)) {
      destroyBuilding(state, b);
      destroyed++;
    }
  }
  const damaged = damageSupplyHubs(state, u.owner, tile, bombR); // supply hubs still standing in the blast are damaged (supplylines.ts)
  if (!hitTiles) return out;
  let killed = 0;
  for (const [o, n] of hit) {
    const p = state.players[o];
    const share = n / Math.max(1, p.tiles);
    const kill = Math.max((BOMBER_MIN_KILL * n) / hitTiles, BOMBER_TROOP_KILL * troopTotal(p.troops) * share) * night * guardOf(o);
    killed += killTroops(state, o, kill, u.owner, false);
  }
  // Tank divisions caught in the blast lose troops (tanks.ts).
  bombDivisions(state, u.owner, tile);
  const burnt = strategicBurn(state, u.owner, hit.keys(), guardOf); // Strategic Bombing: gold and iron burn
  const me = state.players[u.owner];
  let victim = map.owner[tile];
  if (!hit.has(victim)) victim = [...hit.keys()].sort((a, b) => (hit.get(b) ?? 0) - (hit.get(a) ?? 0) || a - b)[0];
  guardOf(victim);
  const guarded = (sup.get(victim) ?? 1) < 1;
  const head = stealth ? `Stealth strike by ${me.name} on ${state.players[victim].name}` : `${me.name} bombed ${state.players[victim].name}`;
  const msg = `${head}: ${buildingsHit(destroyed, damaged)}, ${Math.round(killed)} troops killed${burnt >= 1 ? `, ${Math.round(burnt)} gold burnt` : ''}${guarded ? superiorityNote() : ''}${flakNote(u)}`;
  addEvent(state, 'bombing', msg, [u.owner, ...hit.keys()], tile);
  out.buildings = destroyed;
  out.kills = killed;
  out.gold = burnt;
  out.guarded = guarded;
  return out;
}

/** The arrival of a bomber over its aim is handled by airstrike.bomberArrived (re-aim, scatter, strike). */

/** Bomber back over its airfield: stored again, or lost if the airfield is gone or taken. */
function bomberHome(state: GameState, u: Unit): void {
  u.hp = 0;
  const b = buildingAt(state, u.home);
  if (b && b.type === 'airfield' && b.owner === u.owner) b.bombers++;
  else addEvent(state, 'unitLost', `${state.players[u.owner].name} lost a bomber: its airfield is gone`, [u.owner], u.home);
}

// ---------------------------------------------------------------------------------------------------------------
// Paratroopers
// ---------------------------------------------------------------------------------------------------------------

/** How far an airfield can drop paratroopers (straight line, tiles); with the game state also the Air doctrine's reach. */
export function paradropRange(b: Building, state?: GameState): number {
  const base = PARADROP_RANGE + PARADROP_RANGE_PER_LEVEL * (b.level - 1);
  return state ? Math.round(base * doctrineMore(state, b.owner, 'paradropRange') * dropTanksParadropMul(state, b.owner)) : base; // Drop Tanks (specials.ts)
}

/** Most troops one drop from this airfield may carry: level x max(PARADROP_TROOPS_PER_LEVEL, share of the army). */
export function paradropMaxTroops(state: GameState, playerId: number, b: Building): number {
  const army = armyTotalOf(state, playerId);
  // x more aircraft stationed = bigger drops (air wings, airwings.ts)
  return Math.floor(Math.max(1, b.level) * Math.max(PARADROP_TROOPS_PER_LEVEL, PARADROP_ARMY_SHARE_PER_LEVEL * army) * airParadropMul(b));
}

/**
 * Checks a paradrop order (for the client's preview too): Flight, a finished own airfield that is ready
 * (Building.dropCooldown), an enemy or neutral land tile (not allied) within paradropRange, PARADROP_MIN_TROOPS ..
 * paradropMaxTroops infantry at home, and the cargo plane's price (UNITS.transportPlane).
 */
export function canParadrop(state: GameState, playerId: number, airfieldTile: number, tile: number, troops: number): ActionResult {
  const p = state.players[playerId];
  if (!p || playerId === 0 || !p.alive) return FAIL('No such player');
  if (!isTile(state, airfieldTile) || !isTile(state, tile)) return FAIL('Invalid tile');
  const ruled = unitRule(state, 'paradrop');
  if (ruled) return FAIL(ruled);
  if (!hasTech(p, 'flight')) return FAIL('Needs research: Flight');
  const b = buildingAt(state, airfieldTile);
  if (!isFinished(b, playerId, 'airfield')) return FAIL('Paratroopers fly from a finished Airfield of yours');
  if (b.dropCooldown > 0) return FAIL(`This airfield is getting the next drop ready (${Math.ceil(b.dropCooldown)} s)`);
  const map = state.map;
  if (isWater(map.terrain[tile])) return FAIL('Paratroopers must land on land');
  const target = map.owner[tile];
  if (target === playerId) return FAIL('That is your own land');
  if (target !== 0 && !state.players[target]?.alive) return FAIL('That nation is gone');
  if (target !== 0 && areAllied(state, playerId, target)) return FAIL('You cannot attack an ally');
  const peace = peaceReason(state, playerId, target);
  if (peace) return FAIL(peace);
  const range = paradropRange(b, state);
  if (d2Tiles(state, airfieldTile, tile) > range * range) return FAIL(`Too far: this airfield reaches ${range} tiles`);
  if (typeof troops !== 'number' || !Number.isFinite(troops) || troops < PARADROP_MIN_TROOPS) {
    return FAIL(`Drop at least ${PARADROP_MIN_TROOPS} troops`);
  }
  const max = paradropMaxTroops(state, playerId, b);
  if (troops > max + 1e-6) return FAIL(`At most ${max} troops per drop from this airfield`);
  if (troops > p.troops.infantry + 1e-6) return FAIL('Not enough infantry at home');
  const bad = canPay(state, playerId, 'transportPlane');
  if (bad) return FAIL(bad);
  return { ok: true };
}

/** Squared straight-line distance between two tiles. */
function d2Tiles(state: GameState, a: number, b: number): number {
  const w = state.map.width;
  const dx = (a % w) - (b % w);
  const dy = ((a / w) | 0) - ((b / w) | 0);
  return dx * dx + dy * dy;
}

/**
 * Paradrop (Action 'paradrop'): pays, takes the infantry from the pool now and sends a cargo plane from the airfield
 * straight to the tile (interceptable like a bomber). The airfield waits PARADROP_COOLDOWN seconds for the next drop.
 * The target is warned ('paradrop' event).
 */
export function launchParadrop(state: GameState, playerId: number, airfieldTile: number, tile: number, troops: number): ActionResult {
  const ok = canParadrop(state, playerId, airfieldTile, tile, troops);
  if (!ok.ok) return ok;
  const p = state.players[playerId];
  const b = buildingAt(state, airfieldTile)!;
  const n = Math.min(troops, p.troops.infantry);
  pay(state, playerId, 'transportPlane');
  p.troops.infantry = Math.max(0, p.troops.infantry - n);
  b.dropCooldown = PARADROP_COOLDOWN * doctrineLess(state, playerId, 'airfieldReload');
  const u = makeUnit(state, 'transportPlane', playerId, airfieldTile, tile);
  u.troops = { infantry: n, armor: 0, artillery: 0 };
  escortCargo(state, u, b); // fighters at the airfield escort the drop (airwings.ts)
  const target = state.map.owner[tile];
  u.targetOwner = target;
  state.units.push(u);
  if (target !== 0) {
    addEvent(state, 'paradrop', `${p.name} is dropping ${Math.round(n)} paratroopers on ${state.players[target].name}`, [target, playerId], tile);
  }
  return { ok: true };
}

/**
 * Cargo plane over its drop tile: the paratroopers jump. Own or allied land (taken meanwhile): they just come home.
 * Otherwise an attack starts from that tile against its owner (combat.launchAttack amphibious: the tile is taken
 * first, paid like any tile, then the front grows from inside; it merges into a running attack on that owner).
 */
function landParadrop(state: GameState, u: Unit): void {
  u.hp = 0;
  const map = state.map;
  const p = state.players[u.owner];
  const tile = u.target;
  const owner = map.owner[tile];
  const troops = u.troops;
  u.troops = zeroTroops();
  // An ally's land, or a nation at peace with us (peace time, a peace deal or a pact): the paratroopers go home.
  if (owner === u.owner || (owner !== 0 && (areAllied(state, u.owner, owner) || atPeace(state, u.owner, owner)))) {
    for (const k of TROOP_TYPES) p.troops[k] += troops[k];
    return;
  }
  // Flak (defense.ts): worn cargo planes drop fewer paratroopers; the rest are lost with the damaged planes.
  const wear = u.flakWear ?? 0;
  if (wear > 0) {
    const keep = Math.max(DEFENSE.flakEffectFloor, 1 - wear);
    const lost = troopTotal(troops) * (1 - keep);
    for (const k of TROOP_TYPES) troops[k] *= keep;
    p.stats.troopsLost += lost;
  }
  if (turnedBack(state, u, troops, 'paratroopers')) return;
  const res = launchAttack(state, u.owner, tile, troops, true);
  const involved = owner ? [u.owner, owner] : [u.owner];
  if (res.ok) {
    if (owner !== 0) addEvent(state, 'paradrop', `${p.name}'s paratroopers landed in ${state.players[owner].name}`, involved, tile);
  } else if (!state.players[owner]?.alive && owner !== 0) {
    for (const k of TROOP_TYPES) p.troops[k] += troops[k];
  } else {
    addEvent(state, 'unitLost', `${p.name}'s paratroopers were wiped out on landing`, involved, tile);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Missiles
// ---------------------------------------------------------------------------------------------------------------

export function launchMissile(state: GameState, playerId: number, siloTile: number, kind: 'rocket' | 'atomBomb', tile: number): ActionResult {
  const p = state.players[playerId];
  if (!p || playerId === 0 || !p.alive) return FAIL('No such player');
  if (kind !== 'rocket' && kind !== 'atomBomb') return FAIL('Invalid missile');
  if (kind === 'atomBomb') {
    const ruled = unitRule(state, 'atomBomb');
    if (ruled) return FAIL(ruled);
  }
  if (!isTile(state, siloTile) || !isTile(state, tile)) return FAIL('Invalid tile');
  const silo = buildingAt(state, siloTile);
  if (!isFinished(silo, playerId, 'silo')) return FAIL('Missiles fly from a finished Missile Silo of yours');
  const tech = UNITS[kind].tech;
  if (tech && !hasTech(p, tech)) return FAIL(`Needs research: ${TECHS[tech].name}`);
  if (isDisabled(state, silo)) return FAIL(`The silo is knocked out: ${Math.ceil((silo.disabledUntil - state.tick) / TICKS_PER_SECOND)} s`); // a stealth silo hunt (STEALTH)
  if (chargesReady(silo) < 1) return FAIL(`The silo is reloading (${Math.ceil(nextChargeIn(silo))} s)`);
  const target = state.map.owner[tile];
  if (target === playerId) return FAIL('That is your own land');
  if (target !== 0 && areAllied(state, playerId, target)) return FAIL('You cannot fire at an ally');
  const peace = peaceReason(state, playerId, target);
  if (peace) return FAIL(peace);
  const bad = canPay(state, playerId, kind);
  if (bad) return FAIL(bad);
  pay(state, playerId, kind);
  useCharge(silo, kind === 'atomBomb' ? ATOM_SILO_SLOTS : 1);
  const u = makeUnit(state, kind, playerId, siloTile, tile);
  u.targetOwner = target;
  state.units.push(u);
  if (target !== 0) {
    const what = kind === 'atomBomb' ? 'an atom bomb' : 'a rocket';
    addEvent(state, 'missile', `${p.name} launched ${what} at ${state.players[target].name}`, [playerId, target], tile);
  }
  return { ok: true };
}

// ---------- cruise missiles (Naval Mastery; config CRUISE, client and AI in cruise.ts) ----------

/**
 * A warship that can carry cruise missiles: the standard warship, a destroyer, a battleship or a submarine (a
 * submarine is revealed for CRUISE.subRevealSeconds when it fires). Carriers carry none.
 */
export function cruiseHull(u: Unit): boolean {
  return u.type === 'warship' && u.variant !== 'carrier';
}

/** Seconds until the ship's cruise missile cell is loaded (0 = loaded). Pure read. */
export function cruiseReloadLeft(state: GameState, u: Unit): number {
  return u.cruiseReady !== undefined && u.cruiseReady > state.tick ? (u.cruiseReady - state.tick) / TICKS_PER_SECOND : 0;
}

/** Tiles from a ship to a tile (its float position against the tile's corner, like every unit distance). */
export function cruiseDistance(state: GameState, u: Unit, tile: number): number {
  return Math.sqrt(d2To(state, u, tile));
}

/**
 * Why ship `u` of pid cannot fire a cruise missile now, whatever the target ('' = it can): not yours, the wrong
 * hull, no Naval Mastery, reloading, too poor. Pure read (the ship card's disabled line reads it).
 */
export function cruiseShipReason(state: GameState, pid: number, u: Unit | undefined): string {
  const p = state.players[pid];
  if (!p || pid === 0 || !p.alive) return 'No such player';
  if (!u || u.hp <= 0 || u.type !== 'warship') return 'Cruise missiles fly from a warship of yours';
  if (u.owner !== pid) return 'That ship is not yours';
  if (!cruiseHull(u)) return 'Carriers carry no cruise missiles';
  if (!hasTech(p, 'navalMastery')) return 'Needs Naval Mastery';
  const left = cruiseReloadLeft(state, u);
  if (left > 0) return `Reloading ${Math.ceil(left)} s`;
  const c = unitCost(state, pid, 'cruiseMissile');
  if (p.gold < c.gold) return `Not enough gold (${c.gold})`;
  if (p.oil < c.oil) return `Not enough oil (${c.oil})`;
  return '';
}

/**
 * Why a cruise missile of pid from ship `u` cannot hit `tile` ('' = it can): the ship's own reasons first, then
 * the target: land within CRUISE.reach tiles of the ship, not own land, not an ally, no peace time. Like a rocket
 * it may hit neutral land (nobody's buildings are hit there). Pure read.
 */
export function cruiseReason(state: GameState, pid: number, u: Unit | undefined, tile: number): string {
  const why = cruiseShipReason(state, pid, u);
  if (why) return why;
  if (!isTile(state, tile)) return 'Invalid tile';
  const d = cruiseDistance(state, u!, tile);
  if (isWater(state.map.terrain[tile])) {
    // anti-ship: a seen hostile ship near the click
    const s = cruiseShipTarget(state, pid, tile);
    if (!s) return 'No enemy ship you can see there: aim at land or at an enemy ship';
    const ds = cruiseDistance(state, u!, unitTile(state, s));
    if (ds > CRUISE.reach) return `Too far: cruise missiles reach ${CRUISE.reach} tiles from the ship, this one is ${Math.round(ds)} away`;
    return '';
  }
  if (d > CRUISE.reach) return `Too far: cruise missiles reach ${CRUISE.reach} tiles from the ship, this is ${Math.round(d)} away`;
  const target = state.map.owner[tile];
  if (target === pid) return 'That is your own land';
  if (target !== 0 && areAllied(state, pid, target)) return 'You cannot fire at an ally';
  return peaceReason(state, pid, target) ?? '';
}

/**
 * Anti-ship target of a cruise missile of pid aimed at water `tile`: the nearest hostile warship or transport within
 * CRUISE.shipPick tiles that pid can see (hidden submarines are not seen), then by id; undefined = none. Pure read.
 */
export function cruiseShipTarget(state: GameState, pid: number, tile: number): Unit | undefined {
  const w = state.map.width;
  const tx = tile % w;
  const ty = (tile / w) | 0;
  let best: Unit | undefined;
  let bestD = CRUISE.shipPick * CRUISE.shipPick;
  for (const s of state.units) {
    if (s.hp <= 0 || (s.type !== 'warship' && s.type !== 'transport') || !hostile(state, pid, s.owner)) continue;
    const d = (s.x - tx) * (s.x - tx) + (s.y - ty) * (s.y - ty);
    if (d > bestD || (d === bestD && best && s.id > best.id)) continue;
    if (!unitSeen(state, pid, s)) continue;
    best = s;
    bestD = d;
  }
  return best;
}

/**
 * Action cruiseMissile {ship, tile}: the ship fires one cruise missile at `tile` (cruiseReason); paid per missile
 * (UNITS.cruiseMissile), the ship's cell reloads for CRUISE.reloadSeconds. It flies straight from the ship like a
 * rocket (SAMs shoot it down) and hits with cruiseImpact. The target nation is warned ('missile' event).
 */
export function launchCruise(state: GameState, pid: number, shipId: number, tile: number): ActionResult {
  if (typeof shipId !== 'number' || !Number.isInteger(shipId)) return FAIL('Invalid unit');
  const ship = state.units.find((q) => q.id === shipId);
  const why = cruiseReason(state, pid, ship, tile);
  if (why) return FAIL(why);
  const s = ship!;
  pay(state, pid, 'cruiseMissile');
  s.cruiseReady = state.tick + Math.round(CRUISE.reloadSeconds * TICKS_PER_SECOND);
  if (s.variant === 'submarine') s.revealedUntil = state.tick + Math.round(CRUISE.subRevealSeconds * TICKS_PER_SECOND); // the launch gives it away
  const u = makeUnit(state, 'cruiseMissile', pid, unitTile(state, s), tile);
  u.x = s.x;
  u.y = s.y;
  u.cargo = s.id;
  if (isWater(state.map.terrain[tile])) {
    // anti-ship: it homes on the ship (Unit.chase; updateUnits moves its aim with the ship)
    const t = cruiseShipTarget(state, pid, tile)!;
    u.chase = t.id;
    u.target = unitTile(state, t);
    u.targetOwner = t.owner;
    state.units.push(u);
    addEvent(state, 'missile', `${state.players[pid].name} fired an anti-ship cruise missile at a ${t.type === 'transport' ? 'transport' : 'warship'} of ${state.players[t.owner].name}`, [pid, t.owner], u.target);
    return { ok: true };
  }
  const target = state.map.owner[tile];
  u.targetOwner = target;
  state.units.push(u);
  if (target !== 0) addEvent(state, 'missile', `${state.players[pid].name} launched a cruise missile at ${state.players[target].name}`, [pid, target], tile);
  return { ok: true };
}

/**
 * Anti-ship hit: the ship it homes on, if still afloat within CRUISE.shipHit tiles, loses CRUISE.shipDamage hp (a
 * transport sinks with its troops); otherwise, or with no hostility left by then, it falls into the sea.
 */
function cruiseShipImpact(state: GameState, u: Unit): void {
  const s = state.units.find((q) => q.id === u.chase);
  state.effects.push({ kind: 'explosion', x: u.x + 0.5, y: u.y + 0.5, radius: 1, tick: state.tick });
  if (!s || s.hp <= 0 || (s.x - u.x) * (s.x - u.x) + (s.y - u.y) * (s.y - u.y) > CRUISE.shipHit * CRUISE.shipHit) return;
  if (!hostile(state, u.owner, s.owner)) return; // peace or an alliance signed while it flew
  if (s.type === 'transport') {
    sinkUnit(state, s, u.owner);
    return;
  }
  s.hp -= CRUISE.shipDamage;
  if (s.hp <= 1e-9) {
    sinkUnit(state, s, u.owner);
    const shooter = state.units.find((q) => q.id === u.cargo && q.hp > 0);
    if (shooter) onShipKilled(state, shooter, s); // veterancy for the ship that fired (naval2.ts)
  } else addEvent(state, 'missile', `A cruise missile of ${state.players[u.owner].name} hit a warship of ${state.players[s.owner].name}`, [u.owner, s.owner], unitTile(state, s));
}

/** Cruise missile: hostile buildings within CRUISE.radius destroyed; each hostile player with land there loses troops (the rocket rule). */
function cruiseImpact(state: GameState, u: Unit): void {
  if (u.chase) {
    cruiseShipImpact(state, u);
    return;
  }
  const map = state.map;
  const tile = u.target;
  const w = map.width;
  const R = CRUISE.radius;
  state.effects.push({ kind: 'explosion', x: (tile % w) + 0.5, y: ((tile / w) | 0) + 0.5, radius: R, tick: state.tick });
  let destroyed = 0;
  forEachInRadius(map, tile, R, (i) => {
    const b = buildingAt(state, i);
    if (b && hostile(state, u.owner, b.owner)) {
      destroyBuilding(state, b);
      destroyed++;
    }
  });
  let killed = 0;
  const hitPlayers: number[] = [];
  for (const [o, n] of tilesInRadius(state, tile, R)) {
    const p = state.players[o];
    if (!hostile(state, u.owner, o) || !p.alive) continue;
    const kill = Math.max(CRUISE.killMin, ROCKET_TROOP_KILL * troopTotal(p.troops) * (n / Math.max(1, p.tiles)));
    killed += killTroops(state, o, kill, u.owner, false);
    hitPlayers.push(o);
  }
  const msg = `Cruise missile strike by ${state.players[u.owner].name}: ${destroyed} building${destroyed === 1 ? '' : 's'} destroyed, ${Math.round(killed)} troops killed`;
  addEvent(state, 'missile', msg, [u.owner, ...hitPlayers], tile);
}

// ---------- stealth bomber (Air Mastery; config STEALTH, preview and AI in stealth.ts, sight in stealthSight.ts) ----------

/** How far the stealth bomber reaches from airfield b: its wing's reach x STEALTH.reachMul. */
export function stealthReach(state: GameState, b: Building): number {
  return airWingRange(b, state) * STEALTH.reachMul;
}

/**
 * Bomb radius of a stealth strike by `owner`: a heavy bomber raid's (x STEALTH.radiusMul), with Strategic and Night
 * Bombing; `multi` (2 or 3 aim points): each blast STEALTH.multiRadius tiles (x the same techs).
 */
export function stealthRadius(state: GameState, owner: number, multi = false): number {
  return (multi ? STEALTH.multiRadius : BOMBER_RADIUS * STEALTH.radiusMul) * techBombRadiusMul(state, owner) * nightRadiusMul(state, owner);
}
/** dropBombs radius factor of a stealth blast (relative to BOMBER_RADIUS). */
function stealthRadiusMul(multi: boolean): number {
  return multi ? STEALTH.multiRadius / BOMBER_RADIUS : STEALTH.radiusMul;
}

/** pid's stealth bomber in the air (out or back), if any: one flies at a time. */
export function stealthInAir(state: GameState, pid: number): Unit | undefined {
  return state.units.find((u) => u.type === 'stealthBomber' && u.owner === pid && u.hp > 0);
}

/** Seconds until pid's stealth bomber may fly again (0 = ready). Pure read. */
export function stealthRechargeLeft(state: GameState, pid: number): number {
  const r = state.players[pid]?.stealthReady;
  return r !== undefined && r > state.tick ? (r - state.tick) / TICKS_PER_SECOND : 0;
}

/**
 * Why pid cannot send a stealth strike now, whatever the airfield and the target ('' = it can): no air force in this
 * game, no Air Mastery, the bomber in the air, recharging, too poor. Pure read (the airfield card's disabled line).
 */
export function stealthPlayerReason(state: GameState, pid: number): string {
  const p = state.players[pid];
  if (!p || pid === 0 || !p.alive) return 'No such player';
  const ruled = unitRule(state, 'bomber');
  if (ruled) return ruled;
  if (!hasTech(p, 'airMastery')) return 'Needs Air Mastery';
  if (stealthInAir(state, pid)) return 'Stealth bomber in the air';
  const left = stealthRechargeLeft(state, pid);
  if (left > 0) return `Recharging ${Math.ceil(left)} s`;
  const c = unitCost(state, pid, 'stealthBomber');
  if (p.gold < c.gold) return `Not enough gold (${c.gold})`;
  if (p.oil < c.oil) return `Not enough oil (${c.oil})`;
  return '';
}

/**
 * The airfield a stealth strike of pid at `tile` flies from: `airfield` (a finished one of pid's, with the target in
 * its reach), or with -1 the nearest such one (then by id). A string says why none. Pure read.
 */
export function stealthSite(state: GameState, pid: number, airfield: number, tile: number): Building | string {
  if (!isTile(state, tile)) return 'Invalid tile';
  if (airfield !== -1) {
    if (!isTile(state, airfield)) return 'Invalid tile';
    const b = buildingAt(state, airfield);
    if (!isFinished(b, pid, 'airfield')) return 'Stealth bombers fly from a finished Airfield of yours';
    const r = stealthReach(state, b);
    if (d2Tiles(state, b.tile, tile) > r * r) return `Too far: the stealth bomber reaches ${Math.round(r)} tiles from this airfield`;
    return b;
  }
  let best: Building | null = null;
  let bestD = Infinity;
  let why = 'You need a finished Airfield';
  for (const b of buildingsOf(state, pid, 'airfield')) {
    if (!isFinished(b, pid, 'airfield')) continue;
    const r = stealthReach(state, b);
    const d = d2Tiles(state, b.tile, tile);
    if (d > r * r) {
      why = 'Too far from your airfields';
      continue;
    }
    if (d < bestD || (d === bestD && best !== null && b.id < best.id)) {
      best = b;
      bestD = d;
    }
  }
  return best ?? why;
}

/**
 * Why a stealth strike of pid from `airfield` at `tile` cannot fly ('' = it can): pid's own reasons, the airfield and
 * its reach, then the target: land, not own land, not an ally, no peace time. Like a bomb it may fall on neutral
 * land (nothing is hit there). Pure read.
 */
export function stealthReason(state: GameState, pid: number, airfield: number, tile: number): string {
  const why = stealthPlayerReason(state, pid);
  if (why) return why;
  const aim = stealthAimReason(state, pid, tile);
  if (aim) return aim;
  const site = stealthSite(state, pid, airfield, tile);
  return typeof site === 'string' ? site : '';
}
/** Why `tile` is no stealth aim point for pid ('' = it is): land, not own land, not an ally, no peace time. */
function stealthAimReason(state: GameState, pid: number, tile: number): string {
  if (!isTile(state, tile)) return 'Invalid tile';
  if (isWater(state.map.terrain[tile])) return 'Stealth bombers bomb land';
  const target = state.map.owner[tile];
  if (target === pid) return 'That is your own land';
  if (target !== 0 && areAllied(state, pid, target)) return 'You cannot bomb an ally';
  return peaceReason(state, pid, target) ?? '';
}
/**
 * Why a stealth strike of pid from `airfield` at the aim points `tiles` (1 to STEALTH.multiMax; the first one picks the
 * airfield when -1) cannot fly ('' = it can): stealthReason for the first, then each further point is an aim point
 * within the same airfield's reach and within STEALTH.multiSpread tiles of every other point. Pure read.
 */
export function stealthAimsReason(state: GameState, pid: number, airfield: number, tiles: readonly number[]): string {
  if (!tiles.length) return 'Pick a target';
  if (tiles.length > STEALTH.multiMax) return `At most ${STEALTH.multiMax} targets`;
  const why = stealthReason(state, pid, airfield, tiles[0]);
  if (why || tiles.length === 1) return why;
  const site = stealthSite(state, pid, airfield, tiles[0]) as Building;
  const r = stealthReach(state, site);
  for (let k = 1; k < tiles.length; k++) {
    const t = tiles[k];
    const aim = stealthAimReason(state, pid, t);
    if (aim) return `Target ${k + 1}: ${aim}`;
    if (d2Tiles(state, site.tile, t) > r * r) return `Target ${k + 1} is too far: the stealth bomber reaches ${Math.round(r)} tiles from its airfield`;
    for (let j = 0; j < k; j++) {
      if (tiles[j] === t) return `Target ${k + 1} is already picked`;
      if (d2Tiles(state, tiles[j], t) > STEALTH.multiSpread * STEALTH.multiSpread) return `Targets must be within ${STEALTH.multiSpread} tiles of each other`;
    }
  }
  return '';
}

/**
 * Action stealthStrike {airfield, tile}: the stealth bomber flies from the airfield (-1 = the nearest in reach) to
 * `tile` (stealthReason), paid per strike (UNITS.stealthBomber); the next one may fly STEALTH.cooldownSeconds after
 * this launch (Player.stealthReady), and only once this one is home. Nobody is told at launch: the target side is
 * warned STEALTH.revealSeconds before the bombs fall (stealthWarn).
 */
export function launchStealth(state: GameState, pid: number, airfield: number, tile: number, more: readonly number[] = []): ActionResult {
  if (typeof airfield !== 'number' || !Number.isInteger(airfield)) return FAIL('Invalid tile');
  const tiles = [tile, ...more];
  const why = stealthAimsReason(state, pid, airfield, tiles);
  if (why) return FAIL(why);
  const b = stealthSite(state, pid, airfield, tile) as Building;
  pay(state, pid, 'stealthBomber');
  state.players[pid].stealthReady = state.tick + Math.round(STEALTH.cooldownSeconds * TICKS_PER_SECOND);
  const u = makeUnit(state, 'stealthBomber', pid, b.tile, tile);
  u.targetOwner = state.map.owner[tile];
  if (more.length) u.aims = [...more]; // multi-target: the next aim points, in order (smaller blasts)
  state.units.push(u);
  return { ok: true };
}

/** Outbound stealth bomber: warns the target side once, STEALTH.revealSeconds of flight before the bombs fall. */
function stealthWarn(state: GameState, u: Unit, speed: number): void {
  if (u.state !== 0 || u.cargo > 0) return;
  const reveal = speed * STEALTH.revealSeconds;
  if (d2To(state, u, u.target) > reveal * reveal) return;
  u.cargo = 1;
  const t = u.targetOwner;
  if (t <= 0 || !state.players[t]?.alive || !hostile(state, u.owner, t)) return;
  addEvent(state, 'bombing', `A stealth bomber of ${state.players[u.owner].name} is over ${state.players[t].name}: its bombs fall in ${STEALTH.revealSeconds} s`, [t, u.owner], u.target);
}

/**
 * The stealth bomber over its target: the income raid of STEALTH.raidBombers bombers on the nation hit, then the
 * drop (dropBombs x STEALTH.radiusMul, payload STEALTH.payload; air superiority cuts it like any bombing). No re-aim
 * and no Night Bombing scatter: it drops where it was sent.
 */
function stealthArrived(state: GameState, u: Unit): void {
  const o = state.map.owner[u.target];
  const victim = hostile(state, u.owner, o) && state.players[o]?.alive ? o : u.targetOwner;
  const multi = u.aims !== undefined;
  if (u.cargo < 2) for (let k = 0; k < STEALTH.raidBombers; k++) raid(state, u, victim); // the income raid once, at the first aim point
  u.cargo = 2;
  stealthHunt(state, u, multi); // first: the SAM sites and silos go before the bombs fall on the rest
  dropBombs(state, u, stealthRadiusMul(multi), STEALTH.payload, true); // clean: no fallout, the land stays its owner's
}

/**
 * The SAM and silo hunter (config STEALTH): before the bombs, every hostile SAM site and Missile Silo in the blast is
 * destroyed (whatever the dice and the victim's fighters would say; a silo with the atom bombs loaded in it), every
 * other hostile SAM site within STEALTH.silenceRadius tiles of the impact is knocked out for STEALTH.silenceSeconds
 * and every other hostile silo within STEALTH.siloSilenceRadius for STEALTH.siloSilenceSeconds (Building.disabledUntil,
 * as a barrage does): the sky opens for the bombers and rockets that follow, and no atom bomb flies from there meanwhile.
 */
function stealthHunt(state: GameState, u: Unit, multi: boolean): void {
  const w = state.map.width;
  const cx = u.target % w;
  const cy = (u.target / w) | 0;
  const blast = stealthRadius(state, u.owner, multi);
  const untilSam = state.tick + Math.round(STEALTH.silenceSeconds * TICKS_PER_SECOND);
  const untilSilo = state.tick + Math.round(STEALTH.siloSilenceSeconds * TICKS_PER_SECOND);
  let wrecked = 0;
  let silenced = 0;
  let silos = 0;
  let silosSilenced = 0;
  let bombs = 0;
  for (const b of [...state.buildings.values()]) {
    if ((b.type !== 'sam' && b.type !== 'silo') || b.buildLeft > 0 || !hostile(state, u.owner, b.owner)) continue;
    const d2 = ((b.tile % w) - cx) * ((b.tile % w) - cx) + (((b.tile / w) | 0) - cy) * (((b.tile / w) | 0) - cy);
    const sam = b.type === 'sam';
    if (d2 <= blast * blast) {
      if (!sam && hasTech(state.players[b.owner], 'nuclearFission')) bombs += Math.floor(chargesReady(b) / ATOM_SILO_SLOTS);
      destroyBuilding(state, b);
      if (sam) wrecked++;
      else silos++;
      continue;
    }
    const reach = sam ? STEALTH.silenceRadius : STEALTH.siloSilenceRadius;
    const until = sam ? untilSam : untilSilo;
    if (d2 <= reach * reach && b.disabledUntil < until) {
      b.disabledUntil = until;
      if (sam) silenced++;
      else silosSilenced++;
    }
  }
  if (wrecked + silenced + silos + silosSilenced === 0) return;
  const victim = state.map.owner[u.target];
  const involved = victim > 0 && victim !== u.owner ? [u.owner, victim] : [u.owner];
  const me = state.players[u.owner].name;
  if (wrecked + silenced > 0) {
    addEvent(state, 'bombing', `The stealth bomber of ${me} opened the sky: ${wrecked} SAM site${wrecked === 1 ? '' : 's'} destroyed, ${silenced} silenced for ${STEALTH.silenceSeconds} s`, involved, u.target);
  }
  if (silos + silosSilenced > 0) {
    const loaded = bombs > 0 ? ` with ${bombs} loaded atom bomb${bombs === 1 ? '' : 's'}` : '';
    addEvent(state, 'bombing', `The stealth bomber of ${me} hunted silos: ${silos} destroyed${loaded}, ${silosSilenced} silenced for ${STEALTH.siloSilenceSeconds} s`, involved, u.target);
  }
}

/** Owned tiles per player inside the radius. */
function tilesInRadius(state: GameState, tile: number, r: number): Map<number, number> {
  const owner = state.map.owner;
  const out = new Map<number, number>();
  forEachInRadius(state.map, tile, r, (i) => {
    const o = owner[i];
    if (o !== 0) out.set(o, (out.get(o) ?? 0) + 1);
  });
  return out;
}

/** Rocket: hostile buildings in ROCKET_RADIUS destroyed; each hostile player with land there loses troops. */
function rocketImpact(state: GameState, u: Unit): void {
  const map = state.map;
  const tile = u.target;
  const w = map.width;
  state.effects.push({ kind: 'explosion', x: (tile % w) + 0.5, y: ((tile / w) | 0) + 0.5, radius: ROCKET_RADIUS, tick: state.tick });
  let destroyed = 0;
  forEachInRadius(map, tile, ROCKET_RADIUS, (i) => {
    const b = buildingAt(state, i);
    if (b && hostile(state, u.owner, b.owner)) {
      destroyBuilding(state, b);
      destroyed++;
    }
  });
  let killed = 0;
  const hitPlayers: number[] = [];
  for (const [o, n] of tilesInRadius(state, tile, ROCKET_RADIUS)) {
    const p = state.players[o];
    if (!hostile(state, u.owner, o) || !p.alive) continue;
    const kill = Math.max(ROCKET_KILL_MIN, ROCKET_TROOP_KILL * troopTotal(p.troops) * (n / Math.max(1, p.tiles)));
    killed += killTroops(state, o, kill, u.owner, false);
    hitPlayers.push(o);
  }
  const msg = `Rocket strike by ${state.players[u.owner].name}: ${destroyed} building${destroyed === 1 ? '' : 's'} destroyed, ${Math.round(killed)} troops killed`;
  addEvent(state, 'missile', msg, [u.owner, ...hitPlayers], tile);
}

// ---------- fallout ----------
// Tiles with fallout are kept in a list so the countdown never scans the map.
const falloutLists = new WeakMap<GameState, number[]>();
function falloutList(state: GameState): number[] {
  let list = falloutLists.get(state);
  if (!list) {
    // First use on this state: pick up any existing fallout with one scan.
    list = [];
    const f = state.map.fallout;
    for (let i = 0; i < f.length; i++) if (f[i] > 0) list.push(i);
    falloutLists.set(state, list);
  }
  return list;
}
function updateFallout(state: GameState): void {
  const list = falloutList(state);
  if (!list.length) return;
  const f = state.map.fallout;
  let k = 0;
  for (const i of list) {
    f[i] = Math.max(0, f[i] - TICK_SECONDS);
    if (f[i] > 1e-6) list[k++] = i;
    else {
      f[i] = 0;
      onFalloutChange(state, i, false);
      recordTileChange(state, i);
    }
  }
  list.length = k;
}

/**
 * Atom bomb: every building in ATOM_RADIUS is destroyed (anyone's, the launcher's too), every player with land
 * there loses ATOM_KILL_SHARE (random in range) of the army share living there, land within ATOM_CORE_RADIUS turns
 * neutral with FALLOUT_SECONDS of fallout, and every other player's opinion of the launcher drops.
 */
function atomImpact(state: GameState, u: Unit): void {
  const map = state.map;
  const tile = u.target;
  const w = map.width;
  const launcher = state.players[u.owner];
  state.effects.push({ kind: 'nuke', x: (tile % w) + 0.5, y: ((tile / w) | 0) + 0.5, radius: ATOM_RADIUS, tick: state.tick });

  // Hardened shelters (Defense Mastery, counter.ts): land a working Fort of its owner covers, judged before the blast.
  const shelter = shelterPreview(state, tile, ATOM_RADIUS);
  const safe = shelter.tiles ? new Set(shelter.mask) : null;
  const safeBy = new Map<number, number>();
  if (safe) for (const i of shelter.mask) safeBy.set(map.owner[i], (safeBy.get(map.owner[i]) ?? 0) + 1);
  // Troops first, from tile counts before the core turns neutral (sheltered tiles count COUNTER.shelterMul).
  let killed = 0;
  for (const [o, n] of tilesInRadius(state, tile, ATOM_RADIUS)) {
    const p = state.players[o];
    if (!p.alive) continue;
    const share = ATOM_KILL_SHARE[0] + state.rng() * (ATOM_KILL_SHARE[1] - ATOM_KILL_SHARE[0]);
    const nEff = n - (safeBy.get(o) ?? 0) * (1 - COUNTER.shelterMul);
    killed += killTroops(state, o, share * troopTotal(p.troops) * Math.min(1, nEff / Math.max(1, p.tiles)), u.owner, false);
  }
  let destroyed = 0;
  let shielded = 0;
  flattenDisc(state, tile, ATOM_RADIUS, 255, 0); // the blast fills every trench (trenches.ts)
  const knock = state.tick + Math.round(COUNTER.shelterKnockSeconds * TICKS_PER_SECOND);
  forEachInRadius(map, tile, ATOM_RADIUS, (i) => {
    const b = buildingAt(state, i);
    if (!b) return;
    if (safe && safe.has(i) && b.owner === map.owner[i]) {
      // sheltered: half the damage (hp), knocked out for a while; a second blast finishes it
      b.hp -= COUNTER.shelterMul;
      b.disabledUntil = Math.max(b.disabledUntil, knock);
      if (b.hp > 1e-9) {
        shielded++;
        return;
      }
    }
    destroyBuilding(state, b);
    destroyed++;
  });
  if (safe) state.effects.push({ kind: 'shelter', x: (tile % w) + 0.5, y: ((tile / w) | 0) + 0.5, radius: ATOM_RADIUS, tick: state.tick });
  const list = falloutList(state);
  forEachInRadius(map, tile, ATOM_CORE_RADIUS, (i) => {
    if (isWater(map.terrain[i])) return;
    const fresh = map.fallout[i] <= 0;
    map.fallout[i] = FALLOUT_SECONDS;
    if (fresh) {
      list.push(i);
      onFalloutChange(state, i, true);
      recordTileChange(state, i);
    }
    if (map.owner[i] !== 0 && !(safe && safe.has(i))) setOwner(state, i, 0); // sheltered land stays its owner's (irradiated)
  });
  for (const q of state.players) {
    if (q.id !== 0 && q.id !== u.owner && q.alive) changeOpinion(state, q.id, u.owner, -NUKE_OPINION_PENALTY);
  }
  const victim = u.targetOwner > 0 ? ` on ${state.players[u.targetOwner].name}` : '';
  const held = shielded > 0 ? `, ${shielded} saved by hardened shelters` : safe ? ', hardened shelters cut the losses' : '';
  addEvent(state, 'nuke', `${launcher.name} dropped an atom bomb${victim}: ${destroyed} buildings destroyed${held}, ${Math.round(killed)} troops killed`, [], tile);
}

// ---------------------------------------------------------------------------------------------------------------
// Interception and early warning
// ---------------------------------------------------------------------------------------------------------------

/** Interception order: the most dangerous threat is shot at first. */
const THREAT_ORDER: Record<string, number> = { atomBomb: 0, rocket: 1, cruiseMissile: 1, antiRadarMissile: 1, bomber: 2, stealthBomber: 2, transportPlane: 3, reconPlane: 4 };

/**
 * Deterministic interception (config RULES_TEXT.interception). Threats (bombers, rockets, cruise missiles, atom
 * bombs, cargo planes, recon planes on their way out) are handled atom bombs first, then rockets and cruise missiles,
 * bombers, cargo planes, recon planes (then by id). Every SAM of a player hostile to the threat's owner that has a
 * shot loaded (chargesReady; a level-L SAM holds L), is not knocked out by a barrage and has the threat inside its
 * samRadius fires once: a sure hit that takes 1 hp (planes, rockets and cruise missiles have 1, atom bombs 2). SAMs leave recon planes alone: fighters are the answer to recon. A
 * plane still flying (isFighterTarget) then meets the first ready airfield with fighters in range (airfieldRadius):
 * shot down, and that airfield needs FIGHTER_COOLDOWN / fighters seconds to be ready again.
 */
function interceptThreats(state: GameState, threats: Unit[], sams: Building[], airfields: Building[]): void {
  if (!threats.length || (!sams.length && !airfields.length)) return;
  threats.sort((a, b) => THREAT_ORDER[a.type] - THREAT_ORDER[b.type] || a.id - b.id);
  const w = state.map.width;
  for (const u of threats) {
    for (const s of sams) {
      if (u.hp <= 0 || u.type === 'reconPlane') break; // SAMs leave recon planes to fighters
      if (chargesReady(s) < 1 || isDisabled(state, s) || !hostile(state, u.owner, s.owner)) continue;
      if (u.type === 'stealthBomber' && !stealthRevealedTo(state, s.owner, u)) continue; // only once a Tracking Radar spots it (defense.ts)
      if (u.type === 'antiRadarMissile' && u.chase === s.id) continue; // the SAM it homes on cannot shoot it (its radar is the lock); other SAM sites can
      if (u.type === 'cruiseMissile' && d2Tiles(state, s.tile, u.target) > CRUISE.skimRadius * CRUISE.skimRadius) continue; // sea-skimming: only SAMs near its target see it
      const r = samRadius(s) * earlyWarningMul(state, s.owner); // Early Warning (specials.ts)
      if (d2To(state, u, s.tile) > r * r) continue;
      useCharge(s);
      noteSamFire(state, s, u.owner); // its radar is on now (antiRadar.ts)
      state.effects.push({ kind: 'shot', x: (s.tile % w) + 0.5, y: ((s.tile / w) | 0) + 0.5, x2: u.x + 0.5, y2: u.y + 0.5, radius: 0.5, tick: state.tick });
      if (nightDodges(state, u, s.owner)) continue; // Night Bombing (specials.ts): the shot misses
      u.hp -= 1;
      if (u.hp <= 0) shotDown(state, u, s.owner, 'SAM site');
    }
    const stealth = u.type === 'stealthBomber';
    if (u.hp <= 0 || (!stealth && !isFighterTarget(u))) continue;
    for (const a of airfields) {
      if (a.fighters <= 0 || a.cooldown > 0 || !hostile(state, u.owner, a.owner)) continue;
      if (stealth && !stealthRevealedTo(state, a.owner, u)) continue; // fighters engage a stealth bomber only when revealed
      const r = airfieldRadius(a) * earlyWarningMul(state, a.owner); // Early Warning (specials.ts)
      if (d2To(state, u, a.tile) > r * r) continue;
      a.cooldown = (FIGHTER_COOLDOWN / a.fighters) * doctrineLess(state, a.owner, 'airfieldReload');
      if (escortAbsorbs(state, u, a.owner, a)) break; // the escort fought it off (airwings.ts)
      if (nightDodges(state, u, a.owner)) break; // Night Bombing (specials.ts): slipped past in the dark
      // One hit (a bomber of the Air doctrine at level 3 survives the first).
      u.hp -= 1;
      if (u.hp <= 0) shotDown(state, u, a.owner, 'fighters');
      break;
    }
  }
}

export function shotDown(state: GameState, u: Unit, by: number, what: string): void {
  u.hp = 0;
  if (u.type === 'stealthBomber') stealthLost(state, u); // a lost stealth bomber takes longer to replace (defense.ts)
  state.effects.push({ kind: 'explosion', x: u.x + 0.5, y: u.y + 0.5, radius: 1.5, tick: state.tick });
  const aboard = troopTotal(u.troops);
  if (aboard > 0) {
    // Paratroopers go down with their plane.
    state.players[u.owner].stats.troopsLost += aboard;
    state.players[by].stats.troopsKilled += aboard;
    u.troops = zeroTroops();
  }
  const cargo = aboard > 0 ? ` with ${Math.round(aboard)} paratroopers` : '';
  const msg = `${state.players[by].name}'s ${what} shot down a ${UNITS[u.type].name.toLowerCase()}${cargo} of ${state.players[u.owner].name}`;
  addEvent(state, 'unitLost', msg, [u.owner, by], unitTile(state, u));
}

/**
 * One warning per unit and human player when a hostile bomber, transport or cargo plane enters one of their
 * watchtowers' radius.
 */
function watchtowerWarnings(state: GameState, units: Unit[]): void {
  for (const h of state.players) {
    if (!h.isHuman || !h.alive || h.id === 0) continue;
    let towers: Building[] | null = null;
    for (const u of units) {
      if ((u.type !== 'bomber' && u.type !== 'transport' && u.type !== 'transportPlane') || u.hp <= 0 || !hostile(state, h.id, u.owner)) continue;
      const m = memo(u);
      if (m.warned.has(h.id)) continue;
      towers ??= buildingsOf(state, h.id, 'watchtower').filter((b) => b.buildLeft <= 0);
      if (!towers.length) break;
      if (!towers.some((t) => {
        const r = watchtowerRadiusOf(state, t) * earlyWarningWarnMul(state, h.id); // Early Warning (specials.ts)
        return d2To(state, u, t.tile) <= r * r;
      })) continue;
      m.warned.add(h.id);
      const toUs = state.map.owner[u.target] === h.id;
      const n = Math.round(troopTotal(u.troops));
      const what = u.type === 'bomber' ? 'bomber' : u.type === 'transport' ? `transport (${n} troops)` : `cargo plane (${n} paratroopers)`;
      const msg = `Watchtower: an enemy ${what} of ${state.players[u.owner].name} is approaching${toUs ? ' your land' : ''}`;
      addEvent(state, toUs ? 'underAttack' : 'info', msg, [h.id], u.target);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Tick
// ---------------------------------------------------------------------------------------------------------------

/** Moves every unit, resolves arrivals, interceptions, warship fights, trade ship spawning and delivery. */
export function updateUnits(state: GameState): void {
  const players = state.players;
  updateFallout(state);

  // One pass over buildings: SAM / silo reload timers and the defender and port lists.
  const sams: Building[] = [];
  const airfields: Building[] = [];
  const ports: Building[] = [];
  for (const b of state.buildings.values()) {
    if (b.buildLeft > 0) continue;
    if (b.type === 'sam') {
      reloadTick(b);
      sams.push(b);
    } else if (b.type === 'silo') {
      reloadTick(b);
    } else if (b.type === 'airfield') {
      if (b.cooldown > 0) b.cooldown = Math.max(0, b.cooldown - TICK_SECONDS);
      if (b.dropCooldown > 0) b.dropCooldown = Math.max(0, b.dropCooldown - TICK_SECONDS);
      if (b.fighters > 0) airfields.push(b);
    } else if (b.type === 'port') {
      ports.push(b);
    }
  }

  // Trade ships leave ports whose timer ran out (Building.cooldown is the port's trade timer).
  if (ports.length) {
    const busy = new Set<number>();
    for (const u of state.units) {
      if (u.type !== 'tradeShip' || u.hp <= 0) continue;
      const b = buildingAt(state, u.home);
      if (b) busy.add(b.id);
    }
    const budget = { searches: TRADE_SEARCHES_PER_TICK };
    for (const port of ports) {
      port.cooldown -= TICK_SECONDS;
      if (port.cooldown > 1e-9) continue;
      // Out of route searches this tick: stay at 0 and try again next tick.
      port.cooldown = sendTradeShip(state, port, ports, busy, budget) ? TRADE_INTERVAL : 0;
    }
  }

  const units = state.units;
  const ships = units.filter(isShip);
  const wars = units.some((u) => u.type === 'warship') ? warPairs(state) : new Set<number>();
  // Aircraft and missiles move first; interception is resolved for all of them together (in threat order), then
  // the survivors that arrived drop their bombs or hit.
  const threats: Unit[] = [];
  const arrived = new Set<Unit>();
  for (const u of units) {
    if (u.hp <= 0 || !players[u.owner]?.alive) continue;
    switch (u.type) {
      case 'transport':
        if (followPath(state, u, u.cargo > 0 ? u.cargo : UNITS.transport.speed)) landTransport(state, u);
        break;
      case 'tradeShip':
        if (followPath(state, u, UNITS.tradeShip.speed)) deliverTrade(state, u);
        break;
      case 'warship':
        updateWarship(state, u, ships, wars);
        break;
      case 'bomber':
        if (moveStraight(state, u, u.state === 0 ? u.target : u.home, UNITS.bomber.speed * techAirSpeedMul(state, u.owner))) arrived.add(u);
        threats.push(u);
        break;
      case 'cruiseMissile':
        if (u.chase) {
          // anti-ship: the aim follows the ship while it floats
          const s = units.find((q) => q.id === u.chase);
          if (s && s.hp > 0) u.target = unitTile(state, s);
        }
        if (moveStraight(state, u, u.target, UNITS.cruiseMissile.speed)) arrived.add(u);
        threats.push(u);
        break;
      case 'rocket':
      case 'atomBomb':
      case 'antiRadarMissile':
      case 'transportPlane':
        if (moveStraight(state, u, u.target, UNITS[u.type].speed * (u.type === 'transportPlane' ? techAirSpeedMul(state, u.owner) : 1))) arrived.add(u);
        threats.push(u);
        break;
      case 'stealthBomber': {
        const sp = UNITS.stealthBomber.speed * techAirSpeedMul(state, u.owner);
        stealthWarn(state, u, sp);
        if (moveStraight(state, u, u.state === 0 ? u.target : u.home, sp)) arrived.add(u);
        threats.push(u);
        break;
      }
      case 'reconPlane':
        // Recon planes fly in variants.updateArsenal; on their way out enemy fighters can catch them here.
        if (u.state === 0) threats.push(u);
        break;
      case 'fighter':
        // Fighters stay stored on airfields; a fighter unit should never exist.
        u.hp = 0;
        break;
    }
  }

  updateFlak(state, threats, arrived); // Flak Guns (defense.ts): wear, and badly worn planes turn home
  updateRadar(state, threats); // Tracking Radar (defense.ts): locks on stealth bombers, reveals them
  interceptThreats(state, threats, sams, airfields);
  interceptByCarriers(state, threats, units); // Carriers (techtree.ts): warships shoot down planes too
  interceptBySuperiority(state, threats); // air-wing fighter patrols (airwings.ts)
  for (const u of threats) {
    if (u.hp <= 0 || !arrived.has(u) || !players[u.owner]?.alive) continue;
    if (u.type === 'bomber') {
      if (u.state === 0) {
        bomberArrived(state, u); // re-aim, Night Bombing scatter, then the support strike or the raid (airstrike.ts)
        u.state = 1;
        u.target = u.home;
      } else {
        bomberHome(state, u);
      }
    } else if (u.type === 'stealthBomber') {
      if (u.state === 0) {
        stealthArrived(state, u);
        if (u.aims && u.aims.length) u.target = u.aims.shift()!; // multi-target: on to the next aim point
        else {
          u.state = 1;
          u.target = u.home;
        }
      } else u.hp = 0; // home: nothing is stored (each strike is paid on its own)
    } else if (u.type === 'antiRadarMissile') {
      u.hp = 0;
      antiRadarArrived(state, u); // antiRadar.ts: the SAM it homes on is knocked out
    } else if (u.type === 'transportPlane') {
      landParadrop(state, u);
    } else {
      u.hp = 0;
      if (u.type === 'rocket') rocketImpact(state, u);
      else if (u.type === 'cruiseMissile') cruiseImpact(state, u);
      else atomImpact(state, u);
    }
  }

  updateBatteries(state, ships); // Coastal Batteries (defense.ts): big guns on Ports and coastal Forts fire at ships
  watchtowerWarnings(state, units);

  // Drop delivered, sunk, shot-down and orphaned units.
  if (state.units.some((u) => u.hp <= 0 || !players[u.owner]?.alive)) {
    state.units = state.units.filter((u) => u.hp > 0 && players[u.owner]?.alive);
  }
}
