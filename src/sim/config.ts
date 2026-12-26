// All balance numbers. Rates are per second of game time unless the name says otherwise.
import type { BuildingType, Difficulty, DoctrineId, MapSize, Personality, TechId, TerrainId, TroopType, UnitType } from './types';

export const TICK_SECONDS = 0.1;
export const TICKS_PER_SECOND = 10;
export const SPAWN_SECONDS = 12;
/** Starting territory radius of a nation per map size (tribes: TRIBE_SPAWN_RADIUS). */
export const SPAWN_RADIUS_BY_SIZE: Record<MapSize, number> = { small: 5, medium: 6, large: 7, huge: 8 };
/** Starting territory radius on a medium map (see SPAWN_RADIUS_BY_SIZE). */
export const SPAWN_RADIUS = 6;
/** Starting troops of a nation (tribes x TRIBE_START_FACTOR). */
export const START_TROOPS = 25000;
/** @deprecated one troop pool: same as START_TROOPS */
export const START_INFANTRY = START_TROOPS;
export const START_GOLD = 600;
export const START_IRON = 0;
export const START_OIL = 0;
export const MAX_EVENTS = 200;
export const VICTORY_LAND_SHARE = 0.75;

/** Compact-map modifier: width and height x this (a quarter of the tiles). */
export const COMPACT_SCALE = 0.5;

/** Map sizes in tiles (grand scale: medium about half a million land tiles, huge about 1.8 million). */
export const MAP_SIZES: Record<MapSize, { width: number; height: number }> = {
  small: { width: 900, height: 560 },
  medium: { width: 1400, height: 880 },
  large: { width: 2000, height: 1250 },
  huge: { width: 2600, height: 1600 },
};

export interface TerrainInfo {
  name: string;
  color: [number, number, number];
  popPerTile: number;
  defense: number;
  speed: number;
  attack: Record<TroopType, number>;
  noBuild: BuildingType[];
}

export const TERRAIN: Record<TerrainId, TerrainInfo> = {
  0: { name: 'Deep water', color: [28, 58, 102], popPerTile: 0, defense: 1, speed: 0, attack: { infantry: 0, armor: 0, artillery: 0 }, noBuild: [] },
  1: { name: 'Shallow water', color: [46, 92, 145], popPerTile: 0, defense: 1, speed: 0, attack: { infantry: 0, armor: 0, artillery: 0 }, noBuild: [] },
  2: { name: 'Plains', color: [126, 168, 86], popPerTile: 30, defense: 1.0, speed: 1.0, attack: { infantry: 1.0, armor: 1.3, artillery: 1.0 }, noBuild: [] },
  3: { name: 'Forest', color: [62, 112, 58], popPerTile: 20, defense: 1.4, speed: 0.7, attack: { infantry: 1.15, armor: 0.6, artillery: 0.8 }, noBuild: [] },
  4: { name: 'Hills', color: [150, 140, 92], popPerTile: 15, defense: 1.6, speed: 0.6, attack: { infantry: 1.1, armor: 0.8, artillery: 1.2 }, noBuild: [] },
  5: { name: 'Mountains', color: [128, 118, 110], popPerTile: 5, defense: 2.5, speed: 0.35, attack: { infantry: 1.2, armor: 0.35, artillery: 0.6 }, noBuild: ['farm', 'airfield'] },
  6: { name: 'Desert', color: [214, 196, 132], popPerTile: 6, defense: 0.9, speed: 0.9, attack: { infantry: 0.85, armor: 1.2, artillery: 1.0 }, noBuild: ['farm'] },
  7: { name: 'Swamp', color: [92, 116, 84], popPerTile: 8, defense: 1.3, speed: 0.5, attack: { infantry: 1.0, armor: 0.4, artillery: 0.6 }, noBuild: ['farm', 'airfield', 'silo'] },
  8: { name: 'Tundra', color: [196, 206, 204], popPerTile: 8, defense: 1.1, speed: 0.8, attack: { infantry: 0.9, armor: 0.9, artillery: 1.0 }, noBuild: ['farm'] },
};

export const RESOURCE_COLORS: Record<number, [number, number, number]> = {
  1: [70, 70, 78], // iron
  2: [24, 20, 18], // oil
  3: [168, 196, 70], // fertile
};
export const RESOURCE_NAMES = ['None', 'Iron', 'Oil', 'Fertile'] as const;

// ---------- economy: one troop pool ----------
// Troops live in ONE pool (Player.troops: infantry, armor, artillery at home). The pool has a cap and regrows toward it
// (economy.ts). There are no workers: gold comes from a flat base income, land, cities, markets and trade.
/**
 * Troop cap = TROOP_CAP_BASE + TROOP_CAP_LAND x (land weight)^TROOP_CAP_LAND_EXP + CITY_TROOP_CAP per city level
 * + CAPITAL_TROOP_CAP + FARM_TROOP_CAP per farm (x2 on Fertile). Land weight = sum over owned land of the terrain's
 * pop/tile / 30 (plains 1, mountains 0.17; fallout tiles 0). Sublinear in land: about 130k at the start (110 tiles),
 * 430k at 5 000 plains tiles, 860k at 20 000, 1.25M at 40 000. Early land is worth a lot, a huge empire's last tiles
 * little; cities are the scaling lever. Tribes x TRIBE_CAP_FACTOR.
 */
export const TROOP_CAP_BASE = 60000;
export const TROOP_CAP_LAND = 2000;
export const TROOP_CAP_LAND_EXP = 0.6;
export const CITY_TROOP_CAP = 60000; // per city level
export const CAPITAL_TROOP_CAP = 40000;
export const FARM_TROOP_CAP = 12000; // per finished farm (x2 on Fertile)
/**
 * Growth per second = (TROOP_GROWTH_BASE + TROOP_GROWTH_K x troops^TROOP_GROWTH_EXP) x (1 - troops / cap). It peaks
 * at about 42% of the cap (0.73 / 1.73): a full bar barely grows, so spending troops is always right. Above the cap
 * (land lost) the same formula is negative and the pool shrinks back to it.
 */
export const TROOP_GROWTH_BASE = 60;
export const TROOP_GROWTH_K = 1.5;
export const TROOP_GROWTH_EXP = 0.73;
export const FARM_GROWTH_BONUS = 0.04; // +4% troop growth per finished farm (x2 on Fertile), counted up to FARM_MAX
export const FARM_MAX = 12;
/** Gold/s = (GOLD_BASE + GOLD_LAND x (land weight)^TROOP_CAP_LAND_EXP + CITY_GOLD per city level) x (1 + markets + Banking + doctrine) (GOLD_RULES). */
export const GOLD_BASE = 8;
export const GOLD_LAND = 0.45;
export const CITY_GOLD = 5; // per city level
export const MARKET_GOLD_BONUS = 0.12; // +12% gold per market
export const MARKET_MAX_BONUS = 0.8;
/**
 * How gold bonuses combine (balance round 4; scripts/rules.ts flips them for A/B runs, a real game never does).
 * marketCapFixed: Banking and the Merchant doctrine make each market level pay more, but all markets together still
 *   stop at MARKET_MAX_BONUS (before, they lifted the limit too: x1.44 with both at the limit).
 * stackAdd: the percentage gold bonuses (markets, Banking, the doctrine's gold) add up into one bonus instead of
 *   multiplying each other (+80% markets and +30% Banking = +110%, was x2.34). An early stack of every gold bonus
 *   (the economy pillar) no longer snowballs; a nation with one or two bonuses loses little.
 */
export const GOLD_RULES = { marketCapFixed: true, stackAdd: true };
export const IRON_PER_MINE = 5.0;
export const OIL_PER_WELL = 2.5;
export const BASE_SCIENCE = 2; // was 0.5 (3 in the first shop round): research is quicker, mostly at the start (labs add SCIENCE_PER_LAB each)
export const SCIENCE_PER_LAB = 1.0;
export const ARMOR_OIL_UPKEEP = 0.000004; // oil per armor unit per second (one well feeds about 600k armor)
export const AIRCRAFT_OIL_UPKEEP = 0.02; // oil per stored aircraft per second
export const NO_OIL_ARMOR_FACTOR = 0.5;
export const BARRACKS_GROWTH_BONUS = 0.1; // +10% troop growth per barracks
export const BARRACKS_LOSS_REDUCTION = 0.05;
export const BARRACKS_MAX = 3;
export const HOSPITAL_RECOVERY = 0.15; // share of attack losses that come back as troops, per hospital
export const HOSPITAL_MAX = 2;
export const CONVERT_RATE: Record<'armor' | 'artillery', number> = { armor: 400, artillery: 350 }; // units/s per building
/** Big armies convert faster: per building at least this share of the whole army per second. */
export const CONVERT_ARMY_SHARE = 0.0015;
/** Beyond their base rate, factories and arsenals spend at most this share of the gold income on conversion, so a big army can't pin gold at 0. */
export const CONVERT_GOLD_SHARE = 0.5;
export const CONVERT_COST: Record<'armor' | 'artillery', { gold: number; iron: number }> = {
  armor: { gold: 0.025, iron: 0.0008 },
  artillery: { gold: 0.02, iron: 0.0009 },
};

// ---------- troops ----------
export const TROOP_ATTACK: Record<TroopType, number> = { infantry: 1.0, armor: 2.2, artillery: 1.8 };
/** Artillery at home shells attackers: it defends like infantry (it used to be 0.6, a liability on defence). */
export const TROOP_DEFENSE: Record<TroopType, number> = { infantry: 1.0, armor: 1.5, artillery: 1.0 };
/** MATCHUP[attacker][defender] */
export const MATCHUP: Record<TroopType, Record<TroopType, number>> = {
  infantry: { infantry: 1.0, armor: 0.8, artillery: 1.3 },
  armor: { infantry: 1.4, armor: 1.0, artillery: 1.6 },
  artillery: { infantry: 1.3, armor: 0.7, artillery: 1.0 },
};
export const VULNERABILITY: Record<TroopType, number> = { infantry: 1.0, armor: 0.6, artillery: 1.0 };
export const ARTILLERY_UNESCORTED_SHARE = 0.4;
export const ARTILLERY_UNESCORTED_VULN = 1.8;
/**
 * Siege bonus: artillery attack x this against a tile a fort covers (fort multiplier >= FORT_DEFENSE). Lighter cover
 * (a watchtower, x1.2) gives part of it: x 1 + (this - 1) x (multiplier - 1) / (FORT_DEFENSE - 1). See
 * combat.artillerySiegeBonus.
 */
export const ARTILLERY_FORT_BONUS = 3;

// ---------- attacks ----------
// A click picks the TARGET OWNER (a nation, a tribe or wilderness), never a point: the whole shared border advances.
// Each tick an attack takes about (front tiles) x (rate per front tile) x 0.1 s tiles, in priority order (tiles it
// already half surrounds first, easy ground first, roughly first in first out). Troop types, terrain, forts, supply
// and techs only modify the costs and the speed (combat.ts).
/** Wilderness: troops lost per tile = this x terrain defence (plains 16, mountains 40), / attack power per unit. */
export const NEUTRAL_LOSS_PER_TILE = 16;
/**
 * Wilderness speed: tiles/s per front tile = NEUTRAL_FRONT_RATE / clamp(NEUTRAL_SPEED_TROOPS / troops, 5, 100).
 * About 3/s per front tile with 5 000 troops, at most 4/s (a flood fill) and 0.2/s for a handful.
 */
export const NEUTRAL_FRONT_RATE = 20;
export const NEUTRAL_SPEED_TROOPS = 33000;
export const NEUTRAL_SPEED_CLAMP: [number, number] = [5, 100];
/**
 * Nations: tiles/s per front tile on plains at even odds; divided by clamp(1 / odds, ODDS_SPEED) when outnumbered
 * (hopeless odds crawl, down to x0.13); outnumbering speeds it up modestly along the force-limit curve below
 * (ODDS_SPEED_GAIN; [0] is the ceiling, x1.25).
 */
export const NATION_FRONT_RATE = 5.2;
export const ODDS_SPEED: [number, number] = [0.8, 7.5];
/**
 * Attacker losses per tile vs a nation: ATTACK_LOSS_BASE x terrain defence x forts x loss factor x (LOSS_FLAT +
 * LOSS_DENSITY x defender density) / attack power per unit, x heartland and last-stand bonuses. Odds = attack strength
 * / the defender's home army strength: send more, lose less (loss factor x0.61 at 2:1, x0.54 at 3:1, never under
 * OUTNUMBER_LOSS[0] (force limit); clamp(1 / odds) up to x2 at 1:2 or worse).
 */
export const ATTACK_LOSS_BASE = 200;
export const OUTNUMBER_LOSS: [number, number] = [0.52, 2];
export const LOSS_FLAT = 0.8;
export const LOSS_DENSITY = 0.04;
/** The defender loses this x its density (home troops per tile) for every tile taken. */
export const DEFENDER_LOSS_PER_TILE = 1;
/** Attacking a tribe costs x this (they are food). */
export const TRIBE_TARGET_LOSS = 0.7;
/** Tribes expanding into wilderness pay x this. */
export const TRIBE_NEUTRAL_LOSS = 0.5;
/** A front counts as at least this many tiles (a beachhead or a gap still moves). */
export const FRONT_MIN_TILES = 4;
/** Performance guard: at most this many tiles per attack per tick (never reached by normal fronts). */
export const MAX_TILES_PER_TICK = 1500;
export const ARMOR_SPEED_BONUS = 0.6; // speed x (1 + armorShare * this)
export const ARTILLERY_SLOW = 0.15; // speed x (1 - artilleryShare * this)
/** Fronts move x this slower through a fort's cover. */
export const FORT_SLOW = 2;
/** Guns breach forts: the extra fort slowdown x (1 - artillery share x this), gone at 50% artillery. */
export const ARTILLERY_FORT_BREACH = 2;
/** Front priority (lower first): tick + (FRONT_JITTER_MIN .. +SPAN) x (1 - NEIGHBOUR x owned 4-neighbours + TERRAIN x (1/speed - 1)). */
export const FRONT_JITTER_MIN = 8;
export const FRONT_JITTER_SPAN = 10;
export const FRONT_NEIGHBOUR_WEIGHT = 0.25;
export const FRONT_TERRAIN_WEIGHT = 0.5;
// ---------- force limit, heartland, last stand (DESIGN 4.6) ----------
/**
 * Force limit: odds (attack strength / the defender's home army defence) past this add strongly diminishing benefit.
 * Effective odds e = odds up to it, then K + K x FORCE_LIMIT_TAIL x x / (x + K) with x = odds - K, so e never passes
 * K x (1 + FORCE_LIMIT_TAIL): a 10x army fights like a 3.5x one.
 */
export const FORCE_LIMIT_ODDS = 3;
export const FORCE_LIMIT_TAIL = 0.25;
/**
 * Outnumbering (e > 1) speeds the front up by x (1 + ODDS_SPEED_GAIN x (e - 1) / (e - 1 + ODDS_SPEED_HALF)) (x1.2
 * at 2:1, x1.24 at 3:1, never more than x1.25) and cuts attacker losses by x (1 - OUTNUMBER_LOSS_GAIN x (e - 1) /
 * (e - 1 + OUTNUMBER_LOSS_HALF)) (x0.69 at 3:2, x0.61 at 2:1, x0.54 at 3:1, x0.52 at most). Being outnumbered
 * (e < 1) still uses ODDS_SPEED / OUTNUMBER_LOSS[1] (x 1 / clamp(1 / e, ...)).
 */
export const ODDS_SPEED_GAIN = 0.3;
export const ODDS_SPEED_HALF = 0.5;
export const OUTNUMBER_LOSS_GAIN = 0.55;
export const OUTNUMBER_LOSS_HALF = 0.4;
/**
 * Heartland: tiles of a nation within this radius of its CAPITAL (not other cities) defend better: attacker losses
 * x (1 + HEARTLAND_DEFENSE x f) and the front x 1 / (1 + HEARTLAND_SLOW x f) slower, f = 1 at the capital fading
 * linearly to 0 at the edge. Radius = BASE + PER_SQRT_TILE x sqrt(tiles) + PER_CITY_LEVEL x the capital's city level,
 * at most MAX. When the capital is lost, the heartland moves to the new one after HEARTLAND_MOVE_SECONDS. Tribes have
 * none.
 */
export const HEARTLAND_RADIUS_BASE = 9;
export const HEARTLAND_RADIUS_PER_SQRT_TILE = 0.12;
export const HEARTLAND_RADIUS_PER_CITY_LEVEL = 1.5;
export const HEARTLAND_RADIUS_MAX = 30;
export const HEARTLAND_DEFENSE = 0.8;
export const HEARTLAND_SLOW = 0.6;
export const HEARTLAND_MOVE_SECONDS = 30;
/**
 * Last stand: a nation much smaller than its attacker (gap = the larger of army ratio and land ratio, whole armies
 * incl. troops out in attacks) defends better everywhere: bonus b = LAST_STAND_MAX x clamp((gap - START) / (FULL -
 * START), 0, 1); attacker losses x (1 + b), the front x 1 / (1 + LAST_STAND_SLOW x b) slower. Tribes neither get nor
 * trigger it.
 */
export const LAST_STAND_START = 2;
export const LAST_STAND_FULL = 8;
export const LAST_STAND_MAX = 1;
export const LAST_STAND_SLOW = 1;
/** Heartland x last stand never multiplies a tile's defence (losses) or slowdown by more than this. */
export const DEFENSE_BONUS_CAP = 3.5;

/** Retreat: share of the troops lost (vs a nation; wilderness: nothing). */
export const RETREAT_LOSS = 0.25;
export const MIN_ATTACK_TROOPS = 100;
export const MAX_ATTACKS_PER_PLAYER = 8;
/** A landed invasion's beachhead tile is a supply source for this long (seconds). */
export const BEACHHEAD_SUPPLY_SECONDS = 60;
/** Clicking land you can't reach by land sends a transport to the nearest coast of that owner within this radius. */
export const BOAT_LANDING_RADIUS = 120;

// ---------- endgame ----------
/** A nation with fewer tiles than this collapses when hit: the attacker takes all of its land at once. */
export const ENDGAME_SMALL_TILES = 150;
/**
 * A human nation's first this many seconds of game time: it neither collapses when hit nor is absorbed when
 * surrounded (its 81-tile start is under ENDGAME_SMALL_TILES), so a new or slow player gets time to grow.
 */
export const HUMAN_GRACE_SECONDS = 180;
/** Longer on the easier difficulties (seconds; missing = HUMAN_GRACE_SECONDS): an idle new player isn't swallowed at once. */
export const HUMAN_GRACE_BY_DIFFICULTY: Partial<Record<Difficulty, number>> = { easy: 600, normal: 360 };
/** Same for tribes (they are food). */
export const TRIBE_ANNEX_TILES = 250;
/** Every this many seconds (per player, staggered): enclaves fully surrounded by one hostile nation are annexed by it. */
export const ENCLAVE_CHECK_SECONDS = 2;
/** Overtime: after this many minutes the land share needed to win drops by OVERTIME_DROP_PER_MINUTE ... */
export const OVERTIME_MINUTES = 25;
export const OVERTIME_DROP_PER_MINUTE = 0.01;
/** ... down to this share. */
export const OVERTIME_MIN_SHARE = 0.5;

// ---------- supply ----------
// Cheap model: a front tile's supply distance is the straight-line distance to the nearest own supply source
// (capital, finished cities and forts, live beachheads), no path search.
export const SUPPLY_RANGE = 110;
export const MIN_SUPPLY_EFF = 0.45;
export const DEFENDER_NO_SUPPLY = 0.85;

// ---------- supply lines ----------
// Supply runs over a network (supplylines.ts). Hubs: the capital, finished cities, factories, ports and forts (and live
// beachheads). Each hub lays a rail to its nearest own hubs over its own land; a port runs a convoy lane to its nearest
// own port or beachhead on another landmass. A fort or beachhead the network does not reach from the capital is cut:
// it is no supply source until a route reaches it again. Cities stay sources (they feed themselves); the capital can
// never be hit or cut. Bombs, missiles and shells on a hub damage it: routes do not pass it until it is repaired.
export const SUPPLY_LINES = {
  /** rails a hub lays to its nearest own hubs */
  railLinks: 3,
  /** a rail is dropped when shorter rails go round it even with any one hub out, each detour at most this many times
   *  as long as the rail [numerator, denominator] (supplylines.pruneRails) */
  railPruneDetour: [2, 1] as readonly [number, number],
  /** ... or when one detour over shorter rails is at most this many times as long (a line that runs through a hub on
   *  the way: that hub now carries it) */
  railPruneThrough: [23, 20] as readonly [number, number],
  /** ... through hubs within this many tiles of the straight line between its two ends */
  railPruneLane: 12,
  /** longest rail, in tiles between the two hubs (straight line) */
  railMaxDist: 120,
  /** longest bridge, in water tiles crossed in a straight line */
  bridgeMax: 3,
  /** the route search looks this many tiles round the box of the two hubs (a detour round enemy land) */
  railMargin: 14,
  /** the route search gives up after this many tiles (no rail between those two hubs) */
  railSearchNodes: 6000,
  /** route searches per network check at most (the rest wait for the next check: no tick spikes) */
  railSearchesPerCheck: 24,
  /** a hub where this many rails meet is a junction (a rail yard) */
  junctionDegree: 3,
  /** longest convoy lane, in tiles (straight line) */
  seaMaxDist: 400,
  /** each nation's network is checked every this many ticks (staggered by id) */
  checkTicks: 10,
  /** a hub cluster cut off by enemy land is flooded for a way home again after this many seconds */
  floodRetrySeconds: 5,
  /** a rail that could not be laid is tried again after this many seconds */
  retrySeconds: 20,
  /** a damaged hub repairs itself in this many seconds (with Logistics: repairSecondsLogistics) */
  repairSeconds: 45,
  repairSecondsLogistics: 30,
  /** a working own Flak site or SAM site covering the hub cuts the repair by this many seconds (once, no stacking) */
  repairAirDefenseCut: 10,
  /** after a repair the hub cannot be damaged for this many seconds */
  guardSeconds: 30,
  /** a convoy leaves on every lane every this many seconds and sails for convoySailSeconds */
  convoyEverySeconds: 30,
  convoySailSeconds: 10,
  /** an enemy warship or submarine within this many tiles of a lane while a convoy sails sinks it */
  convoySinkRadius: 10,
  /** strategic wings, AI strikes: enemy sources within this many tiles of the front count as that front's */
  frontRadius: 160,
  /** strategic sorties: the best hub scores this much over the best other raid target (one bomber goes there) */
  raidHubBonus: 2,
  /** AI and advisor: a hub whose damage would cut at least this many sources needs a second route */
  riskMinSources: 2,
} as const;

// ---------- buildings ----------
// Buildings are few and levelled (DESIGN section 5): a build order near an own building of the same type upgrades it
// (BUILDING_UPGRADE_RADIUS), otherwise the sim snaps the order to the nearest valid own tile (BUILDING_SNAP_RADIUS)
// at least the map size's spacing away from every other building. Every effect scales with the level.
export interface BuildingInfo {
  name: string;
  hotkey: string;
  cost: number; // gold
  iron: number;
  /** price x (1 + costGrowth x levels of this type you already own, incl. unfinished and upgrading) */
  costGrowth: number;
  buildTime: number; // seconds (an upgrade takes the same time)
  tech: TechId | null;
  coastal: boolean;
  radius: number; // effect radius in tiles at level 1, 0 if none
  /** highest level (upgrades stop there) */
  maxLevel: number;
  description: string;
  /** captured with the tile (else destroyed when the tile is taken) */
  capturable: boolean;
}

/** Minimum distance (tiles, straight line) between any two buildings on a medium map; see BUILDING_MIN_SPACING_BY_SIZE. */
export const BUILDING_MIN_SPACING = 12;
/** Minimum distance between any two buildings per map size (grand-scale maps: fewer, bigger buildings). */
export const BUILDING_MIN_SPACING_BY_SIZE: Record<MapSize, number> = { small: 10, medium: 12, large: 14, huge: 15 };
/** A build order within this many tiles of an own building of the same type upgrades that building. */
export const BUILDING_UPGRADE_RADIUS = 12;
/** Otherwise the order snaps to the nearest valid own tile within this many tiles of the clicked one. */
export const BUILDING_SNAP_RADIUS = 10;
export const COST_GROWTH = 0.35;

export const BUILDINGS: Record<BuildingType, BuildingInfo> = {
  city: { name: 'City', hotkey: '1', cost: 800, iron: 0, costGrowth: 0.5, buildTime: 8, tech: null, coastal: false, radius: 0, maxLevel: 6, capturable: true, description: 'More troops (+60k cap) and gold per level; a supply source. Build near it again to upgrade.' },
  farm: { name: 'Farm', hotkey: '2', cost: 300, iron: 0, costGrowth: 0.3, buildTime: 4, tech: null, coastal: false, radius: 0, maxLevel: 5, capturable: true, description: 'More troops (+12k cap) and +4% troop growth per level, double on Fertile land.' },
  market: { name: 'Market', hotkey: '3', cost: 500, iron: 0, costGrowth: 0.4, buildTime: 5, tech: null, coastal: false, radius: 0, maxLevel: 5, capturable: true, description: '+12% gold per level (all markets together at most +80%).' },
  mine: { name: 'Mine', hotkey: '4', cost: 400, iron: 0, costGrowth: 0.3, buildTime: 5, tech: null, coastal: false, radius: 2, maxLevel: 5, capturable: true, description: 'Iron per level (armor, artillery and forts need it). Must be next to an Iron deposit you own.' },
  oilWell: { name: 'Oil Well', hotkey: '5', cost: 450, iron: 20, costGrowth: 0.3, buildTime: 6, tech: null, coastal: false, radius: 2, maxLevel: 5, capturable: true, description: 'Oil per level (armor and aircraft burn it). Must be next to an Oil deposit you own.' },
  barracks: { name: 'Barracks', hotkey: '6', cost: 600, iron: 0, costGrowth: 0.6, buildTime: 6, tech: null, coastal: false, radius: 0, maxLevel: 3, capturable: true, description: '+10% troop growth and -5% infantry losses per level (3 levels count).' },
  factory: { name: 'Factory', hotkey: '7', cost: 900, iron: 60, costGrowth: 0.5, buildTime: 10, tech: null, coastal: false, radius: 0, maxLevel: 5, capturable: true, description: 'Turns troops into Armor (fast, strong on open ground; burns oil). Faster per level.' },
  arsenal: { name: 'Arsenal', hotkey: '8', cost: 800, iron: 60, costGrowth: 0.5, buildTime: 10, tech: null, coastal: false, radius: 0, maxLevel: 5, capturable: true, description: 'Turns troops into Artillery (beats forts; fires barrages). Faster per level.' },
  fort: { name: 'Fort', hotkey: '9', cost: 700, iron: 30, costGrowth: 0.35, buildTime: 8, tech: null, coastal: false, radius: 20, maxLevel: 5, capturable: true, description: 'Attackers lose x2 and move half as fast nearby; a supply source. Stronger and wider per level. Artillery beats forts.' },
  watchtower: { name: 'Watchtower', hotkey: 'Q', cost: 350, iron: 0, costGrowth: 0.3, buildTime: 4, tech: null, coastal: false, radius: 80, maxLevel: 3, capturable: true, description: 'Shows the troop mix of nearby enemies, +20% defence close by, warns of planes and landings. With fog of war on it also sees far. Wider per level.' },
  port: { name: 'Port', hotkey: 'E', cost: 700, iron: 0, costGrowth: 0.4, buildTime: 8, tech: null, coastal: true, radius: 0, maxLevel: 5, capturable: true, description: 'Coastal. Trade ships (gold), free fast transports, warships. More of all per level.' },
  lab: { name: 'Research Lab', hotkey: 'R', cost: 750, iron: 0, costGrowth: 0.7, buildTime: 8, tech: null, coastal: false, radius: 0, maxLevel: 5, capturable: true, description: '+1 science/s per level.' },
  hospital: { name: 'Hospital', hotkey: 'H', cost: 600, iron: 0, costGrowth: 0.6, buildTime: 6, tech: 'medicine', coastal: false, radius: 0, maxLevel: 2, capturable: true, description: '15% of your attack losses come back as troops, per level (2 levels count).' },
  airfield: { name: 'Airfield', hotkey: 'F', cost: 1200, iron: 80, costGrowth: 0.5, buildTime: 12, tech: 'flight', coastal: false, radius: 80, maxLevel: 3, capturable: false, description: 'Bombers, fighters (cover nearby) and paratroopers. More planes, range and drop size per level.' },
  sam: { name: 'SAM Site', hotkey: 'G', cost: 900, iron: 60, costGrowth: 0.4, buildTime: 8, tech: 'radar', coastal: false, radius: 60, maxLevel: 3, capturable: false, description: 'Shoots down planes and missiles nearby; one more shot per salvo and a wider reach per level.' },
  silo: { name: 'Missile Silo', hotkey: 'N', cost: 2000, iron: 150, costGrowth: 0.6, buildTime: 15, tech: 'rocketry', coastal: false, radius: 0, maxLevel: 3, capturable: false, description: 'Launches rockets (Rocketry) and atom bombs (Nuclear Fission); one launch slot per level.' },
};
export const BUILDING_ORDER: BuildingType[] = [
  'city', 'farm', 'market', 'mine', 'oilWell', 'barracks', 'factory', 'arsenal', 'fort',
  'watchtower', 'port', 'lab', 'hospital', 'airfield', 'sam', 'silo',
];
/** @deprecated use BUILDINGS.city.maxLevel (buildings.buildingMaxLevel) */
export const CITY_MAX_LEVEL = BUILDINGS.city.maxLevel;
export const FORT_DEFENSE = 2.0;
export const FORT_DEFENSE_TECH = 2.5;
export const FORT_RADIUS_TECH = 28;
/** Per fort level above 1: defence multiplier + this, radius + FORT_LEVEL_RADIUS tiles. */
export const FORT_LEVEL_DEFENSE = 0.25;
export const FORT_LEVEL_RADIUS = 3;
export const WATCHTOWER_DEF = 1.2;
export const WATCHTOWER_DEF_RADIUS = 12;
/** Watchtower intel radius + this per level above 1 (Radar doubles the total). */
export const WATCHTOWER_LEVEL_RADIUS = 20;
/** SAM radius + this per level above 1 (a level-L SAM fires L shots before it must reload). */
export const SAM_LEVEL_RADIUS = 10;
/** Airfield fighter cover radius + this per level above 1. */
export const AIRFIELD_LEVEL_RADIUS = 15;
/** Trade ship gold x (1 + this x (port level - 1)). */
export const PORT_LEVEL_TRADE = 0.5;
export const BUILDING_DEMOLISH_REFUND = 0.25;
/** Damaged buildings (barrages) repair this much hp per second (hp 1 = intact). */
export const BUILDING_REPAIR_PER_S = 0.01;

// ---------- special land abilities ----------
/**
 * Paratroopers (Action 'paradrop', units.ts): needs Flight and a finished own Airfield. Infantry board a cargo plane
 * (UNITS.transportPlane, flies like a bomber and can be shot down by SAMs and fighters on the way; troops aboard die)
 * to an enemy or neutral land tile within PARADROP_RANGE (+ PARADROP_RANGE_PER_LEVEL per airfield level above 1).
 * On arrival an attack starts from that tile against its owner (a beachhead: the tile is taken first), or the troops
 * come home if it is own / allied land by then. Per drop at most airfield level x max(PARADROP_TROOPS_PER_LEVEL,
 * PARADROP_ARMY_SHARE_PER_LEVEL x your whole army). One drop per airfield every PARADROP_COOLDOWN seconds.
 */
export const PARADROP_RANGE = 120;
export const PARADROP_RANGE_PER_LEVEL = 30;
export const PARADROP_COOLDOWN = 30;
export const PARADROP_TROOPS_PER_LEVEL = 15000;
export const PARADROP_ARMY_SHARE_PER_LEVEL = 0.05;
export const PARADROP_MIN_TROOPS = 500;
/**
 * Artillery barrage (Action 'barrage', barrage.ts): needs at least BARRAGE_MIN_ARTILLERY artillery (at home and in
 * attacks). Target: enemy land within BARRAGE_RANGE (Ballistics x BARRAGE_BALLISTICS_RANGE) of your own land. The
 * shells land BARRAGE_DELAY seconds later on a disc of BARRAGE_RADIUS: they kill defender troops
 * (BARRAGE_KILL_MAX x artillery / (artillery + BARRAGE_KILL_HALF), at most BARRAGE_KILL_ARMY_SHARE of each victim's
 * home army), knock out forts and SAM sites (-BARRAGE_BUILDING_DAMAGE hp, no effect for BARRAGE_DISABLE_SECONDS;
 * shells are not aircraft, SAMs never stop them) and destroy other buildings with BARRAGE_DESTROY_CHANCE. The front
 * does not move. One barrage per player every BARRAGE_COOLDOWN seconds (Ballistics: BARRAGE_COOLDOWN_BALLISTICS).
 */
export const BARRAGE_MIN_ARTILLERY = 2000;
export const BARRAGE_RANGE = 20;
export const BARRAGE_BALLISTICS_RANGE = 1.5;
export const BARRAGE_RADIUS = 6;
export const BARRAGE_DELAY = 2;
export const BARRAGE_COOLDOWN = 15;
export const BARRAGE_COOLDOWN_BALLISTICS = 10;
export const BARRAGE_GOLD = 100;
/** Kills scale with the guns: about 15% of your artillery count for small batteries, 10% at 1M, at most 300k. */
export const BARRAGE_KILL_MAX = 300000;
export const BARRAGE_KILL_HALF = 2000000;
export const BARRAGE_KILL_ARMY_SHARE = 0.08;
export const BARRAGE_BUILDING_DAMAGE = 0.25;
export const BARRAGE_DISABLE_SECONDS = 20;
export const BARRAGE_DESTROY_CHANCE = 0.1;

// ---------- research ----------
export interface TechInfo {
  name: string;
  tier: number;
  science: number; // points needed (Research tab; Arsenal items are bought instead: ARSENAL_PRICES)
  gold: number; // paid when starting (Research tab)
  requires: TechId[];
  description: string;
  /**
   * Exclusive choice group (techtree.ts): researching one tech of a group locks the others of that group for the
   * rest of the game. Absent = an ordinary tech.
   */
  exclusiveGroup?: string;
  /** at least one of these must be researched too (a tech after a choice: either branch leads on) */
  requiresAny?: TechId[];
}
export const TECHS: Record<TechId, TechInfo> = {
  agriculture: { name: 'Agriculture', tier: 1, science: 150, gold: 300, requires: [], description: 'Farms +50% growth.' },
  metallurgy: { name: 'Metallurgy', tier: 1, science: 150, gold: 300, requires: [], description: 'Iron +50%; armor and artillery cost 25% less iron.' },
  logistics: { name: 'Logistics', tier: 1, science: 150, gold: 300, requires: [], description: 'Supply range +50%, attack speed +15%.' },
  fortification: { name: 'Fortification', tier: 1, science: 150, gold: 300, requires: [], description: 'Forts x2.5 and radius 28.' },
  navigation: { name: 'Navigation', tier: 1, science: 150, gold: 300, requires: [], description: 'Warships; transports +50% speed and +1 at sea.' },
  banking: { name: 'Banking', tier: 2, science: 300, gold: 600, requires: ['agriculture'], description: 'Gold +30% (added to the market bonus); each market level pays 25% more, all markets still at most +80%.' },
  medicine: { name: 'Medicine', tier: 2, science: 300, gold: 600, requires: ['agriculture'], description: 'Hospitals; troop growth +20%.' },
  mechanization: { name: 'Mechanization', tier: 2, science: 600, gold: 600, requires: ['metallurgy'], description: 'Armor +25% attack and defence.' },
  ballistics: { name: 'Ballistics', tier: 2, science: 300, gold: 600, requires: ['metallurgy'], description: 'Artillery +30% attack; unescorted penalty starts at 55%; barrages reach x1.5 farther and reload faster.' },
  flight: { name: 'Flight', tier: 2, science: 600, gold: 600, requires: ['logistics'], description: 'Airfields, bombers and fighters.' },
  industrialization: { name: 'Industrialization', tier: 3, science: 1300, gold: 1000, requires: ['mechanization'], description: 'Factories and arsenals convert twice as fast; mines and wells +25%.' },
  combinedArms: { name: 'Combined Arms', tier: 3, science: 1300, gold: 1000, requires: ['mechanization', 'ballistics'], description: '+20% attack when every troop type is at least 15% of the force.' },
  radar: { name: 'Radar', tier: 3, science: 1300, gold: 1000, requires: ['flight'], description: 'SAM sites; watchtower radius x2.' },
  rocketry: { name: 'Rocketry', tier: 3, science: 1300, gold: 1000, requires: ['ballistics'], description: 'Missile silos and rockets.' },
  nuclearFission: { name: 'Nuclear Fission', tier: 4, science: 14000, gold: 3000, requires: ['rocketry', 'industrialization'], description: 'Atom bombs.' },
  // ---- branches with exclusive choices (techtree.ts; numbers in the TECH_EFFECTS block below) ----
  propaganda: { name: 'Propaganda', tier: 2, science: 300, gold: 600, requires: ['agriculture'], description: 'Attacks on your land cost the attacker 12% more troops.' },
  railways: { name: 'Railways', tier: 3, science: 1300, gold: 1000, requires: ['logistics'], description: 'Supply range +25%, fronts +10% faster, tank divisions 20% cheaper, +1 division per 2 Factory levels.' },
  stockExchange: { name: 'Stock Exchange', tier: 3, science: 1300, gold: 1000, requires: ['banking'], exclusiveGroup: 'finance', description: 'Saved gold earns interest (up to +20% gold income while you hold a reserve).' },
  freeTrade: { name: 'Free Trade', tier: 3, science: 1300, gold: 1000, requires: ['banking'], exclusiveGroup: 'finance', description: 'Your trade ships pay 60% more; markets cost 30% less.' },
  blitzTactics: { name: 'Blitz Tactics', tier: 3, science: 1300, gold: 1000, requires: ['mechanization'], exclusiveGroup: 'landDoctrine', description: 'Armor-heavy attacks advance up to 30% faster; tank divisions faster and deeper.' },
  trenchWarfare: { name: 'Trench Warfare', tier: 3, science: 1300, gold: 1000, requires: ['mechanization'], exclusiveGroup: 'landDoctrine', description: 'Your land defends 15% better, enemy fronts against you 15% slower, forts 25% cheaper; your trenches dig 1.5x faster, one level deeper.' },
  // Navy path (Arsenal, variants.ts): Surface fleet (Destroyers -> Battleships) OR Silent service (Submarines -> Carriers)
  carriers: { name: 'Carriers', tier: 4, science: 3500, gold: 1500, requires: ['submarines'], description: 'Build carriers: a moving airfield. Your air wings strike from them far out at sea; their fighters shoot down enemy bombers and cargo planes nearby.' },
  submarines: { name: 'Submarines', tier: 3, science: 2200, gold: 1000, requires: ['navigation'], exclusiveGroup: 'navalDoctrine', description: 'Silent service: build submarines. Hidden from enemies until close; they hit trade ships and transports much harder, blockade further and capture richer cargo. No shore bombardment.' },
  // Air path (Arsenal): Ground-attack planes (-> Jet Engines) OR Heavy bombers (-> Strategic Bombing)
  jetEngines: { name: 'Jet Engines', tier: 4, science: 3500, gold: 1500, requires: ['groundAttack'], description: 'Bombers and cargo planes fly 40% faster; bombers survive one more hit; escorts win their duels.' },
  strategicBombing: { name: 'Strategic Bombing', tier: 4, science: 3500, gold: 1500, requires: ['heavyBombers'], description: 'Bombs hit a 40% wider area, wreck more buildings and burn 6% of the victim\'s gold and iron.' },
  diplomaticCorps: { name: 'Diplomatic Corps', tier: 3, science: 1300, gold: 1000, requires: ['propaganda'], exclusiveGroup: 'statecraft', description: 'Allies trust you sooner, help more (aid +40%) and can be asked twice as often.' },
  conscription: { name: 'Conscription', tier: 3, science: 1300, gold: 1000, requires: ['propaganda'], exclusiveGroup: 'statecraft', description: 'Troop cap +5%, troop growth +6%, mercenaries 25% cheaper.' },
  industrialBoom: { name: 'Industrial Boom', tier: 4, science: 4000, gold: 2000, requires: ['banking'], requiresAny: ['stockExchange', 'freeTrade'], description: 'Gold, iron and oil +12%.' },
  massMobilization: { name: 'Mass Mobilization', tier: 5, science: 12000, gold: 3000, requires: ['industrialBoom'], exclusiveGroup: 'capstone', description: 'Troop cap +12% and every attack +6% stronger.' },
  automation: { name: 'Automation', tier: 5, science: 12000, gold: 3000, requires: ['industrialBoom'], exclusiveGroup: 'capstone', description: 'Buildings and upgrades build 35% faster and cost 10% less.' },  // ---- special upgrades: behaviour, not stats (specials.ts; numbers in the SPECIALS block) ----
  amphibiousTanks: { name: 'Amphibious Tanks', tier: 3, science: 2200, gold: 1000, requires: ['mechanization', 'navigation'], description: 'Tank divisions wade across straits and rivers up to 5 tiles wide (moves and spearheads); each landing costs 8% of the division, and warships and mines hit divisions in the water.' },
  earlyWarning: { name: 'Early Warning', tier: 4, science: 3500, gold: 1500, requires: ['radar'], description: 'SAMs and fighters engage 40% farther out; your coast and air sites spot enemy submarines from twice as far; night bombers dodge you much less.' },
  navalMines: { name: 'Naval Mines', tier: 3, science: 2200, gold: 1000, requires: ['navigation', 'fortification'], description: 'The sea around your ports is mined: enemy warships and submarines there take damage, invasions sailing through lose troops. Your ships and your allies\' are safe; escorts sweep a lane.' },
  dropTanks: { name: 'Drop Tanks', tier: 3, science: 2200, gold: 1000, requires: ['flight'], description: 'Air wings reach 60% farther, paratroopers 50% farther, fighter patrols cover 30% more.' },
  nightBombing: { name: 'Night Bombing', tier: 3, science: 2200, gold: 1000, requires: ['flight'], description: 'Bombers dodge 75% of SAM and fighter fire (35% against Early Warning) but bomb less accurately: scattered, 25% weaker.' },
  // ---- arsenal: vehicle variant paths, shared unlocks, masteries (arsenal.ts, variants.ts; numbers in ARSENAL) ----
  destroyers: { name: 'Destroyers', tier: 3, science: 2200, gold: 1000, requires: ['navigation'], exclusiveGroup: 'navalDoctrine', description: 'Surface fleet: build destroyers. Fast; they spot submarines nearby and hit them very hard.' },
  battleships: { name: 'Battleships', tier: 4, science: 3500, gold: 1500, requires: ['destroyers'], description: 'Build battleships: slow and expensive, very tough; they shell enemy coast from twice as far and much harder.' },
  lightTanks: { name: 'Light Tanks', tier: 3, science: 2200, gold: 1000, requires: ['mechanization'], exclusiveGroup: 'armorPath', description: 'Your tank divisions become light tanks: cheaper and much faster, deeper thin spearheads that reveal the enemy ahead. Forts, hills and mountains hurt them more.' },
  heavyTanks: { name: 'Heavy Tanks', tier: 3, science: 2200, gold: 1000, requires: ['mechanization'], exclusiveGroup: 'armorPath', description: 'Your tank divisions become heavy tanks: slower and dearer, but they break through forts and mountains and hold ground better.' },
  deepRaids: { name: 'Deep Raids', tier: 4, science: 3500, gold: 1500, requires: ['lightTanks'], description: 'Light tank spearheads run 30% deeper and 15% faster; divisions refit 50% faster.' },
  siegeTanks: { name: 'Siege Tanks', tier: 4, science: 3500, gold: 1500, requires: ['heavyTanks'], description: 'Heavy spearheads knock out the forts they pass and lose half as much in forts and mountains.' },
  groundAttack: { name: 'Ground-attack Planes', tier: 3, science: 2200, gold: 1000, requires: ['flight'], exclusiveGroup: 'airDoctrine', description: 'Your bombers become ground-attack planes: front support strikes hit 60% harder; strategic raids are weaker.' },
  heavyBombers: { name: 'Heavy Bombers', tier: 3, science: 2200, gold: 1000, requires: ['flight'], exclusiveGroup: 'airDoctrine', description: 'Your bombers become heavy bombers: strategic raids hit 70% harder, 50% longer range, one more hit; front support is weaker.' },
  mechInfantry: { name: 'Mechanized Infantry', tier: 3, science: 2200, gold: 1000, requires: ['mechanization'], description: 'Infantry rides with your tanks: spearheads lose 15% less, and the land they take holds (attacks on it cost 40% more for a minute).' },
  reconPlanes: { name: 'Recon Planes', tier: 3, science: 1500, gold: 800, requires: ['flight'], description: 'Airfields fly recon: reveal enemy armies, doctrines, buildings and submarines in a wide circle for 40 seconds. Enemy fighters shoot recon planes down on the way.' },
  navalMastery: { name: 'Naval Mastery', tier: 5, science: 8000, gold: 3000, requires: ['navigation'], requiresAny: ['battleships', 'carriers'], description: 'Mastery: warships earn veterancy twice as fast; bombardment and naval support reach 30% further; +2 warships; warships, destroyers, battleships and submarines fire cruise missiles at the coast (a submarine is revealed for 8 s when it fires).' },
  armorMastery: { name: 'Armor Mastery', tier: 5, science: 8000, gold: 3000, requires: ['mechanization'], requiresAny: ['deepRaids', 'siegeTanks'], description: 'Mastery: encirclements collapse pockets three times as big and destroy more of the troops caught in them. Unlocks the Breakthrough order for tank divisions.' },
  // ---- Arsenal Defense row (defense.ts; numbers in the DEFENSE block): no buildings of its own, it arms Forts and Cities ----
  flakGuns: { name: 'Flak Guns', tier: 3, science: 2200, gold: 1000, requires: ['fortification'], exclusiveGroup: 'defenseDoctrine', description: 'Your finished Forts and Cities fire flak: enemy bombers, ground-attack planes and cargo planes flying through lose up to 65% of their effect, and badly hit ones turn home. Rockets, missiles and recon planes fly too fast or too high.' },
  tankTraps: { name: 'Tank Traps', tier: 3, science: 2200, gold: 1000, requires: ['fortification'], exclusiveGroup: 'defenseDoctrine', description: 'Your land within 20 tiles beyond the reach of your finished Forts is laid with mines and steel hedgehogs: enemy tank spearheads there slow to 58% and lose troops, on dug-in land (trench level 1 or more) to 40%. Siege Tanks drive through; barrages flatten the dug-in part.' },
  trackingRadar: { name: 'Tracking Radar', tier: 4, science: 3500, gold: 1500, requires: ['flakGuns', 'radar'], description: 'Every SAM site of yours gets a tracking radar: an enemy stealth bomber that stays within half its reach for 3 s is spotted, and your SAMs and fighters can shoot at it then. Stealth bombers take 2 hits; one shot down takes 3 minutes to replace.' },
  coastalBatteries: { name: 'Coastal Batteries', tier: 4, science: 3500, gold: 1500, requires: ['tankTraps'], description: 'Your finished Ports, and Forts within 4 tiles of the coast, fire big guns every 2 s at one enemy warship of a nation at war with you, up to 30 tiles out: cruise missile ships first, then ships shelling your coast. Enemy transports sailing through that range lose about 1% of their troops per tile, up to 40% per landing. Battleships outrange them and can shell them silent.' },
  antiRadar: { name: 'Anti-radar Missiles', tier: 3, science: 2200, gold: 1000, requires: ['flight'], description: 'Airfields fire anti-radar missiles at enemy SAM sites whose radar is on (they fired in the last 10 s): a hit knocks the SAM out for 30 s. Other SAM sites can shoot the missile down, the one it aims at cannot. Optional escort mode answers SAMs that shoot at your planes.' },
  defenseMastery: { name: 'Defense Mastery', tier: 5, science: 8000, gold: 3000, requires: ['fortification'], requiresAny: ['trackingRadar', 'coastalBatteries'], description: 'Mastery: enemy attacks that bleed on your fortified land fill a meter; when full, launch a Counteroffensive: a fast, cheap push from your forts at the attacker. Hardened shelters: atom bombs do half damage to troops and buildings your forts cover.' },
  airMastery: { name: 'Air Mastery', tier: 5, science: 8000, gold: 3000, requires: ['flight'], requiresAny: ['jetEngines', 'strategicBombing'], description: 'Mastery: every air wing flies 50% more bombers; a stealth bomber SAM sites cannot see strikes one target behind their walls.' },
};
export const TECH_ORDER: TechId[] = [
  'agriculture', 'metallurgy', 'logistics', 'fortification', 'navigation',
  'banking', 'medicine', 'mechanization', 'ballistics', 'flight',
  'industrialization', 'combinedArms', 'radar', 'rocketry', 'nuclearFission',
  'propaganda', 'railways', 'stockExchange', 'freeTrade', 'blitzTactics', 'trenchWarfare', 'carriers', 'submarines',
  'jetEngines', 'strategicBombing', 'diplomaticCorps', 'conscription', 'industrialBoom', 'massMobilization', 'automation',  'amphibiousTanks', 'earlyWarning', 'navalMines', 'dropTanks', 'nightBombing',
  'destroyers', 'battleships', 'lightTanks', 'heavyTanks', 'deepRaids', 'siegeTanks', 'groundAttack', 'heavyBombers',
  'mechInfantry', 'reconPlanes', 'navalMastery', 'armorMastery', 'airMastery', 'flakGuns', 'tankTraps',
  'trackingRadar', 'coastalBatteries', 'antiRadar', 'defenseMastery',
];
/** Display names of the exclusive choice groups (TechInfo.exclusiveGroup). */
export const TECH_GROUP_NAMES: Record<string, string> = {
  finance: 'Finance',
  landDoctrine: 'Land doctrine',
  navalDoctrine: 'Navy path',
  airDoctrine: 'Air path',
  armorPath: 'Armor path',
  defenseDoctrine: 'Defense lane',
  statecraft: 'Statecraft',
  capstone: 'National effort',
};
/**
 * Effects of the branch techs (techtree.ts reads them; sim systems call its helpers). Multipliers unless noted.
 */
export const TECH_EFFECTS = {
  /** attacker loss multiplier against a Propaganda holder */
  propagandaAttackerLoss: 1.12,
  railwaysSupplyRange: 1.25,
  railwaysFrontSpeed: 1.1,
  /** tank division cost multiplier (for the tank-division code: techtree.tankDivisionCostMul) */
  railwaysTankCost: 0.8,
  /** Stock Exchange: interest per second on the gold reserve, the reserve counting at most this many seconds of gold income */
  stockInterestPerS: 0.002,
  stockInterestCapSeconds: 100,
  freeTradeGold: 1.6,
  freeTradeMarketCost: 0.7,
  /** Blitz Tactics: front speed x (1 + this x armor share of the attack) */
  blitzArmorSpeed: 0.3,
  /** tank divisions (techtree.tankDivisionMods): speed and depth */
  blitzDivisionSpeed: 1.3,
  blitzDivisionDepth: 1.3,
  trenchDefense: 1.15,
  trenchEnemySpeed: 0.85,
  trenchFortCost: 0.75,
  /** tank divisions of a Trench Warfare holder defend this much better around them */
  trenchDivisionDefense: 1.2,
  /** Trench Warfare: own borders dig one trench level deeper and this many times faster (trenches.ts) */
  trenchLevels: 1,
  trenchDigMul: 1.5,
  /** Carriers: a player's warships shoot down one enemy bomber / cargo plane within this radius, then reload */
  carrierRadius: 14,
  carrierCooldown: 12,
  submarineShipDamage: 1.6,
  /** Submarines: own warships are hidden from enemies further away than this (tiles) from their ships / coast */
  submarineRevealRange: 12,
  jetSpeed: 1.4,
  jetExtraHp: 1,
  strategicRadius: 1.4,
  strategicBuildingHit: 0.8,
  /** share of the victim's gold and iron stock burnt per raid */
  strategicResourceBurn: 0.06,
  /** opinion an ally needs of a Diplomatic Corps holder: this much less */
  diploOpinionDiscount: 15,
  diploAidMult: 1.4,
  diploAskCooldown: 0.5,
  conscriptionCap: 1.05,
  conscriptionGrowth: 1.06,
  conscriptionMercCost: 0.75,
  industrialBoomIncome: 1.12,
  mobilizationCap: 1.12,
  mobilizationAttack: 1.06,
  automationBuildTime: 0.65,
  automationCost: 0.9,
} as const;
export const COMBINED_ARMS_MIN_SHARE = 0.15;
export const COMBINED_ARMS_BONUS = 0.2;

// ---------- mobile units ----------
export interface UnitInfo {
  name: string;
  speed: number; // tiles/s
  gold: number;
  iron: number;
  oil: number;
  hp: number;
  tech: TechId | null;
}
export const UNITS: Record<UnitType, UnitInfo> = {
  transport: { name: 'Transport', speed: 10, gold: 150, iron: 0, oil: 0, hp: 1, tech: null },
  warship: { name: 'Warship', speed: 8, gold: 900, iron: 80, oil: 20, hp: 3, tech: 'navigation' },
  tradeShip: { name: 'Trade ship', speed: 7, gold: 0, iron: 0, oil: 0, hp: 1, tech: null },
  bomber: { name: 'Bomber', speed: 30, gold: 500, iron: 30, oil: 40, hp: 1, tech: 'flight' },
  fighter: { name: 'Fighter', speed: 40, gold: 400, iron: 20, oil: 20, hp: 1, tech: 'flight' },
  rocket: { name: 'Rocket', speed: 55, gold: 900, iron: 60, oil: 30, hp: 1, tech: 'rocketry' },
  atomBomb: { name: 'Atom bomb', speed: 35, gold: 6000, iron: 300, oil: 150, hp: 2, tech: 'nuclearFission' },
  /** fired from a warship, destroyer, battleship or submarine (CRUISE below): a little slower than a rocket, paid per missile */
  cruiseMissile: { name: 'Cruise missile', speed: 35, gold: 700, iron: 0, oil: 60, hp: 1, tech: 'navalMastery' },
  /** paratrooper drop: the price is paid per drop */
  transportPlane: { name: 'Cargo plane', speed: 30, gold: 400, iron: 0, oil: 30, hp: 1, tech: 'flight' },
  /** the stealth strike (Air Mastery, STEALTH below): one flying wing at bomber speed, paid per strike */
  stealthBomber: { name: 'Stealth bomber', speed: 30, gold: 1200, iron: 0, oil: 100, hp: 2, tech: 'airMastery' },
  /** Anti-radar Missiles (antiRadar.ts, ANTI_RADAR below): flies from an airfield at a SAM site whose radar is on; paid per missile */
  antiRadarMissile: { name: 'Anti-radar missile', speed: 40, gold: 500, iron: 0, oil: 50, hp: 1, tech: 'antiRadar' },
  /** tank division (tanks.ts): speed = tiles/s moving over own land (a rail move; TANK_MOBILITY); the troops it carries are its strength */
  tankDivision: { name: 'Tank division', speed: 20, gold: 1200, iron: 100, oil: 50, hp: 1, tech: 'mechanization' },
  /** recon flight (variants.ts): the price is paid per flight */
  reconPlane: { name: 'Recon plane', speed: 45, gold: 200, iron: 0, oil: 15, hp: 1, tech: 'reconPlanes' },
};
export const TRANSPORT_MAX_AT_SEA = 3;
export const TRANSPORT_PER_PORT = 2;
export const PORT_TRANSPORT_SPEED = 1.6;
export const NAVIGATION_TRANSPORT_SPEED = 1.5;
/** warships fight ships within this many tiles and shell enemy coast within half of it (battleships x2) */
export const WARSHIP_RANGE = 35;
/** warships at war shell enemy coast within this many tiles (x navalShellRangeMul: battleships x2) */
export const WARSHIP_SHELL_RANGE = WARSHIP_RANGE / 2;
export const WARSHIP_DAMAGE_PER_S = 0.5; // hp/s to one target in range
export const WARSHIP_BOMBARD_KILL = 150; // defender troops/s killed when an enemy coast tile is in range
// ---------- warships: build where you click, auto-intercept, groups (navy.ts) ----------
/** seconds from ordering a warship to it appearing (x build speed modifiers; 'instant' = at once) */
export const WARSHIP_BUILD_SECONDS = 6;
/** patrolling warships notice enemy ships within this many tiles (3 x weapon range) and chase them */
export const WARSHIP_DETECT_RANGE = WARSHIP_RANGE * 3;
/** ...but never further than this many tiles from their post (they turn back); 'hunt' has no leash (NAVY_REACH) */
export const WARSHIP_LEASH = 100;
/** a chase ends after the target has been out of detection range for this many seconds */
export const WARSHIP_CHASE_GIVE_UP = 6;
/** patrolling warships look for ships to intercept every this many ticks (staggered by id) */
export const WARSHIP_SCAN_TICKS = 10;
/** most units one group order (moveWarships / moveTankDivision) may carry */
export const MAX_GROUP_UNITS = 64;

// ---------- tank divisions (tanks.ts) ----------
/** seconds to build a division at a Factory (x build speed modifiers) */
export const TANK_BUILD_SECONDS = 12;
/** troops a division takes from the pool: armor first; infantry and artillery escort it */
export const TANK_DIVISION_TROOPS = { armor: 6000, infantry: 2000, artillery: 1000 };
/** at least this much armor must be at home to form a division (it may then take less escort) */
export const TANK_MIN_ARMOR = 3000;
/** divisions (alive + being built) per Factory level of a player */
export const TANK_PER_FACTORY_LEVEL = 1;
/**
 * The tank division's special order with Armor Mastery (blitz.ts, Action 'blitz'). BLITZ_NAME is what the player
 * reads everywhere (cards, buttons, events, help): a rename is this one line.
 */
export const BLITZ_NAME = 'Breakthrough';
/**
 * A smoke screen, then a surge: a spearhead at speedMul x the head speed, depthMul x the depth, a band `width` tiles
 * wide, losses x lossMul; the land it takes holds for holdSeconds (no attack, landing or spearhead takes it back).
 * Needs minShare of a full division and `oil`; the division may not do it again for cooldownSeconds.
 */
export const BLITZ = {
  speedMul: 2,
  depthMul: 1.5,
  width: 5,
  lossMul: 0.6,
  holdSeconds: 20,
  cooldownSeconds: 120,
  minShare: 0.5,
  oil: 100,
} as const;
/** spearhead: head speed in tiles/s on plains (x TANK_TERRAIN_SPEED) */
export const TANK_SPEARHEAD_SPEED = 8;
/** spearhead width in tiles (odd; the head tile and (width-1)/2 on each side) */
export const TANK_SPEARHEAD_WIDTH = 3;
/** spearheads never run deeper than this many tiles */
export const TANK_SPEARHEAD_MAX_DEPTH = 60;
/** the clicked tile must be within this many tiles of own land to launch a spearhead (an aim behind their front) */
export const TANK_LAUNCH_REACH = 12;
/** spearhead losses = a normal attack's losses for the same tile x this x terrain factor (concentrated armor) */
export const TANK_SPEARHEAD_LOSS = 0.5;
/** per terrain id: head speed factor and loss factor (0 speed = stops it; mountains need artillery support) */
export const TANK_TERRAIN_SPEED: readonly number[] = [0, 0, 1, 0.45, 0.5, 0.15, 1.1, 0.3, 0.8];
export const TANK_TERRAIN_LOSS: readonly number[] = [1, 1, 0.8, 1.6, 1.4, 3, 0.8, 2, 1.1];
/** artillery share of a division that lets it push through mountains and forts (slowly, at a high loss) */
export const TANK_ARTILLERY_SUPPORT = 0.08;
/** losses x (1 + this x the defender's armor share): an armor-heavy defence blunts spearheads */
export const TANK_ARMOR_DEFENSE = 1.5;
/** a spearhead ends when the division has less than this share of the troops it started with */
export const TANK_SPEARHEAD_MIN_SHARE = 0.2;
/** a division with fewer troops than this share of a full division disbands (troops go home) */
export const TANK_DISBAND_SHARE = 0.08;
/** tiles of own land around a holding division get this defence bonus (losses of attackers x 1 + bonus) */
export const TANK_DEFENSE_RADIUS = 4;
export const TANK_DEFENSE_BONUS = 0.35;
/** a division not attacking whose ground is taken falls back to own land within this many tiles (losing this share
 * of its troops) while it has at least TANK_FALLBACK_MIN_SHARE of a full division; otherwise it is overrun */
export const TANK_FALLBACK_RADIUS = 8;
export const TANK_FALLBACK_LOSS = 0.08;
export const TANK_FALLBACK_MIN_SHARE = 0.1;
/** seconds a division that fell back waits before an automatic drive back up to the front */
export const TANK_FALLBACK_PAUSE = 20;
/** a bomber hit kills this share of a division's troops within BOMBER_RADIUS of the impact */
export const TANK_BOMBER_KILL = 0.15;
/** search effort for a division's land route over own territory (tiles expanded) */
export const TANK_PATH_BUDGET = 60000;
/**
 * Tank mobility (tanks.ts, armor2.ts): divisions move over their own (connected) land by rail at
 * UNITS.tankDivision.speed tiles/s, x railways with Railways (wadeSpeed across water); an automatic jump of a 'support' division to a front
 * further than ARMOR_SUPPORT_RADIUS + 12 tiles away searches its route with jumpBudget (nearer drives:
 * ARMOR_AUTO_PATH_BUDGET; land routes to another landmass are refused without a search). AI build bar: gold / iron and oil / armor at home of at least these times a division's price.
 */
export const TANK_MOBILITY = {
  railways: 1.5,
  /** tiles/s across narrow water a division wades (Amphibious Tanks): no rail there */
  wadeSpeed: 5,
  jumpBudget: 20000,
  /** a failed jump waits this many times ARMOR_RETRY_SECONDS before the next try */
  jumpRetry: 3,
  aiGold: 1.6,
  aiMaterials: 1.2,
  aiArmor: 1.1,
} as const;
export const TRADE_INTERVAL = 25; // seconds between trade ships per port
export const TRADE_GOLD_PER_TILE = 0.5; // gold per tile of path length, to each owner
export const BOMBER_RADIUS = 5;
export const BOMBER_BUILDING_HIT = 0.6; // chance per building in radius
export const BOMBER_TROOP_KILL = 0.04; // share of the defender's army killed x tiles hit / their tiles, min below
export const BOMBER_MIN_KILL = 8000;
export const ROCKET_RADIUS = 7;
export const ROCKET_KILL_MIN = 15000;
export const ATOM_RADIUS = 35;
export const ATOM_CORE_RADIUS = 14; // tiles turned neutral
export const ATOM_KILL_SHARE: [number, number] = [0.6, 0.9]; // of the army share in the area
export const FALLOUT_SECONDS = 120;
export const SILO_COOLDOWN = 30; // seconds to reload one launch slot (a level-L silo has L slots)
/** launch slots an atom bomb uses up (a rocket uses one): a silo cannot spam nukes */
export const ATOM_SILO_SLOTS = 2;
/**
 * Cruise missiles from sea (units.ts launchCruise, cruise.ts; DESIGN section 7): a warship, destroyer or battleship
 * of a nation with Naval Mastery fires one at land within `reach` tiles of the ship (50: a deep coastal belt, well
 * beyond a warship's own WARSHIP_RANGE; the far interior stays the silos' job). A
 * mastery rocket, a little smaller than the silo rocket (ROCKET_RADIUS) but faster to reload and with no silo: hostile buildings within `radius` destroyed, troops killed by the rocket rule (ROCKET_TROOP_KILL x
 * the army share living in the blast, at least `killMin`). Each ship reloads its cell for `reloadSeconds`; the
 * price per missile is UNITS.cruiseMissile. SAMs shoot it down like a rocket (1 hp, the rockets' place in the
 * interception order). AIs keep `aiReserve` missile prices in gold (like STRIKE.fireReserve for rockets), fire only
 * when their salvo outnumbers the ready SAM shots covering the target by at least one, and never into more than
 * `aiMaxCover` of them.
 */
export const CRUISE = {
  reach: 50,
  radius: 6,
  killMin: 12000,
  reloadSeconds: 20,
  aiReserve: 2,
  aiMaxCover: 2,
  /** AI: targets within this many tiles of a landing of its own on the way score as the landing's cover */
  aiLandingNear: 30,
  /** sea-skimming: on its way only SAM sites within skimRadius tiles of the target can shoot it */
  skimRadius: 15,
  /** anti-ship: a click on water within shipPick tiles of a seen hostile ship aims at it; a hit takes shipDamage hp (a transport sinks) */
  shipPick: 3,
  shipDamage: 1.5,
  /** the missile hits the ship if it is within shipHit tiles when the missile arrives (it homes on the ship meanwhile) */
  shipHit: 2,
  /** a submarine that fires one is seen by everyone (and fired at like any ship) for this many seconds (Unit.revealedUntil) */
  subRevealSeconds: 8,
} as const;
export const SAM_COOLDOWN = 4; // seconds to reload one shot (each shot is a sure hit; a level-L SAM holds L shots)
/** Seconds an airfield's fighters need between interceptions, divided by the fighters stationed there. */
export const FIGHTER_COOLDOWN = 12;
/** Aircraft an airfield holds per level. */
export const AIRCRAFT_MAX_PER_AIRFIELD = 6;

// ---------- dug-in borders (trenches.ts) ----------
/**
 * Dug-in borders: a nation's own land within `band` tiles of a land border with a non-allied nation digs in over time
 * (tribes, the wilderness and coasts never dig). Dig points per tile 0..200; level = floor(dig / pointsPerLevel), at
 * most baseMaxLevel (+1 Fortress, +1 Trench Warfare). Each player's pass runs every passSeconds of game time
 * (x rules.progressRate), staggered by id. Attackers pay defence x (1 + step x level) and need budget x (1 + slow x
 * level) on a dug tile (inside DEFENSE_BONUS_CAP; artillery and heavy tanks breach part of it). Barrages, atom bombs,
 * air-support zones and bombarding warships flatten trenches; a captured tile starts undug.
 */
export const TRENCH = {
  /** tiles deep on the owner's side of a border with a non-allied nation */
  band: 3,
  /** band with the Fortress doctrine (level >= 1) */
  fortressBand: 5,
  pointsPerLevel: 50,
  /** +1 Fortress (trenchLevels lever), +1 Trench Warfare: cap 4 */
  baseMaxLevel: 2,
  /** game seconds between two dig passes of one player (x rules.progressRate) */
  passSeconds: 5,
  /** dig points per pass per band tile, x the dig multiplier (at least 1) */
  digPoints: 6,
  /** points lost per pass by dug tiles that are no longer in the band */
  decayPoints: 6,
  /** the runaway coalition leader digs this much slower (a turtling leader can't freeze the map) */
  leaderDigMul: 1 / 3,
  /** attacker loss x (1 + step x effective level), with heartland and last stand inside DEFENSE_BONUS_CAP */
  step: 0.15,
  /** front budget x (1 + slow x effective level), inside DEFENSE_BONUS_CAP */
  slow: 0.15,
  /** front priority: ticks per level (attacks take thin stretches first) */
  prioPerLevel: 3,
  /** points a barrage removes on the hostile tiles of its disc (2 levels) */
  barrageFlatten: 100,
  /** points a hostile air-support zone removes per owner pass in its radius (about 1 level per 7 s; x Air airFlatten) */
  zoneFlattenPerPass: 40,
  /** points a bombarding warship at war removes per owner pass within its support range (1 level per pass; x Naval level-3 shelling) */
  shipFlattenPerPass: 50,
  /** AI: war-target cost x (1 + warScoreStep x mean front level) */
  warScoreStep: 0.15,
  /** frontTrench: at most this many evenly strided samples of the shared border */
  sampleTiles: 32,
} as const;

/**
 * Air cover (airwings.ts), the Air doctrine's signature: an idle airfield of an Air holder with bombers flies a support
 * sortie at the holder's own attack on a nation whose front averages minLevel+ trench levels, or that took fewer than
 * max(stallMinTiles, stallShare x front length) tiles in the last stallSeconds. It aims at the deepest-dug front tile;
 * its zones last zoneMul x longer. At most maxAirfields airfields per nation are on auto cover at once.
 */
export const AIR_COVER = {
  stallSeconds: 10,
  stallShare: 0.15,
  stallMinTiles: 2,
  minLevel: 1,
  zoneMul: 2,
  maxAirfields: 6,
} as const;

// ---------- doctrines ----------
// A doctrine (src/sim/doctrines.ts) is chosen mid-game, can be switched and only ever adds bonuses: every unit,
// building and strike stays open to everyone. Each doctrine has a few levers (DOCTRINE_LEVERS: the full bonus as a
// fraction, reached at level 2; level 1 gives DOCTRINE_LEVEL_STRENGTH[1] of it) and one small signature perk at
// level 3 (DOCTRINE_PERKS). All timers count game time and run twice as fast in a fast game (rules.progressRate).

/** Seconds after the start of play (0:00) before anyone can pick a doctrine. */
export const DOCTRINE_UNLOCK_SECONDS = 300;
/** Seconds of holding the same doctrine at which levels 1, 2 and 3 are reached (a switch starts again at level 1). */
export const DOCTRINE_LEVEL_SECONDS: readonly number[] = [0, 360, 840];
/** Share of each lever's full bonus by level (index = level; 0 = no doctrine). */
export const DOCTRINE_LEVEL_STRENGTH: readonly [number, number, number, number] = [0, 0.6, 1, 1];
/** Seconds without any doctrine bonus after a switch (the first choice works at once). */
export const DOCTRINE_ADAPT_SECONDS = 45;
/** Seconds between two doctrine choices. */
export const DOCTRINE_SWITCH_COOLDOWN = 120;
/**
 * Least gold a switch costs (the first choice is free) ... or DOCTRINE_SWITCH_INCOME_SECONDS of the player's gold
 * income when that is more (doctrines.doctrineSwitchCost): about a quarter of a typical gold stock at 10 minutes.
 */
export const DOCTRINE_SWITCH_GOLD = 1000;
export const DOCTRINE_SWITCH_INCOME_SECONDS = 5;

/** Every bonus a doctrine can give, as a fraction (0.25 = +25% or -25%, see each lever's note). */
export interface DoctrineLevers {
  /** blitz: attack fronts cross plains and desert tiles this much faster */
  openGroundSpeed?: number;
  /** blitz: converting troops to armor costs this much less gold and iron */
  armorConvertCost?: number;
  /** fortress: the defence a fort adds (its multiplier above 1) is this much stronger */
  fortDefense?: number;
  /** fortress: forts cost this much less gold and iron */
  fortCost?: number;
  /** fortress: troops lost by this player's home army when a tile of it falls are this much fewer */
  defenderLoss?: number;
  /** siege: artillery attack this much higher against dug-in tiles (trench level >= 1) and tiles under a fort */
  artilleryAttack?: number;
  /** siege: artillery's extra bonus against forts and towers this much higher */
  siegeBonus?: number;
  /** siege: barrage reload this much shorter */
  barrageCooldown?: number;
  /** merchant: gold income this much higher */
  gold?: number;
  /** merchant: gold carried by own trade ships this much higher */
  tradeGold?: number;
  /** merchant: each market level's bonus this much higher (all markets still stop at MARKET_MAX_BONUS) */
  marketBonus?: number;
  /** naval: warships cost this much less (gold, iron, oil) */
  warshipCost?: number;
  /** naval: warships sail this much faster */
  warshipSpeed?: number;
  /** naval: transports sail this much faster */
  transportSpeed?: number;
  /** naval: transports get this much more hp (harder to sink) */
  transportHp?: number;
  /** air: bombers, fighters and cargo-plane drops cost this much less */
  aircraftCost?: number;
  /** air: fighter interception and paradrop cooldowns this much shorter */
  airfieldReload?: number;
  /** air: paradrop range this much longer */
  paradropRange?: number;
  /** air: own air-support zones flatten enemy trenches this much faster (trenches.ts) */
  airFlatten?: number;
  /** fortress: own borders dig in this much faster (trenches.ts) */
  digSpeed?: number;
  /** fortress: any value > 0 = trenches one level deeper and the dug band TRENCH.fortressBand deep (trenches.ts) */
  trenchLevels?: number;
  /** expansion: losses attacking tribes and the wilderness this much lower */
  expansionLoss?: number;
  /** expansion: troop growth this much higher while small (DOCTRINE_PERKS.expansion.smallShare) */
  smallGrowth?: number;
}
export type DoctrineLever = keyof DoctrineLevers;

export const DOCTRINE_LEVERS: Record<DoctrineId, DoctrineLevers> = {
  blitz: { openGroundSpeed: 0.1, armorConvertCost: 0.1 },
  fortress: { fortDefense: 0.25, fortCost: 0.25, defenderLoss: 0.2, digSpeed: 1, trenchLevels: 1 },
  siege: { artilleryAttack: 0.25, siegeBonus: 0.25, barrageCooldown: 0.25 },
  merchant: { gold: 0.08, tradeGold: 0.25, marketBonus: 0.15 },
  naval: { warshipCost: 0.35, warshipSpeed: 0.2, transportSpeed: 0.35, transportHp: 1, tradeGold: 0.4 },
  air: { aircraftCost: 0.35, airfieldReload: 0.4, paradropRange: 0.25, airFlatten: 1 },
  expansion: { expansionLoss: 0.3, smallGrowth: 0.3 },
};

/** Level-3 signature perks (and the expansion doctrine's 'small' range, used from level 1). */
export const DOCTRINE_PERKS = {
  /** armor ignores this share of the terrain's attack penalty (forest, hills, mountains, swamp ...) */
  blitz: { armorTerrainIgnore: 0.3 },
  /** forts build and upgrade in this share of the time and repair barrage damage this many times faster */
  fortress: { fortBuildTime: 0.25, fortRepair: 3 },
  /** barrage disc + this many tiles; forts and SAM sites stay silenced this many times longer */
  siege: { barrageRadius: 1, disableMult: 1.5 },
  /** gold income + routeBonus per own trade ship at sea, counting up to maxRoutes */
  merchant: { routeBonus: 0.015, maxRoutes: 10 },
  /** warships repair this many hp per second at sea; coastal shelling kills this many times more */
  naval: { warshipRepair: 0.05, shelling: 1.5 },
  /** bombers take this many extra hits before they go down (SAM shots and fighters each take one) */
  air: { bomberExtraHp: 1 },
  /** smallGrowth is full below smallShare[0] of the map's land and fades out at smallShare[1]; a tribe you
   *  eliminate pays tribeIncomeSeconds of your gold income + tribeGoldPerTile x its tiles at its peak (level 3) */
  expansion: { smallShare: [0.06, 0.15] as const, tribeIncomeSeconds: 15, tribeGoldPerTile: 0.2 },
} as const;

export interface DoctrineInfo {
  name: string;
  /** one line: what the doctrine is for */
  short: string;
  /** one plain line per level (what level 1, 2 and 3 give) */
  levels: [string, string, string];
  /** muted accent colour (CSS) */
  color: string;
  /** client icon id */
  icon: `doctrine-${DoctrineId}`;
}

const pct = (v: number | undefined, level: 1 | 2): string => `${Math.round((v ?? 0) * DOCTRINE_LEVEL_STRENGTH[level] * 100)}%`;
const L = DOCTRINE_LEVERS;
const P = DOCTRINE_PERKS;
export const DOCTRINES: Record<DoctrineId, DoctrineInfo> = {
  blitz: {
    name: 'Blitz',
    short: 'Fast pushes over open, undug ground; cheaper armor.',
    levels: [
      `Fronts cross undug plains and desert ${pct(L.blitz.openGroundSpeed, 1)} faster; armor costs ${pct(L.blitz.armorConvertCost, 1)} less to convert.`,
      `Undug open-ground fronts ${pct(L.blitz.openGroundSpeed, 2)} faster; armor ${pct(L.blitz.armorConvertCost, 2)} cheaper.`,
      `Armor ignores ${Math.round(P.blitz.armorTerrainIgnore * 100)}% of the terrain penalty in forests, hills and swamps.`,
    ],
    color: '#b8794a',
    icon: 'doctrine-blitz',
  },
  fortress: {
    name: 'Fortress',
    short: 'Your borders dig in twice as fast and one level deeper; stronger, cheaper forts.',
    levels: [
      `Borders dig in ${pct(L.fortress.digSpeed, 1)} faster, one level deeper and ${TRENCH.fortressBand} tiles deep; forts ${pct(L.fortress.fortDefense, 1)} stronger and ${pct(L.fortress.fortCost, 1)} cheaper; ${pct(L.fortress.defenderLoss, 1)} fewer losses when land falls.`,
      `Borders dig in ${pct(L.fortress.digSpeed, 2)} faster; forts ${pct(L.fortress.fortDefense, 2)} stronger and ${pct(L.fortress.fortCost, 2)} cheaper; ${pct(L.fortress.defenderLoss, 2)} fewer losses when land falls.`,
      `Forts build ${Math.round(1 / P.fortress.fortBuildTime)}x faster and repair shell damage ${P.fortress.fortRepair}x faster.`,
    ],
    color: '#5f7fa8',
    icon: 'doctrine-fortress',
  },
  siege: {
    name: 'Siege',
    short: 'Guns hit hardest where the enemy is dug in.',
    levels: [
      `Artillery attack +${pct(L.siege.artilleryAttack, 1)} against trenches and forts, siege bonus +${pct(L.siege.siegeBonus, 1)}, barrages reload ${pct(L.siege.barrageCooldown, 1)} faster.`,
      `Artillery attack +${pct(L.siege.artilleryAttack, 2)} against trenches and forts, siege bonus +${pct(L.siege.siegeBonus, 2)}, barrages reload ${pct(L.siege.barrageCooldown, 2)} faster.`,
      `Barrages hit ${P.siege.barrageRadius} tile wider and silence forts and SAM sites ${P.siege.disableMult}x longer.`,
    ],
    color: '#9a6a5c',
    icon: 'doctrine-siege',
  },
  merchant: {
    name: 'Merchant',
    short: 'Gold wins wars: more income, richer trade and markets.',
    levels: [
      `Gold +${pct(L.merchant.gold, 1)}, trade ships carry +${pct(L.merchant.tradeGold, 1)}, markets +${pct(L.merchant.marketBonus, 1)}.`,
      `Gold +${pct(L.merchant.gold, 2)}, trade ships carry +${pct(L.merchant.tradeGold, 2)}, markets +${pct(L.merchant.marketBonus, 2)}.`,
      `+${Math.round(P.merchant.routeBonus * 1000) / 10}% gold for every trade ship of yours at sea (up to ${P.merchant.maxRoutes}).`,
    ],
    color: '#b39a4e',
    icon: 'doctrine-merchant',
  },
  naval: {
    name: 'Naval',
    short: 'Rule the sea: cheaper, faster warships and tougher transports.',
    levels: [
      `Warships ${pct(L.naval.warshipCost, 1)} cheaper and ${pct(L.naval.warshipSpeed, 1)} faster; transports ${pct(L.naval.transportSpeed, 1)} faster and tougher; trade ships carry +${pct(L.naval.tradeGold, 1)}.`,
      `Warships ${pct(L.naval.warshipCost, 2)} cheaper and ${pct(L.naval.warshipSpeed, 2)} faster; transports ${pct(L.naval.transportSpeed, 2)} faster, twice as hard to sink; trade ships carry +${pct(L.naval.tradeGold, 2)}.`,
      `Warships repair at sea, shell coasts ${P.naval.shelling}x harder and flatten coastal trenches ${P.naval.shelling}x faster.`,
    ],
    color: '#4f8a94',
    icon: 'doctrine-naval',
  },
  air: {
    name: 'Air',
    short: 'Idle airfields bomb enemy trenches by themselves; cheaper planes.',
    levels: [
      `Idle airfields with bombers cover your attacks on dug-in or stalled fronts by themselves; support zones flatten trenches ${pct(L.air.airFlatten, 1)} faster; aircraft and drops ${pct(L.air.aircraftCost, 1)} cheaper; airfields ready ${pct(L.air.airfieldReload, 1)} sooner; drop range +${pct(L.air.paradropRange, 1)}.`,
      `Support zones flatten trenches ${pct(L.air.airFlatten, 2)} faster; aircraft and drops ${pct(L.air.aircraftCost, 2)} cheaper; airfields ready ${pct(L.air.airfieldReload, 2)} sooner; drop range +${pct(L.air.paradropRange, 2)}.`,
      `Bombers survive one extra hit from SAM sites or fighters.`,
    ],
    color: '#7a83a8',
    icon: 'doctrine-air',
  },
  expansion: {
    name: 'Expansion',
    short: 'Grow wide: cheap land grabs and fast growth while small.',
    levels: [
      `${pct(L.expansion.expansionLoss, 1)} fewer losses against tribes and wilderness; troops grow ${pct(L.expansion.smallGrowth, 1)} faster while small.`,
      `${pct(L.expansion.expansionLoss, 2)} fewer losses against tribes and wilderness; troops grow ${pct(L.expansion.smallGrowth, 2)} faster while small.`,
      `Every tribe you finish off pays gold: ${P.expansion.tribeIncomeSeconds} s of your income, more for big tribes.`,
    ],
    color: '#6f9a5a',
    icon: 'doctrine-expansion',
  },
};

// ---------- diplomacy ----------
export const ALLIANCE_DURATION = 300; // seconds
export const ALLIANCE_REQUEST_TIMEOUT = 30;
export const TRAITOR_DURATION = 45;
export const TRAITOR_DEFENSE = 0.6;
/** Being attacked by a nation stops trade with it (both ways) for this long, unless toggled by hand. */
export const AUTO_EMBARGO_SECONDS = 300;
export const NUKE_OPINION_PENALTY = 60;
export const BETRAYAL_OPINION_PENALTY = 50;

// ---------- treaties: peace deals and non-aggression pacts (treaty.ts, DESIGN 8) ----------
/** A peace deal needs a land attack between the two (either way) within this many seconds; a pact needs none. */
export const TREATY_FIGHT_WINDOW = 60;
/** Seconds the other side has to answer a peace or pact offer. */
export const TREATY_OFFER_TIMEOUT = 30;
/** After a refusal the offerer may not offer the same nation a treaty again for this many seconds. */
export const TREATY_REFUSAL_COOLDOWN = 60;
/** A peace deal keeps the two apart this long and can't be broken early. */
export const PEACE_DURATION = 180;
/** Pact lengths an offer may pick (seconds). */
export const PACT_LENGTHS: readonly number[] = [180, 360];
/** A pact may be renewed (offered again) during its last this-many seconds; so may a peace deal be followed by one. */
export const PACT_RENEW_WINDOW = 60;
/** A broken pact still holds this many seconds (the victim is warned). */
export const PACT_BREAK_DELAY = 15;
/** Opinion drop of the pact's victim about the breaker, and of every other nation. */
export const PACT_BREAK_OPINION_VICTIM = 30;
export const PACT_BREAK_OPINION_OTHERS = 15;
/** How long a pact breaker stays marked (AIs refuse it every treaty and alliance). */
export const PACT_BREAKER_DURATION = 120;
/**
 * Peace terms, paid at signing (amounts worked out then): gold = share of the payer's gold; land = the payer's tiles
 * within `depth` tiles of the shared border (nearest first, then by tile index), at most `share` of its land, never
 * its capital.
 */
export const TREATY_TERMS_SPEC = {
  goldSmall: { gold: 0.1 },
  goldLarge: { gold: 0.3 },
  landSmall: { depth: 2, share: 0.05 },
  landLarge: { depth: 5, share: 0.15 },
} as const;
/** Seconds before an AI offers the same nation a treaty again. */
export const AI_TREATY_OFFER_COOLDOWN = 300;
/** After signing peace with a nation an AI offers it no new peace deal for this long (no endless peace). */
export const AI_PEACE_REPEAT_GAP = 1500;
/** AI: losing a fight = own army below this share of the foe's, or this share of its land lost in TREATY_FIGHT_WINDOW s. */
export const AI_PEACE_ARMY_RATIO = 0.35;
export const AI_PEACE_LAND_LOSS = 0.2;
/** AI: a neighbour this much stronger (army) that it is not targeting gets a pact offer. */
export const AI_PACT_STRONG_RATIO = 1.5;
/** AI: pacts one nation may hold at a time (offering or accepting). */
export const AI_PACT_MAX_ACTIVE = 1;
/** AI: no pact for a nation holding this share of the land or more, nor with one (a leader that pacts its way out of fights stalls the game). */
export const AI_PACT_LEADER_SHARE = 0.2;
/** AI: after a pact with a nation ended, no new pact with it for this many seconds (no endless pact chains). */
export const AI_PACT_REPEAT_GAP = 360;
/** Warlord AIs may break a pact with a victim weaker than this share of their army (25% seeded roll). */
export const AI_PACT_BREAK_RATIO = 0.4;

// ---------- coalitions and allies (DESIGN 9.2) ----------
/**
 * Runaway leader: the nation with the most land once it holds at least COALITION_LAND_SHARE of the land and
 * COALITION_LEAD x the land of the next nation. AIs it threatens (those bordering it, or everyone once it holds
 * COALITION_ALL_SHARE) ally with each other and with whoever fights it, focus their wars on it, and refuse its
 * alliance requests. The same rules apply when the leader is a human.
 */
export const COALITION_LAND_SHARE = 0.2;
export const COALITION_LEAD = 1.4;
export const COALITION_ALL_SHARE = 0.3;
/** Coalition AIs need x this strength to attack the leader and rank wars on it x COALITION_FOCUS. */
export const COALITION_NEED = 0.5;
export const COALITION_FOCUS = 2;
/** Coalition AIs rank wars on other non-leader nations (fellow members) x this. */
export const COALITION_OTHER_WARS = 0.5;
/** Seconds a player must wait between two requests to allies (requestAllyAttack / requestAllyAid). */
export const ALLY_REQUEST_COOLDOWN = 15;
/** An unanswered request to an AI ally expires after this many seconds. */
export const ALLY_REQUEST_TIMEOUT = 20;
/** An ally that agreed to (or chose to) fight a nation keeps that war going for this many seconds (a pledge). */
export const ALLY_PLEDGE_SECONDS = 90;
/** AIs refuse to help a nation they like less than this (personality adds PROFILES allyOpinion / 2). */
export const ALLY_HELP_MIN_OPINION = -10;
/** An AI joins a war only with at least this x the target's whole army (or when the target is busy elsewhere: x 0.6). */
export const ALLY_JOIN_MIN_STRENGTH = 0.45;
/** Share of the troops above its reserve an AI sends when it joins an ally's war (x personality aggression 0.7..1.3). */
export const ALLY_JOIN_SHARE = 0.5;
/** An AI sends aid when an ally is losing badly: incoming troops > ALLY_AID_DANGER x the ally's home army. */
export const ALLY_AID_DANGER = 1.2;
/** Aid: this share of the helper's home infantry (at most ALLY_AID_MAX_SHARE of what it has, keeps half its cap). */
export const ALLY_AID_SHARE = 0.2;
export const ALLY_AID_MAX_SHARE = 0.35;
/** Aid as gold (merchants, or allies short of troops): this many seconds of the helper's gold income. */
export const ALLY_AID_GOLD_SECONDS = 40;
/** An AI helps the same ally on its own (joins a war or sends aid) at most once per this many seconds. */
export const ALLY_HELP_COOLDOWN = 45;
/** Asking costs a little goodwill (opinion of the asker) each time an AI says yes. */
export const ALLY_ASK_OPINION_COST = 4;
/**
 * How readily each personality helps its allies: scales the troops it sends and lowers (above 1) or raises the opinion
 * it needs of the asker (ALLY_HELP_MIN_OPINION + 20 x (1 - this)). Merchants prefer to send gold.
 */
export const ALLY_WILLINGNESS: Record<Personality, number> = { warlord: 1.25, balanced: 1, admiral: 0.9, turtle: 0.8, merchant: 0.7, tribe: 0 };
/** Trade between allies pays x (1 + this) gold to both. */
export const ALLY_TRADE_BONUS = 0.25;

// ---------- AI ----------
export const AI_NAMES = [
  'Valoria', 'Kestrel Union', 'Drakmar', 'Sundara', 'Ostheim', 'Morrowind Pact', 'Tarsis', 'Ilyria', 'Caldera',
  'Norvik', 'Azuria', 'Brenmoor', 'Qadesh', 'Lysander League', 'Ferrovia', 'Halcyon', 'Zephyria', 'Gorthan',
  'Aldmere', 'Vesperia', 'Corvane', 'Thalassa', 'Krovia', 'Umbria Reach', 'Solvane', 'Hesperon', 'Marrowgate',
  'Ostrava March', 'Celadon', 'Varnhold', 'Eskarth', 'Pellucid Isles', 'Runegard', 'Talmora', 'Quorvia',
  'Belisar', 'Dunmoor', 'Iskander Throne', 'Calyx', 'Westerholt', 'Orinthia', 'Sabran', 'Myrrhdal',
  'Corrigan Union', 'Telvara', 'Ashkara', 'Lunaris', 'Vorthane', 'Gildmark', 'Serapine', 'Northmarch',
  'Kaldoria', 'Emberlyn', 'Paxium', 'Rhoswen', 'Tyrell Coast', 'Ardent League', 'Zarakh', 'Velloran',
  'Hollowmere', 'Brightwater', 'Sarnath', 'Ironvale Compact', 'Ulmara', 'Coravel', 'Destrier', 'Mirethal',
  'Obsidia', 'Pyrrhos', 'Glenhaven', 'Stormreach', 'Avalis', 'Kharum', 'Lowmarch', 'Ceruleo', 'Thornwick',
  'Valdessa', 'Nymeria Pact', 'Oakhurst', 'Sablecrest', 'Erydon',
];

/** HSV (h in turns, s, v in 0..1) to RGB bytes, arithmetic only. */
function hsv(h: number, s: number, v: number): [number, number, number] {
  const hh = (h - Math.floor(h)) * 6;
  const i = Math.floor(hh);
  const f = hh - i;
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));
  const rgb = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
  return [Math.round(rgb[0] * 255), Math.round(rgb[1] * 255), Math.round(rgb[2] * 255)];
}
/**
 * Nation colours: solid, saturated and well apart. The first 16 are hand-picked (none is a light or sky blue, so the
 * player's default blue [64, 160, 255] stands alone; state.ts also skips any that look like a human's colour); the rest walk the hue circle by the
 * golden ratio with alternating saturation and brightness, so neighbours in the list never look alike.
 */
export const AI_COLORS: [number, number, number][] = [
  [220, 60, 60], [30, 40, 130], [240, 190, 40], [150, 70, 200], [40, 190, 170], [240, 120, 40],
  [230, 90, 170], [120, 200, 60], [140, 90, 50], [70, 80, 110], [120, 120, 40], [200, 200, 80],
  [170, 40, 90], [60, 160, 90], [210, 140, 220], [220, 170, 150],
  ...Array.from({ length: 72 }, (_, k): [number, number, number] =>
    hsv(0.07 + k * 0.6180339887, k % 3 === 0 ? 0.85 : k % 3 === 1 ? 0.6 : 0.75, k % 2 === 0 ? 0.88 : 0.68),
  ),
];
export const PERSONALITIES: Personality[] = ['warlord', 'turtle', 'merchant', 'admiral', 'balanced'];

// ---------- player counts ----------
/**
 * AI nations per map size (setup default) and the most allowed. Games are mostly about tribes now: a few nations
 * (single player 8, multiplayer about 10 including the humans, setup.ts) and many tribes to conquer.
 */
export const DEFAULT_AI_COUNT: Record<MapSize, number> = { small: 8, medium: 8, large: 8, huge: 8 };
export const MAX_AI_COUNT = 40;
/**
 * Tribes per map size class (GameSettings.tribeCount < 0 means this, by the land actually played: setup.ts
 * defaultTribeCount; world maps 300) and the most allowed.
 */
export const DEFAULT_TRIBE_COUNT: Record<MapSize, number> = { small: 120, medium: 200, large: 300, huge: 300 };
export const MAX_TRIBE_COUNT = 600;
/** @deprecated same as DEFAULT_TRIBE_COUNT */
export const TRIBE_COUNT = DEFAULT_TRIBE_COUNT;

// ---------- tribes ----------
export const TRIBE_CAP_FACTOR = 1 / 3; // troop cap x this
export const TRIBE_GROWTH_FACTOR = 0.5; // troop growth x this
export const TRIBE_GOLD_FACTOR = 0.5; // gold income x this
export const TRIBE_START_FACTOR = 0.4; // starting troops x this
/** @deprecated same as TRIBE_CAP_FACTOR */
export const TRIBE_POP_FACTOR = TRIBE_CAP_FACTOR;
export const TRIBE_SPAWN_RADIUS = 4;
/** Tribes stop expanding into neutral land at this many tiles. */
export const TRIBE_MAX_TILES = 900;
/** Tribes decide every TRIBE_DECISION_SECONDS[0] .. [1] seconds (staggered by id). */
export const TRIBE_DECISION_SECONDS: [number, number] = [4, 8];
const TRIBE_ADJ = [
  'Ashen', 'Red', 'Long', 'Grey', 'Salt', 'Iron', 'Hollow', 'Cold', 'Seven', 'Silver', 'High', 'Bitter', 'Mossy',
  'Tall', 'White', 'Black', 'Dusty', 'Crooked', 'Quiet', 'Thorny', 'Green', 'Old', 'Windy', 'Copper', 'Amber',
  'Broken', 'Fallow', 'Golden', 'Misty', 'Sunken',
];
const TRIBE_NOUN = [
  'Hills', 'Fern', 'Shore', 'Wolf', 'Marsh', 'Root', 'Oak', 'Spring', 'Stones', 'Bend', 'Owl', 'Field', 'Bow', 'Reed',
  'Pass', 'Well', 'Gate', 'Grass', 'Ford', 'Stag', 'Pine', 'Road', 'Lake', 'Wood', 'Hollow', 'Cairn', 'Rock', 'Vale',
  'Ember', 'Moor',
];
/** "the Ashen Hills" ... (900 names; a game shuffles them). */
export const TRIBE_NAMES: string[] = TRIBE_ADJ.flatMap((a) => TRIBE_NOUN.map((b) => `the ${a} ${b}`));
/** Muted, greyish colours so tribes read as filler next to the nations (40, varied so neighbours differ). */
export const TRIBE_COLORS: [number, number, number][] = Array.from({ length: 40 }, (_, k): [number, number, number] =>
  hsv(0.11 + k * 0.6180339887, k % 2 === 0 ? 0.16 : 0.24, k % 3 === 0 ? 0.6 : k % 3 === 1 ? 0.52 : 0.46),
);

// ---------- auto-manage (advisor) ----------
/** Seconds between advisor updates for players with Player.auto on. */
export const AUTO_MANAGE_SECONDS = 3;
/** Research order the advisor follows (skipping techs that are done or not yet available). */
export const DEFAULT_TECH_ORDER: TechId[] = [
  'agriculture', 'metallurgy', 'logistics', 'mechanization', 'ballistics', 'fortification', 'banking', 'medicine',
  'industrialization', 'combinedArms', 'navigation', 'flight', 'radar', 'rocketry', 'nuclearFission',
  // branch techs: the advisor only picks a choice after everything else (techtree.ts techStatus skips locked ones)
  'railways', 'propaganda', 'stockExchange', 'trenchWarfare', 'conscription', 'industrialBoom', 'carriers', 'jetEngines',
  'automation',
];

// ---------- rule texts for the in-game help ----------
export const RULES_TEXT = {
  interception:
    `SAM sites never miss: a loaded SAM shoots down the first hostile plane or missile inside its ${BUILDINGS.sam.radius}-tile ` +
    `radius (+${SAM_LEVEL_RADIUS} per level; atom bombs first, then rockets and cruise missiles, bombers, cargo planes). A ` +
    `level-L SAM holds L shots and reloads one every ${SAM_COOLDOWN} s divided by L. Planes, rockets and cruise missiles fall to one hit; an atom bomb needs ` +
    `${UNITS.atomBomb.hp}. Send more threats than the SAMs can load to get through, or knock SAMs out with an artillery ` +
    `barrage first. Fighters on an airfield shoot down one bomber, cargo plane or recon plane within ${BUILDINGS.airfield.radius} tiles, ` +
    `then need ${FIGHTER_COOLDOWN} s divided by the number of fighters stationed there to be ready again. SAMs leave recon ` +
    `planes alone; a recon plane shot down on its way reveals nothing. SAMs cannot see a stealth bomber (Air Mastery) at all.`,
  barrage:
    `Artillery barrage: with at least ${BARRAGE_MIN_ARTILLERY} artillery, shell enemy land up to ${BARRAGE_RANGE} tiles from ` +
    `your border (Ballistics x${BARRAGE_BALLISTICS_RANGE}). The shells land ${BARRAGE_DELAY} s later on a ${BARRAGE_RADIUS}-tile ` +
    `disc: they kill troops (more artillery, more kills), silence forts and SAM sites there for ${BARRAGE_DISABLE_SECONDS} s ` +
    `(SAMs can't stop shells) and may wreck other buildings. The front doesn't move. One barrage every ${BARRAGE_COOLDOWN} s ` +
    `(${BARRAGE_COOLDOWN_BALLISTICS} s with Ballistics).`,
  paradrop:
    `Paratroopers: an Airfield (Flight) flies infantry up to ${PARADROP_RANGE} tiles (+${PARADROP_RANGE_PER_LEVEL} per level) ` +
    `to enemy or neutral land. The cargo plane can be shot down by SAMs and fighters on the way. On landing they take the ` +
    `tile and attack its owner from inside: strike capitals, cut off pockets, open a second front. One drop per airfield ` +
    `every ${PARADROP_COOLDOWN} s, bigger drops per airfield level.`,
  attacks:
    `A click picks who you attack (a nation, a tribe or the wilderness), not a point: the whole shared border ` +
    `advances, faster the longer it is. Clicking the same target again adds troops to the running attack; attacking ` +
    `someone who attacks you first cancels their attack troop for troop. Send more than the defender has at home to ` +
    `lose fewer troops per tile (x0.61 when you are twice as strong, x0.54 at three times, up to ` +
    `x${OUTNUMBER_LOSS[1]} at half) and to move a little faster; past ${FORCE_LIMIT_ODDS}:1 more troops add little. ` +
    `Land near a nation's capital (its heartland) defends up to x${1 + HEARTLAND_DEFENSE} better, and a nation ` +
    `${LAST_STAND_START}x or more smaller than its attacker makes a last stand (up to x${1 + LAST_STAND_MAX} defence). ` +
    `Land you can't reach on foot gets a transport from ` +
    `your nearest coast. Retreating costs ${Math.round(RETREAT_LOSS * 100)}% of the troops (nothing in the wilderness). ` +
    `A landed invasion's beachhead supplies it for ${BEACHHEAD_SUPPLY_SECONDS} s.`,
  endgame:
    `A nation with fewer than ${ENDGAME_SMALL_TILES} tiles (a tribe: ${TRIBE_ANNEX_TILES}) collapses when it is hit ` +
    `(players get the first ${HUMAN_GRACE_SECONDS / 60} minutes to grow first: ${(HUMAN_GRACE_BY_DIFFICULTY.normal ?? HUMAN_GRACE_SECONDS) / 60} on Normal, ${(HUMAN_GRACE_BY_DIFFICULTY.easy ?? HUMAN_GRACE_SECONDS) / 60} on Easy). ` +
    `Pockets surrounded by one hostile nation are annexed by it. After ${OVERTIME_MINUTES} minutes the land share ` +
    `needed to win drops by ${Math.round(OVERTIME_DROP_PER_MINUTE * 100)}% a minute, down to ${Math.round(OVERTIME_MIN_SHARE * 100)}%. ` +
    `Tribes don't count for "last nation standing".`,
  alliances:
    `Alliances last ${ALLIANCE_DURATION / 60} minutes; both sides can renew in the last minute. Breaking one makes you a ` +
    `traitor for ${TRAITOR_DURATION} s (defence x${TRAITOR_DEFENSE}, everyone trusts you less). Being attacked stops ` +
    `trade with the attacker for ${AUTO_EMBARGO_SECONDS / 60} minutes and cancels pending alliance requests between you. ` +
    `Ask an ally to attack a nation or to send troops: AI allies say yes or no (and why), join wars on their own when ` +
    `you are attacked, and trade pays allies ${Math.round(ALLY_TRADE_BONUS * 100)}% more. Nations unite against a ` +
    `runaway leader (${Math.round(COALITION_LAND_SHARE * 100)}% of the land and well ahead).`,
} as const;

/** Seconds between two decisions of an AI nation, by difficulty. */
export const AI_DECISION_SECONDS: Record<Difficulty, number> = { easy: 5, normal: 3, hard: 2, brutal: 1.5 };
/** Hard AI players (nations and tribes) earn this much more gold, iron and oil, and grow troops half as much more. */
export const AI_HARD_INCOME_BONUS = 0.15;
/**
 * Economy of the AI by difficulty: troop growth, income (gold, iron, oil) and troop cap of AI nations x these. Easy
 * and Normal slow the AI nations only (tribes stay as they are: they are food); Hard and Brutal boost every AI player
 * (tribes too). The human's economy never changes.
 */
export const AI_ECONOMY: Record<Difficulty, { growth: number; income: number; cap: number }> = {
  easy: { growth: 0.5, income: 0.6, cap: 0.5 },
  normal: { growth: 0.88, income: 0.88, cap: 1 },
  hard: { growth: 1 + AI_HARD_INCOME_BONUS * 0.5, income: 1 + AI_HARD_INCOME_BONUS, cap: 1 },
  brutal: { growth: 1.15, income: 1.3, cap: 1.1 },
};

// ---------- gold uses (spending.ts) ----------
/**
 * Mercenaries (Action hireMercenaries): instant infantry for gold. Price per troop = MERC_BASE_PRICE x (1 +
 * MERC_TIME_GROWTH x game minutes) x (1 + MERC_RISE x troops hired in the current window / troop cap), integrated over
 * the amount (so a big hire pays the rising price). The window is MERC_WINDOW_SECONDS long; at most MERC_CAP_SHARE of
 * the troop cap per window (at least MERC_MIN_CAP); home troops may end at most MERC_OVER_CAP above the cap.
 */
export const MERC_BASE_PRICE = 0.05;
export const MERC_TIME_GROWTH = 0.03;
export const MERC_RISE = 4;
export const MERC_WINDOW_SECONDS = 60;
export const MERC_CAP_SHARE = 0.15;
export const MERC_MIN_CAP = 20000;
export const MERC_OVER_CAP = 0.1;
export const MERC_MIN_AMOUNT = 1000;
/** Mercenaries prefer underdogs: price x (1 + this x the buyer's share of all land). */
export const MERC_LAND_PRICE = 2;
/**
 * Funding an ally (Action fundAlly): the gold goes to the ally; for FUND_SECONDS it attacks nations at war with the
 * funder with +bonus attack (bonus = FUND_MAX_BONUS x min(1, gold / (FUND_FULL_SECONDS x the ally's gold income)),
 * strongest funding counts), needs FUND_OPINION_DISCOUNT x bonus/FUND_MAX_BONUS less opinion to help the funder and
 * joins wars against stronger nations (its strength requirement x (1 - bonus)). Opinion + up to FUND_OPINION.
 */
export const FUND_MIN_GOLD = 300;
export const FUND_MAX_BONUS = 0.2;
export const FUND_FULL_SECONDS = 60;
export const FUND_SECONDS = 90;
export const FUND_OPINION = 15;
export const FUND_OPINION_DISCOUNT = 25;
/** War bonds (Action warBonds): WAR_BONDS_BONUS attack for WAR_BONDS_SECONDS; price max(min, seconds of gold income). */
export const WAR_BONDS_BONUS = 0.15;
export const WAR_BONDS_SECONDS = 40;
export const WAR_BONDS_COOLDOWN = 150;
export const WAR_BONDS_MIN_GOLD = 1500;
export const WAR_BONDS_INCOME_SECONDS = 45;

// ---------- bulk build (bulkbuild.ts) ----------
/** Action buildMany: at most this many levels per order; upgradeArea: at most this many levels per building. */
export const BULK_MAX_COUNT = 5;
/** Action upgradeArea: radius cap (tiles) and at most this many buildings per order. */
export const UPGRADE_AREA_MAX_RADIUS = 60;
export const UPGRADE_AREA_MAX_BUILDINGS = 40;
/** Action upgradeBuildings (a box selection of own buildings): at most this many tiles per order. */
export const UPGRADE_SELECTION_MAX = 200;

// ---------- air wings (airwings.ts) ----------
/**
 * Air wings (Action setAirMission): each airfield flies its stored aircraft as one wing on a standing mission.
 * support: every sortie cooldown a wing of bombers bombs ahead of your attack on the target front (an air-support
 * zone: enemy defence there is cut, your push goes faster, defenders die and forts are knocked out); strategic: bombers
 * raid the target nation's cities / factories / markets / ports (normal bomb damage plus a cut to its gold and iron
 * income for a while); superiority: the fighters patrol a circle (default the airfield) and shoot down enemy
 * bombers and cargo planes there; idle: nothing automatic. Fighters at a support / strategic airfield escort its
 * bombers (and cargo planes): an escort fights off one fighter interception.
 */
export const AIR = {
  /** bombers a refill wing keeps in stock (a sortie sends every stored bomber, airwings.airSortieSize): base + perLevel x (airfield level - 1), + jets (Jet Engines), + doctrine (Air doctrine held) */
  wingBase: 3,
  wingPerLevel: 2,
  wingJets: 1,
  wingDoctrine: 1,
  /** mission reach from the airfield (tiles): range + rangePerLevel x (level - 1) */
  range: 150,
  rangePerLevel: 40,
  /** seconds between sorties (x Air doctrine airfieldReload); when there is nothing to do, check again after idleRecheck */
  sortieCooldown: 20,
  idleRecheck: 3,
  /** support: zone radius (+ per airfield level above 1), how long it lasts after the last strike (s) */
  supportRadius: 11,
  supportRadiusPerLevel: 2,
  supportSeconds: 24,
  /** support: enemy tile defence cut = maxCut x (1 - decay^strength); strength = bombers that struck the zone */
  supportMaxCut: 0.45,
  supportDecay: 0.65,
  /** support: attacker tile budget x (1 - speed x cut): the push moves faster */
  supportSpeed: 0.7,
  /** support strike, per bomber: kills max(minKill x hostile share, killShare x army x tiles hit / their tiles) */
  supportMinKill: 4000,
  supportKillShare: 0.03,
  /** support zone bleeds the defender: per second cut x max(bleedMin, bleedShare x army x zone tiles / their tiles) */
  supportBleedMin: 60,
  supportBleedShare: 0.01,
  /** support: retarget to the nearest hostile tile within this radius when the aim tile was taken */
  retargetRadius: 26,
  /** strategic: income cut per bomber (Strategic Bombing x techMul), capped, lasting seconds (Strategic Bombing x techMul) */
  raidCut: 0.05,
  raidMaxCut: 0.3,
  raidSeconds: 45,
  raidTechMul: 1.6,
  raidTechMaxCut: 0.45,
  /** superiority: patrol radius = airfield cover radius x this; patrol centre at most centreReach x cover radius away */
  superiorityRadiusMul: 1.4,
  superiorityCentreReach: 2,
  /** superiority: seconds between interceptions / fighters stationed (x jetsCooldown with Jet Engines) */
  superiorityCooldown: 8,
  jetsCooldown: 0.5,
  /**
   * Air superiority (airwings.airSuperiorityAt): a nation's fighters guard a tile when the fighter cover of its (or an
   * ally's) airfields, their superiority patrols and their carriers (carrierFighters each, within TECH_EFFECTS
   * carrierRadius) there add up to at least minFighters and to more than the bombing side's own there. Enemy bombs
   * that land on a guarded tile do bombCut less: support strike kills and zone strength, raid income cut, buildings
   * hit and troops killed.
   */
  superiorityMinFighters: 2,
  superiorityBombCut: 0.4,
  carrierFighters: 2,
  /**
   * AI fighters per airfield (airwings.aiFighterWant): base while enemy air is a threat; from Normal up + 1 per
   * aiFightersPerBombers hostile bombers stored at airfields of nations it fights that reach this one, + 1 while enemy
   * bombers or recon planes fly at its land; at most aiFightersMax (and half the airfield's room)
   */
  aiFightersBase: 2,
  aiFightersPerBombers: 4,
  aiFightersMax: 5,
  /** escort: hits each escorted plane can fight off (Jet Engines: + escortJets); duel chances (see airwings.escortAbsorbs) */
  escortHits: 1,
  escortJets: 1,
  escortDuelKill: 0.3,
  /** paratroopers: drop size x (1 + paraPerAircraft x aircraft at the airfield), at most paraMaxMul */
  paraPerAircraft: 0.08,
  paraMaxMul: 2.2,
  /** a nation flying more than massFree airfields on support / strategic missions: every wing's sortie cooldown x (1 + massCooldown x the extra ones) */
  massFree: 2,
  massCooldown: 0.5,
} as const;

/**
 * Stealth strike (Air Mastery; units.ts launchStealth, stealth.ts, stealthSight.ts; DESIGN section 7): Action
 * stealthStrike {airfield | -1, tile}. One stealth bomber per nation at a time flies from an own finished airfield at
 * bomber speed (UNITS.stealthBomber, x Jet Engines) to a target up to airWingRange x `reachMul` away. SAM sites never
 * see it; fighters only where something reveals it (stealthSight.stealthRevealedTo: nothing yet, a future Defense
 * radar). Over the target it drops a heavy raid: the bomb drop of a heavy bomber's raid (radius x `radiusMul`) with
 * `payload` x the hit chance and kills (0.6 x 2: every building in the blast, unless the victim's fighters hold the
 * sky there: air superiority cuts it like any bombing), plus the income raid of `raidBombers` bombers. The nation it
 * flies at sees it, and is warned, `revealSeconds` before the bombs fall. It recharges `cooldownSeconds` from launch
 * (Player.stealthReady, hashed). AIs send it only at targets under at least `aiMinCover` SAM sites they know of
 * (`aiMinCoverKey` for SAM sites, silos and airfields; elsewhere bombers and rockets do it), keep `aiReserve` strike prices in gold, and weigh SAMs, silos and airfields
 * near a landing of theirs (within `aiLandingNear` tiles) much higher.
 */
export const STEALTH = {
  reachMul: 1.25,
  radiusMul: 1.8,
  payload: 2,
  raidBombers: 2,
  cooldownSeconds: 45,
  /** a stealth bomber shot down (Tracking Radar, defense.ts): the owner's next one may fly this many seconds after the loss */
  lostCooldownSeconds: 180,
  /** SAM hunter: every hostile SAM site in the blast is destroyed, the rest within silenceRadius tiles of the impact are knocked out for silenceSeconds */
  silenceRadius: 20,
  silenceSeconds: 20,
  /** silo hunter: every hostile silo in a blast is destroyed (with the atom bombs loaded in it), the rest within siloSilenceRadius tiles of an aim point are knocked out for siloSilenceSeconds */
  siloSilenceRadius: 25,
  siloSilenceSeconds: 30,
  /** multi-target: up to multiMax aim points, each within multiSpread tiles of the others; each blast multiRadius tiles (x Strategic / Night Bombing) */
  multiMax: 3,
  multiSpread: 25,
  multiRadius: 6,
  revealSeconds: 2,
  aiReserve: 1,
  aiMinCover: 2,
  /** ...SAM sites, silos and airfields: one covering SAM site is enough (balance round: ready shots >= 2 kept it home) */
  aiMinCoverKey: 1,
  /** AI: waits this many seconds after the recharge before its next strike (about one every 105 s at war) */
  aiGapSeconds: 60,
  aiLandingNear: 30,
} as const;

// ---------- navy, part three: stances, shore bombardment, blockades, veterancy (naval2.ts) ----------
/** stanced warships (re)think every this many ticks (staggered by id) */
export const NAVY_THINK_TICKS = 20;
/** 'hunt': detection range for any hostile ship (tiles); ships of nations at war are hunted anywhere in its sea (NAVY_REACH) */
export const NAVY_HUNT_DETECT = 160;
/**
 * Fleet reach (naval2.ts, navy.ts): warships are ordered on any water of a sea one of your finished Ports touches.
 * At war, 'auto' ships (Follow my war: toward the war target's main front) and 'bombard' ships take up station off
 * enemy coast anywhere in their sea (their post moves with them), and 'hunt' ships chase ships of nations at war
 * anywhere in it. Roaming ships under repairBelow of their max hp sail to the nearest own Port of their sea and stay
 * until mended. A coast search looks at up to roamSamples coast tiles per nation; one that finds nothing waits
 * retrySeconds; stations within crowdRadius of another own ship's station cost crowdPenalty tiles of distance.
 */
export const NAVY_REACH = {
  repairBelow: 0.5,
  roamSamples: 600,
  retrySeconds: 5,
  /** a ship whose route to a station or Port failed (search budget spent) waits this many seconds before the next try */
  sailRetry: 45,
  crowdRadius: 6,
  crowdPenalty: 20,
  /**
   * a player's 'auto' ship counts enemy warships within this many tiles of a ship it would chase (and of a coast it
   * would shell) against its own warships within it of itself (of that coast): it doesn't start or keep a chase it is
   * outnumbered in, falls back to a Port when outnumbered where it is (then waits regroupSeconds before it looks for
   * a coast again) and skips coasts where it would be outnumbered; ships on other stances score such a coast
   * dangerPenalty tiles worse per warship short
   */
  oddsRadius: 50,
  dangerPenalty: 60,
  regroupSeconds: 20,
} as const;
/**
 * What each warship type does by itself (navalroles.ts): a player's ships on 'auto' (and their gunnery and chases on any
 * stance), AI nations' ships from Normal up (aiattack.ts).
 */
export const NAVAL_ROLES = {
  /** a warship below this share of its hp, or with no other hostile warship within loneRadius, is soft prey for a submarine */
  softHp: 0.5,
  loneRadius: 30,
  /** submarines chase a warship only to this share of WARSHIP_RANGE (they shoot from out there, unseen) */
  standoff: 0.7,
  /** a hostile destroyer within destroyerSonar + this many tiles of a submarine (or of its prey) is too close */
  destroyerPad: 14,
  /** a threatened submarine dives away this many tiles, then keeps off stations for evadeSeconds */
  evadeDist: 30,
  evadeSeconds: 20,
  /** a blockading submarine sits this many tiles inside its blockade range from the port (hidden, outside mines) */
  blockadeInset: 1.5,
  /** chases of transports and trade ships aim this far ahead on their route (tiles of lead per tile of distance) */
  leadMax: 60,
  /** destroyers: escort own trade ships (when a foe at war has submarines) with at most this share of the auto destroyers */
  tradeEscortShare: 0.5,
  /** a ship goes to cover an own landing on a nation within this many tiles of it (one per landing, the nearest) */
  landingReach: 150,
  /** carriers on 'auto' keep station this many tiles off the coast they cover (their wings strike from there) */
  carrierStandoff: 18,
} as const;
/** 'auto' / 'bombard' / 'blockade': a ship looks for enemy coast this far (tiles) around it first, then anywhere in its sea */
export const NAVY_STATION_SEEK = 120;
/** a ship on station sits within this many tiles of the coast / port tile it covers */
export const NAVY_STATION_DIST = 4;
/**
 * Shore bombardment: enemy land within NAVY_SUPPORT_RANGE tiles of an own warship is cheaper to take for the ship's
 * owner: defence / (1 + bonus), the front advances x (1 + NAVY_SUPPORT_SPEED x bonus) faster there, and the attack
 * counts as supplied. bonus = NAVY_SUPPORT_BONUS for the first ship, each further ship x NAVY_SUPPORT_DIMINISH of the
 * one before, at most NAVY_SUPPORT_MAX.
 */
export const NAVY_SUPPORT_RANGE = 30;
export const NAVY_SUPPORT_BONUS = 0.45;
export const NAVY_SUPPORT_DIMINISH = 0.75;
export const NAVY_SUPPORT_MAX = 1.4;
export const NAVY_SUPPORT_SPEED = 0.6;
/** a ship in 'bombard' stance shells the coast x this (defenders killed per second, WARSHIP_BOMBARD_KILL) */
export const NAVY_BOMBARD_STANCE_KILL = 1.6;
/** landings within NAVY_SUPPORT_RANGE of an own warship: the beachhead costs x this and its supply lasts x NAVY_BEACHHEAD_SUPPLY */
export const NAVY_BEACHHEAD_LOSS = 0.2;
export const NAVY_BEACHHEAD_SUPPLY = 2;
/**
 * Blockade: a port within NAVY_BLOCKADE_RANGE tiles of a warship whose owner is at war with the port's owner is
 * blockaded: its trade earns x (1 - NAVY_BLOCKADE_TRADE_CUT), the owner's land within NAVY_BLOCKADE_SUPPLY_RADIUS of it
 * is supplied x NAVY_BLOCKADE_SUPPLY for its attacks and counts as unsupplied for its defence, and the blockader's
 * warships capture (instead of sink) its trade ships: the cargo x NAVY_CAPTURE_GOLD goes to the blockader.
 */
export const NAVY_BLOCKADE_RANGE = 10;
export const NAVY_BLOCKADE_TRADE_CUT = 0.75;
export const NAVY_BLOCKADE_SUPPLY_RADIUS = 18;
export const NAVY_BLOCKADE_SUPPLY = 0.6;
export const NAVY_CAPTURE_GOLD = 1.5;
/** 'escort': an escorted ship (an own escort within NAVY_ESCORT_RADIUS tiles) takes x NAVY_ESCORT_DAMAGE from warships */
export const NAVY_ESCORT_RADIUS = 6;
export const NAVY_ESCORT_DAMAGE = 0.3;
/** escorts pick own transports (first) or trade ships within this many tiles; at most NAVY_ESCORT_MAX per ship */
export const NAVY_ESCORT_PICK = 90;
export const NAVY_ESCORT_MAX = 3;
/** veterancy: xp for sinking a ship / per second of shelling; levels at these xp; per level +1 max hp, damage x (1 + NAVY_VET_DAMAGE) */
export const NAVY_XP_SINK = 3;
export const NAVY_XP_SHELL_PER_S = 0.05;
export const NAVY_VET_XP: readonly number[] = [5, 14, 30];
export const NAVY_VET_DAMAGE = 0.2;
/** fleet cap: NAVY_CAP_BASE + NAVY_CAP_PER_PORT_LEVEL per finished port level; ports build x (1 + NAVY_PORT_BUILD_SPEED x (level - 1)) faster */
export const NAVY_CAP_BASE = 4;
export const NAVY_CAP_PER_PORT_LEVEL = 3;
export const NAVY_PORT_BUILD_SPEED = 0.35;
/** Carriers: support range x this; Submarines: blockade range x this and captured gold x NAVY_SUB_CAPTURE */
export const NAVY_CARRIER_SUPPORT_RANGE = 1.5;
export const NAVY_SUB_BLOCKADE_RANGE = 1.5;
export const NAVY_SUB_CAPTURE = 1.5;

// ---------- armor, part two: reusable divisions, refit, veterancy, encirclement, support mode (armor2.ts) ----------
/** refit per second (share of a full division, taken from the home pool): near an own Factory / anywhere else */
export const ARMOR_REFIT_FACTORY = 0.03;
export const ARMOR_REFIT_FIELD = 0.006;
/** 'near a Factory' = within this many tiles of an own finished Factory */
export const ARMOR_REFIT_RADIUS = 6;
/** veterancy: a spearhead taking at least ARMOR_VET_MIN_TILES gives its tiles as xp; levels at these xp */
export const ARMOR_VET_MIN_TILES = 8;
export const ARMOR_VET_XP: readonly number[] = [20, 60, 140];
/** per level: head speed and max depth x (1 + ARMOR_VET_SPEED), losses x (1 - ARMOR_VET_LOSS) */
export const ARMOR_VET_SPEED = 0.12;
export const ARMOR_VET_LOSS = 0.08;
/** Railways: +1 division per this many Factory levels (on top of TANK_PER_FACTORY_LEVEL per level) */
export const ARMOR_RAILWAY_LEVELS = 2;
/**
 * Encirclement: while a spearhead runs (every ARMOR_POCKET_EVERY tiles) and when it ends, pieces of the target's land
 * next to its line that are cut off (closed by the attacker's / its allies' land and water; no capital) and at most
 * ARMOR_POCKET_MAX_TILES (and less than half the target's land) collapse to the attacker; the target loses that share
 * of its home army x ARMOR_POCKET_KILL.
 */
export const ARMOR_POCKET_EVERY = 6;
export const ARMOR_POCKET_MAX_TILES = 3000;
export const ARMOR_POCKET_KILL = 0.6;
/** 'support': looks for a weak spot every this many seconds within ARMOR_SUPPORT_RADIUS tiles of its front */
export const ARMOR_SUPPORT_SCAN_SECONDS = 2;
export const ARMOR_SUPPORT_RADIUS = 24;
/** launches when at least this share of a full division; drives back to refit at a Factory below ARMOR_SUPPORT_REFIT */
export const ARMOR_SUPPORT_READY = 0.5;
export const ARMOR_SUPPORT_REFIT = 0.4;
/** holds this many tiles behind the front (within this distance of the front tile) */
export const ARMOR_SUPPORT_HOLD = 8;
/** a launch needs at least this expected depth (tiles); a line that cuts the enemy's land counts ARMOR_CUT_BONUS extra */
export const ARMOR_SUPPORT_MIN_DEPTH = 4;
export const ARMOR_CUT_BONUS = 10;
/** escorts sail x this fast to keep up with transports; warships near an own port mend this many hp/s */
export const NAVY_ESCORT_SPEED = 2;
export const NAVY_PORT_REPAIR = 0.1;
/** two nations count as at war while an attack runs between them and this many seconds after (fleets, support divisions) */
export const NAVY_WAR_MEMORY = 30;
/** automatic division drives (support / refit modes) search at most this many tiles, and wait this long after a failed route */
export const ARMOR_AUTO_PATH_BUDGET = 8000;
export const ARMOR_RETRY_SECONDS = 10;

// ---------- fog of war (fog.ts; game rule Modifiers.fogOfWar) ----------
/**
 * Vision in a fog game. The grid is territory.BLOCK x BLOCK tiles (16); radii are in tiles. A block is in view when its
 * nearest point is within the radius of a source (the rule of territory.ownsNear).
 */
export const FOG = {
  /** own and allied land see this far past their border (every block holding an own tile is a source) */
  landBand: 24,
  /** humans refresh their vision every this many ticks (0.5 s), staggered by (tick + id) */
  humanTicks: 5,
  /** AI nations refresh every this many ticks (1 s), staggered the same way; tribes have no vision */
  aiTicks: 10,
  /** vision of one unit by type (0 = none); the submarine variant uses `submarine` */
  unit: { warship: 30, submarine: 18, transport: 12, tradeShip: 10, tankDivision: 20, bomber: 14, fighter: 18, transportPlane: 12, reconPlane: 20, stealthBomber: 14, rocket: 0, atomBomb: 0 } as Record<string, number>,
  /** ground vision of a finished watchtower = buildings.watchtowerRadiusOf x this */
  watchtowerMul: 0.5,
  /** a finished Port sees this far (mostly sea: spots landings) */
  portSea: 30,
  /** client drawing: explored land brightness and saturation, unexplored terrain brightness */
  exploredShade: 0.62,
  exploredSaturation: 0.35,
  unexploredShade: 0.28,
};

// ---------- special upgrades (specials.ts): behaviour changes bought as techs ----------
export const SPECIALS = {
  /** systems in specials.ts run every this many ticks (damage scales with the elapsed time) */
  checkTicks: 5,
  // Amphibious Tanks
  /** widest water crossing (tiles of water in a straight line between two shores) */
  amphibMaxWater: 5,
  /** spearhead head speed on water, x TANK_SPEARHEAD_SPEED */
  amphibWaterSpeed: 0.35,
  /** extra launch reach (tiles) for spearheads across water, on top of TANK_LAUNCH_REACH */
  amphibLaunchReach: 5,
  /** share of the division's troops lost on each landing (supply penalty) */
  amphibLandingLoss: 0.08,
  /** per second, per hostile warship within WARSHIP_RANGE: share of a wading division's troops lost */
  amphibShipFirePerS: 0.06,
  /** share lost when a holding division is stranded on water (it falls back home like an overrun one) */
  amphibStrandedLoss: 0.25,
  // Early Warning
  /** SAM radius and airfield fighter cover radius x this for the holder */
  ewRadiusMul: 1.4,
  /** submarine reveal range from own coast and ships x this (techtree.unitVisibleTo, E.submarineRevealRange) */
  ewSubRangeMul: 2,
  /** own finished SAMs, airfields and watchtowers spot submarines within this many tiles */
  ewSubSiteRange: 30,
  /** watchtower plane / landing warnings radius x this */
  ewWarnMul: 1.5,
  // Naval Mines
  /** water within this radius of a finished own port is mined (+ per port level above 1) */
  mineRadius: 9,
  mineRadiusPerLevel: 2,
  /** hp per second taken by a hostile warship / submarine in a minefield (warships have 3 hp) */
  mineDamagePerS: 0.1,
  /** per second: share of a wading tank division's troops lost in a hostile minefield */
  mineDivisionLossPerS: 0.08,
  /** invasions: share of the troops aboard lost per mined tile on the transport's route, capped */
  mineTransportLossPerTile: 0.03,
  mineTransportMaxLoss: 0.4,
  /** an own warship within this many tiles of the landing sweeps a lane: the loss x mineEscortMul */
  mineSweepRadius: 6,
  mineEscortMul: 0.4,
  // Drop Tanks
  /** air-wing mission reach x this */
  dropTanksRange: 1.6,
  /** paradrop reach x this */
  dropTanksParadrop: 1.5,
  /** superiority patrol radius and patrol-centre reach x this */
  dropTanksPatrol: 1.3,
  // Night Bombing
  /** chance a bomber dodges one SAM shot / fighter pass; against a holder of Early Warning */
  nightDodge: 0.75,
  nightDodgeVsRadar: 0.35,
  /** bombs land up to this many tiles off the aim (uniform in a square, deterministic rng) */
  nightScatter: 4,
  /** bomb radius x this; buildings hit, troops killed, support kills and raid cut x nightEffect */
  nightRadius: 0.85,
  nightEffect: 0.75,
};

// ---------- arsenal: vehicle variants, shared unlocks, masteries (arsenal.ts, variants.ts) ----------
/** Warship variants: multipliers on the standard warship (UNITS.warship, WARSHIP_* numbers); hp = extra hit points. */
export interface NavalVariantInfo {
  name: string;
  /** price x */
  cost: number;
  /** speed x */
  speed: number;
  /** extra max hp (the standard warship has UNITS.warship.hp) */
  hp: number;
  /** auto-intercept detection range x */
  detect: number;
  /** damage x against warships */
  damage: number;
  /** damage x against trade ships and transports */
  vsTrade: number;
  /** damage x against submarines */
  vsSub: number;
  /** shore shelling kill x (0 = never shells) and its reach x */
  shell: number;
  shellRange: number;
  /** naval support range x (0 = gives no support to landings / attacks) */
  support: number;
  /** blockade range x */
  blockade: number;
}
export const ARSENAL = {
  /** mastery techs in at most this many pillars per game */
  masteryCap: 2,
  /** pillars that have (or will have) a mastery: Navy, Armor, Air and Defense ("Mastery 2 of 4" in the texts) */
  masteryPillars: 4,
  /**
   * AI: a mastery is put first in the research order / bought at once only once the nation has this many techs
   * (arsenalAI / variantsAI; Research and Arsenal together: 8 when the Arsenal was researched too)
   */
  aiMasteryMinTechs: 16,
  naval: {
    destroyer: { name: 'Destroyer', cost: 0.85, speed: 1.3, hp: 0, detect: 1.5, damage: 1, vsTrade: 1, vsSub: 3, shell: 0.5, shellRange: 1, support: 0.8, blockade: 1 },
    battleship: { name: 'Battleship', cost: 1.8, speed: 0.7, hp: 3, detect: 1, damage: 1.4, vsTrade: 1, vsSub: 0.5, shell: 2, shellRange: 2, support: 1.8, blockade: 1 },
    submarine: { name: 'Submarine', cost: 1, speed: 1.05, hp: 0, detect: 1.2, damage: 1, vsTrade: 2.5, vsSub: 1, shell: 0, shellRange: 1, support: 0, blockade: 1.5 },
    carrier: { name: 'Carrier', cost: 1.7, speed: 0.85, hp: 1, detect: 1.2, damage: 0.6, vsTrade: 0.6, vsSub: 0.6, shell: 0.3, shellRange: 1, support: 1.5, blockade: 1 },
  } as Record<'destroyer' | 'battleship' | 'submarine' | 'carrier', NavalVariantInfo>,
  /** submarines: enemy warships other than destroyers fire at a hidden submarine only within this many tiles */
  subTargetRange: 8,
  /** ...and their hits on submarines x this */
  subHitByOthers: 0.6,
  /** destroyers reveal (and may fire at) submarines within this many tiles */
  destroyerSonar: 22,
  /** submarines: captured trade ship gold x this */
  subCapture: 1.5,
  /** carriers: an air wing may strike any target within this many tiles of an own carrier (bombers launch from it) */
  carrierAirRange: 70,
  /** Naval Mastery: veterancy xp x, bombardment / support reach x, extra warships */
  navalMasteryXp: 2,
  navalMasteryRange: 1.3,
  navalMasteryShips: 2,
  // tank divisions (per-player path; existing divisions convert)
  light: { cost: 0.8, speed: 1.45, depth: 1.5, width: 1, roughLoss: 1.5, defense: 0.95, revealRadius: 22, revealSeconds: 20 },
  heavy: { cost: 1.35, speed: 0.75, depth: 0.9, roughLoss: 0.7, defense: 1.3, loss: 0.9 },
  /** Deep Raids: light spearhead depth x, speed x, refit x */
  deepRaidsDepth: 1.3,
  deepRaidsSpeed: 1.15,
  deepRaidsRefit: 1.5,
  /** Siege Tanks: forts passed are knocked out this long; loss in forts / mountains x */
  siegeFortSeconds: 30,
  /** ...within this many tiles of the breached tile */
  siegeFortReach: 12,
  siegeRoughLoss: 0.5,
  /** Armor Mastery: pocket size limit x, pocket troop kill x */
  armorMasteryPocket: 3,
  armorMasteryKill: 1.5,
  // bombers (per-player path)
  groundAttack: { support: 1.6, strategic: 0.6, range: 1, hp: 0 },
  heavyBomber: { support: 0.7, strategic: 1.7, range: 1.5, hp: 1 },
  /** Air Mastery: wing size x */
  airMasteryWing: 1.5,
  // Mechanized infantry
  mechSpearheadLoss: 0.85,
  mechHoldDefense: 1.4,
  mechHoldSeconds: 60,
  mechHoldMaxRadius: 14,
  // Recon planes
  reconCooldown: 45,
  /** reach from the airfield (tiles) + per airfield level above 1 */
  reconRange: 90,
  reconRangePerLevel: 15,
  reconRadius: 18,
  reconSeconds: 40,
};

/**
 * Arsenal procurement (procurement.ts): every Arsenal item (arsenal.ts) is bought with gold plus its pillar's resource
 * and delivered after a timer, instead of being researched. Price = tier price x the pillar's resource mix; several
 * items can be on order at once; no refunds.
 */
/**
 * Arsenal Defense row (defense.ts). Flak Guns: every finished, working own Fort and City is a flak site; hostile
 * bombers, ground-attack planes, cargo planes and the stealth bomber flying out through it gain wear per tile, at most
 * flakMaxZones zones counted at once. Tank Traps: own land within a finished, working own Fort's radius + trapBelt
 * slows and bleeds hostile spearheads (dug land at full strength, undug at trapPlain). First guesses for the balance round.
 */
export const DEFENSE = {
  /** flak site radius (tiles): Fort, + per level above 1; City, + per level above 1 */
  flakFortRadius: 14,
  flakFortRadiusPerLevel: 2,
  flakCityRadius: 10,
  flakCityRadiusPerLevel: 1,
  /** wear per tile flown inside one hostile flak zone, + per site level above 1 */
  flakWearPerTile: 0.025,
  flakWearPerLevel: 0.004,
  /** zones counted at once (the strongest ones): no flak carpet */
  flakMaxZones: 2,
  /** wear at or above this before release: the plane turns home with its bombs (cargo planes bring the troops back) */
  flakAbortAt: 0.8,
  /** flak x air superiority never cut a strike below this share of normal */
  flakEffectFloor: 0.35,
  /** wear x by plane: ground-attack planes fly low, heavy bombers are tough; flak is not radar aimed (stealth x1) */
  flakVsGroundAttack: 1.3,
  flakVsHeavy: 0.7,
  flakVsStealth: 1,
  flakVsCargo: 1,
  /** wear is added every this many ticks (the site grid is cached) */
  flakCheckTicks: 5,
  /** site grid cell size (tiles) */
  flakGridCell: 16,
  /** Tank Traps: own land within a working Fort's radius + trapBelt tiles holds traps (defense.ts trapStrength) */
  trapBelt: 20,
  /** ...at full strength on dug land (trench level trapMinTrench or more), at trapPlain strength elsewhere */
  trapMinTrench: 1,
  trapPlain: 0.7,
  /** a hostile spearhead head on a trap tile moves at this share of its speed */
  trapHeadSpeed: 0.4,
  /** ...and its division loses this share of its troops per trap tile, at most trapMaxLoss of its start strength */
  trapLossPerTile: 0.02,
  trapMaxLoss: 0.25,
  /** penalty x by tank: light tanks, heavy tanks, Siege Tanks (they drive through) */
  trapLight: 1.3,
  trapHeavy: 0.7,
  trapSiege: 0,
  /** penalty x for a division with artillery support (TANK_ARTILLERY_SUPPORT or more): engineers clear a lane */
  trapArtillery: 0.5,
  /** a Breakthrough's surge (BLITZ.speedMul above 1) x this on trap tiles */
  trapBlitzSurge: 0.5,
  /**
   * Tracking Radar (anti-air lane, after Flak Guns): every finished, working own SAM site tracks a hostile stealth
   * bomber inside radarReach x its SAM reach (x Early Warning). The time inside adds up per SAM site and bomber over
   * the whole flight (Unit.radarLock); from radarLockSeconds on, it is revealed to that side while inside a locked
   * circle (Unit.radarSeen): SAMs and fighters may engage it. A bomber crossing a level-1 circle takes 2 s, so the
   * lock mostly comes on its way home past the same radars.
   */
  radarReach: 0.5,
  radarLockSeconds: 3,
  /**
   * Coastal Batteries (barriers lane, after Tank Traps): finished own Ports, and finished Forts within batteryCoast tiles
   * of water, fire every batteryFireSeconds at one hostile ship of a nation at war within batteryRange (+ per level,
   * at most batteryRangeMax: below battleship shelling, WARSHIP_SHELL_RANGE x 2 = 35). Warships lose batteryDamage hp
   * per hit (a warship has 3). Transports are not shot at one by one: a transport sailing inside the range of a working
   * battery of a nation at war with it, or of the nation it sails to invade, loses batteryTransportPerTile of its troops
   * per tile sailed there (x (1 + batteryTransportExtra) per further battery covering it, at most batteryTransportStack
   * of them), at most batteryTransportMaxLoss per voyage (Unit.shoreLoss); never sunk. Hostile warships
   * shelling a battery take batteryShellDamage x their shelling x s of its hp (never below batteryHpFloor); under
   * batteryFireHp it is silent until it mends (BUILDING_REPAIR_PER_S).
   */
  batteryCoast: 4,
  batteryRange: 30,
  batteryRangePerLevel: 3,
  batteryRangeMax: 33,
  batteryFireSeconds: 2,
  batteryDamage: 0.4,
  batteryTransportPerTile: 0.012,
  batteryTransportExtra: 0.5,
  batteryTransportStack: 3,
  batteryTransportMaxLoss: 0.4,
  /** a warship that fired a cruise missile within this many seconds is shot at first */
  batteryCruiseMemory: 30,
  batteryShellDamage: 0.05,
  batteryFireHp: 0.5,
  batteryHpFloor: 0.1,
  /** AI landings: score x this per working hostile battery covering the landing tile (x batteryAiEscorted with an own warship near) */
  batteryAiLanding: 0.6,
  batteryAiEscorted: 0.85,
  /** AI: a nation commits to Defense when its strongest hostile neighbour has this many times its army */
  aiStrongerNeighbour: 1.8,
  /** AI: ...or its threatening neighbours hold this many bombers */
  aiEnemyBombers: 10,
  /** AI: a neighbour threatens when it fights us, or holds this share of our land border (defense wanted, variantsAI) */
  aiThreatBorder: 0.25,
  /** AI on the World map (many neighbours, long wars): a 2.4x neighbour or 16 bombers, and then only a share of nations (per-game hash above this, -0.5..0.5) */
  aiStrongerNeighbourWorld: 2.4,
  aiEnemyBombersWorld: 16,
  aiWorldPass: 0.15,
} as const;

/**
 * Defense Mastery (counter.ts): the Counteroffensive and Hardened shelters.
 * Meter (Player.counterMeter 0..1): troops an enemy loses taking your fortified land (within a working Fort's reach),
 * by attacks or spearheads, fill it by loss / max(fillMin, fillShare x your whole army); an attack or spearhead that
 * runs dry or is stopped there adds failBonus. Full: Action counteroffensive pushes troopShare of your home troops at the
 * nation that bled most recently (Player.counterFoe), plus idle tank divisions within divisionReach tiles of a Fort; for
 * `seconds` your attacks and spearheads on that nation run speedMul x faster, lose lossMul x, spearheads go depthMul x
 * deeper. Shelters: an atom bomb on land a working Fort of its owner covers does shelterMul x the troop loss there, and
 * buildings there lose shelterMul hp (knocked out shelterKnockSeconds) instead of being destroyed.
 */
export const COUNTER = {
  fillShare: 0.4,
  fillMin: 4000,
  failBonus: 0.2,
  seconds: 30,
  troopShare: 0.4,
  speedMul: 1.6,
  lossMul: 0.6,
  depthMul: 1.4,
  divisionReach: 4,
  shelterMul: 0.5,
  shelterKnockSeconds: 30,
  /** AI: launches only while it keeps this share of its troop cap at home after sending */
  aiKeepHome: 0.15,
} as const;

/**
 * Anti-radar Missiles (antiRadar.ts; an Air special): Action antiRadar {airfield | -1, sam} fires one missile from an own
 * finished airfield at a seen hostile SAM site within the airfield's air-wing reach x reachMul whose radar is on (it
 * fired within radarOnSeconds). The airfield reloads for cooldownSeconds. SAMs shoot it like any missile. A hit knocks
 * the SAM out for knockSeconds and takes `damage` hp (the barrage knock-out). Escort mode (Player.antiRadarEscort, off
 * by default): every second, a SAM that just shot at your planes (Building.firedOn) draws one missile from your nearest
 * ready airfield in reach (paid, if you can).
 */
export const ANTI_RADAR = {
  radarOnSeconds: 10,
  reachMul: 1,
  cooldownSeconds: 12,
  knockSeconds: 30,
  damage: 0.25,
  /** AI: fires at radar-on SAM sites covering a raid target when it has at least aiMinBombers stored bombers in reach; keeps aiReserve missile prices */
  aiMinBombers: 2,
  aiReserve: 3,
} as const;

export const ARSENAL_PRICES = {
  /** by arsenal column (arsenal.ts ArsenalItem.tier: 1 unlock, 2 path root / shared unlock, 3 upgrade / special, 4 mastery) */
  tiers: {
    1: { gold: 1500, resource: 300, seconds: 20 },
    2: { gold: 3600, resource: 1200, seconds: 25 },
    3: { gold: 9000, resource: 3500, seconds: 35 },
    4: { gold: 25000, resource: 10000, seconds: 45 },
  } as Record<number, { gold: number; resource: number; seconds: number }>,
  /** share of the tier's resource amount paid in iron / oil, per pillar (armor: iron; navy and air: oil plus some iron) */
  mix: {
    armor: { iron: 1, oil: 0 },
    navy: { iron: 0.3, oil: 0.7 },
    air: { iron: 0.3, oil: 0.7 },
    defense: { iron: 0.8, oil: 0.2 },
  } as Record<'armor' | 'navy' | 'air' | 'defense', { iron: number; oil: number }>,
  /** pillars whose path roots (tier 2) are paid in iron only, like the unlocks: an oil-poor turtle can start Defense */
  ironOnlyRoots: ['defense'] as string[],
  /**
   * the first item of each row (Navigation, Mechanization, Flight) is paid in iron only: a nation without oil wells
   * can still get transports' Navigation bonus and Radar / SAM sites (Radar needs Flight)
   */
  unlockMix: { iron: 1, oil: 0 },
  /** shared items: which pillar's mix and building they use (none = no building needed) */
  shared: {
    mechInfantry: 'armor',
    reconPlanes: 'air',
    earlyWarning: 'air',
  } as Partial<Record<TechId, 'armor' | 'navy' | 'air' | 'defense'>>,
  /** shared items that need no building (Early Warning works through SAMs, coast and airfields alike) */
  sharedNoBuilding: ['earlyWarning'] as TechId[],
  /** the building each pillar's items need (finished, own); an item that unlocks that building itself is exempt */
  building: { navy: 'port', armor: 'factory', air: 'airfield', defense: 'fort' } as Record<'armor' | 'navy' | 'air' | 'defense', BuildingType>,
  /** AI: at most this many items on order at once */
  aiMaxOrders: 2,
  /** AI: iron / oil it keeps back for units (tank divisions, warships, bombers) after a purchase */
  aiIronReserve: 150,
  aiOilReserve: 100,
  /** AI: an item is bought once at most this many available Research-tab techs come before it in the nation's order */
  aiLookahead: 2,
};

// ---------- one strike rule, smart aim, salvos, rocket auto-fire (airstrike.ts) ----------
export const STRIKE = {
  /** a manual bomb aimed within this many tiles of own / allied land (and not at a building) is a front support strike */
  frontReach: 4,
  /** a hostile building (not a fort) within this many tiles of a manual aim makes it a raid on that building */
  buildingPick: 3,
  /** heavy bombers on a raid: bomb radius x, buildings hit and troops killed x (Heavy Bombers: the bigger payload) */
  heavyRadius: 1.15,
  heavyPayload: 1.25,
  /** lead aim: predicted front advance (tiles) = depth speed x flight seconds x leadMul, at most leadMax, + leadMargin past it */
  leadMul: 1.2,
  leadMax: 14,
  leadMargin: 2,
  /** lead aim: around the predicted point, prefer dug-in tiles and forts within this many tiles */
  leadPick: 3,
  /** on arrival: the aim is no longer hostile -> the nearest hostile tile within this radius (support: reaimDeeper past it) */
  reaimRadius: 14,
  reaimDeeper: 2,
  /** on arrival over a raid aim whose building is gone: another raid building within this radius */
  raidReaim: 10,
  /** strike results of one airfield arriving within this many seconds of each other count as one raid (wingLastResult) */
  resultMergeSeconds: 10,
  /** most launchers one salvo action may fire (0 = every ready one) */
  maxSalvo: 64,
  /** rocket auto-fire: a pass every this many seconds per player; it keeps this many rocket prices in gold */
  fireSeconds: 1,
  fireReserve: 2,
  /** rocket auto-fire targets: forts within fireFortReach of the main front, SAMs whose cover reaches it, cities within fireCityReach */
  fireFortReach: 30,
  fireCityReach: 40,
} as const;

// ---------- seasons (seasons.ts; game rule Modifiers.seasonEffects) ----------
/**
 * Seasons cycle Spring, Summer, Autumn, Winter on the play clock (ticks since the spawn phase ended). They always run
 * (the map shows them); the gameplay effects below apply only with the game rule Season effects on.
 */
export const SEASON = {
  /** game seconds per season */
  seconds: 240,
  /** the season a game starts in (index into seasons.SEASONS: 0 spring) */
  startIndex: 0,
  /** Spring mud: tank speed x this on plains and fertile land (attacks: x this for the armor share) */
  mudArmor: 0.75,
  /** Autumn harvest: gold income + this per farm unit (a level, twice on Fertile), at most harvestMax */
  harvestPerFarm: 0.02,
  harvestMax: 0.1,
  /** snow: attack speed x snowInfantry for infantry and artillery, x snowArmor for armor; tank divisions x snowArmor */
  snowInfantry: 0.75,
  snowArmor: 0.6,
  /** snow line: at most this percent of the map height from each pole is snow covered */
  snowMaxPercent: 22,
  /** the snow line moves toward the equator over this percent of winter, then holds */
  snowGrowPercent: 60,
  /** in spring it recedes to the poles over this percent of the season */
  snowMeltPercent: 40,
  /** sea ice in winter: water tiles within this percent of the map height from the top and bottom edge (at least iceMinRows) */
  icePercent: 5,
  iceMinRows: 2,
  /** the warning toast this many seconds before winter (client) */
  winterWarnSeconds: 30,
  /** AI: war trigger share x this in summer and early autumn (sooner), x winterTrigger in winter (later, capped below 1) */
  aiPushTrigger: 0.92,
  aiWinterTrigger: 1.08,
  /** AI: armor weight in a new attack's troop mix x this in spring mud and winter snow */
  aiArmorWeight: 0.5,
} as const;
