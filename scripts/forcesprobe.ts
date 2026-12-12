// Forces probe for scripts/batch.ts: per AI nation, how it builds and uses tank divisions, warships, ports and
// landings (read-only; never changes a value of the game). One probe per game: beforeTick / afterTick around every
// tick, sample() every 10 s, rows() at the end. Counts AI nations only (no humans, no tribes).
import { buildingsOf } from '../src/sim/buildings';
import { frontTiles } from '../src/sim/combat';
import { aiNeedsRepair, atWar, warshipStance } from '../src/sim/naval2';
import { sameWater } from '../src/sim/grid';
import { hasTech } from '../src/sim/tech';
import { navalDamageMul } from '../src/sim/variants';
import { NAVY_HUNT_DETECT, NAVY_REACH } from '../src/sim/config';
import { coastCount } from '../src/sim/territory';
import { isTribe } from '../src/sim/types';
import type { GameState, Unit } from '../src/sim/types';

/** A landing counts as won when the landing tile is still the lander's this long after the transport arrived. */
const WON_AFTER_TICKS = 600; // 60 s
/** A division holding (or supporting) further than this from the nearest land of a nation it is at war with is "far". */
const FAR_TILES = 40;
/** A hostile warship within this many tiles of one of our ports threatens our waters; one of ours within
 *  RESPOND_TILES of it answers. */
const THREAT_TILES = 40;
const RESPOND_TILES = 40; // a little over gun range (WARSHIP_RANGE 35)
/** Home waters for the outcome counts (ships sunk near our ports): AI_HOME_HOLD in naval2.ts. */
const HOME_TILES = 80;

export interface ForceRow {
  id: number;
  personality: string;
  /** had coast at the start or at any sample */
  coastal: boolean;
  alive: boolean;
  /** finished ports (most seen at a sample), minute of the first finished port (-1 = never) */
  ports: number;
  portMinute: number;
  /** most finished factories / oil wells seen at a sample; minute Mechanization was researched (-1 = never) */
  factories: number;
  oilWells: number;
  mechMinute: number;
  navMinute: number;
  /** tank divisions built; spearheads started (sent); divisions lost */
  divBuilt: number;
  divSent: number;
  divLost: number;
  /** 10 s division samples while the owner was at war: all, spearheading or driving, holding far (> FAR_TILES)
   *  from any land of a nation it is at war with */
  divWar: number;
  divActive: number;
  divFar: number;
  /** far samples by personality group, mode and why */
  farWhy: Record<string, number>;
  /** of divWar: holding in 'hold' mode; with no land border at all with a nation it is at war with */
  divHold: number;
  divNoLand: number;
  /** warships built; ships that ever chased an enemy ship or gained veterancy (engaged); sunk */
  shipsBuilt: number;
  shipsEngaged: number;
  shipsSunk: number;
  /** 10 s ship samples while at war: all; on station, chasing or escorting */
  shipWar: number;
  shipBusy: number;
  /** 10 s samples with a hostile warship near one of our ports; of them, answered by one of ours near it */
  threatened: number;
  answered: number;
  /** of them: with the hostile ship on the sea of the Port it is near (not across land); answered */
  threatSea?: number;
  answeredSea?: number;
  /** of them: surface intruders only (no submarines), on the Port's sea; answered by an own surface warship */
  threatSurf?: number;
  answeredSurf?: number;
  /** warships sunk within HOME_TILES of one of our finished ports on their sea: hostile ones (at war with us), ours */
  homeKills?: number;
  homeLost?: number;
  /** unanswered threat samples by why (first that applies; see sample()) */
  threatWhy?: Record<string, number>;
  /** threat samples by what the intruder nearest a port is doing (its stance and state) */
  threatJob?: Record<string, number>;
  /** transports sent (to a nation / to neutral land), arrived at a nation's coast, held 60 s later, sunk */
  landTried: number;
  landTriedNeutral: number;
  landArrived: number;
  landWon: number;
  landSunk: number;
  /** 10 s samples of invasion transports at sea; with an own warship escorting them */
  transAtSea: number;
  transEscorted: number;
}

interface Watch {
  owner: number;
  tile: number;
  due: number;
}

export class ForcesProbe {
  private readonly rowsBy = new Map<number, ForceRow>();
  private readonly seen = new Set<number>();
  private readonly spear = new Set<number>();
  private readonly engaged = new Set<number>();
  private readonly alive = new Map<number, Unit>();
  private readonly watches: Watch[] = [];
  private readonly t0: number;

  constructor(private readonly state: GameState) {
    this.t0 = state.playStartTick ?? 0;
    for (const p of state.players) {
      if (!p.id || p.isHuman || isTribe(p)) continue;
      this.rowsBy.set(p.id, {
        id: p.id, personality: p.personality ?? 'balanced', coastal: false, alive: true, ports: 0, portMinute: -1, factories: 0,
        oilWells: 0, mechMinute: -1, navMinute: -1, divBuilt: 0, divSent: 0, divLost: 0, divWar: 0, divActive: 0, divFar: 0, divHold: 0, divNoLand: 0, farWhy: {}, transAtSea: 0, transEscorted: 0,
        shipsBuilt: 0, shipsEngaged: 0, shipsSunk: 0, shipWar: 0, shipBusy: 0, threatened: 0, answered: 0, threatSea: 0, answeredSea: 0, threatSurf: 0, answeredSurf: 0, homeKills: 0, homeLost: 0, threatWhy: {}, threatJob: {},
        landTried: 0, landTriedNeutral: 0, landArrived: 0, landWon: 0, landSunk: 0,
      });
    }
  }

  private minute(): number {
    return (this.state.tick - this.t0) / 600;
  }

  /** Call once the spawn phase is over (coasts are known then). */
  start(): void {
    for (const r of this.rowsBy.values()) r.coastal = coastCount(this.state, r.id) > 0;
  }

  afterTick(): void {
    const state = this.state;
    const now = new Map<number, Unit>();
    for (const u of state.units) {
      if (u.hp <= 0) continue;
      if (u.type !== 'tankDivision' && u.type !== 'warship' && u.type !== 'transport') continue;
      const r = this.rowsBy.get(u.owner);
      if (!r) continue;
      now.set(u.id, u);
      if (!this.seen.has(u.id)) {
        this.seen.add(u.id);
        if (u.type === 'tankDivision') r.divBuilt++;
        else if (u.type === 'warship') r.shipsBuilt++;
        else if (u.targetOwner > 0) r.landTried++;
        else r.landTriedNeutral++;
      }
      if (u.type === 'tankDivision') {
        if (u.state === 3 && !this.spear.has(u.id)) {
          this.spear.add(u.id);
          r.divSent++;
        } else if (u.state !== 3) this.spear.delete(u.id);
      } else if (u.type === 'warship' && !this.engaged.has(u.id) && (u.state === 2 || (u.xp ?? 0) > 0)) {
        this.engaged.add(u.id);
        r.shipsEngaged++;
      }
    }
    // Gone since the last tick: transports that reached their tile landed, the others sank.
    for (const [id, u] of this.alive) {
      if (now.has(id)) continue;
      const r = this.rowsBy.get(u.owner);
      if (!r) continue;
      const w = state.map.width;
      if (u.type === 'tankDivision') {
        if (state.players[u.owner]?.alive) r.divLost++;
      } else if (u.type === 'warship') {
        if (state.players[u.owner]?.alive) r.shipsSunk++;
        this.homeSinking(u);
      } else if (u.type === 'transport' && u.targetOwner > 0) {
        const dx = u.x - (u.target % w);
        const dy = u.y - ((u.target / w) | 0);
        if (dx * dx + dy * dy <= 9) {
          r.landArrived++;
          this.watches.push({ owner: u.owner, tile: u.target, due: state.tick + WON_AFTER_TICKS });
        } else r.landSunk++;
      }
    }
    this.alive.clear();
    for (const [id, u] of now) this.alive.set(id, { ...u, path: [] });
    for (let i = this.watches.length - 1; i >= 0; i--) {
      const wt = this.watches[i];
      if (wt.due > state.tick) continue;
      if (state.map.owner[wt.tile] === wt.owner) this.rowsBy.get(wt.owner)!.landWon++;
      this.watches.splice(i, 1);
    }
  }

  /** Every 10 s. */
  sample(): void {
    const state = this.state;
    const w = state.map.width;
    const minute = this.minute();
    for (const r of this.rowsBy.values()) {
      const p = state.players[r.id];
      r.alive = p.alive;
      if (!p.alive) continue;
      if (!r.coastal && coastCount(state, r.id) > 0) r.coastal = true;
      let ports = 0;
      const portTiles: number[] = [];
      for (const b of buildingsOf(state, r.id, 'port')) if (b.owner === r.id && b.buildLeft <= 0) (ports++, portTiles.push(b.tile));
      if (ports > r.ports) r.ports = ports;
      if (ports > 0 && r.portMinute < 0) r.portMinute = minute;
      let f = 0;
      for (const b of buildingsOf(state, r.id, 'factory')) if (b.owner === r.id && b.buildLeft <= 0) f++;
      if (f > r.factories) r.factories = f;
      let o = 0;
      for (const b of buildingsOf(state, r.id, 'oilWell')) if (b.owner === r.id && b.buildLeft <= 0) o++;
      if (o > r.oilWells) r.oilWells = o;
      if (r.mechMinute < 0 && p.techs.includes('mechanization')) r.mechMinute = minute;
      if (r.navMinute < 0 && p.techs.includes('navigation')) r.navMinute = minute;
      const foes: number[] = [];
      for (const q of state.players) if (q.id && q.id !== r.id && q.alive && atWar(state, r.id, q.id)) foes.push(q.id);
      let front: number[] | null = null;
      for (const u of state.units) {
        if (u.owner !== r.id || u.hp <= 0) continue;
        if (u.type === 'tankDivision' && foes.length) {
          r.divWar++;
          if (u.state !== 0) {
            r.divActive++;
            continue;
          }
          if ((u.mode ?? 'hold') === 'hold') r.divHold++;
          if (!front) {
            front = [];
            for (const q of foes) for (const t of frontTiles(state, r.id, q, 200)) front.push(t);
          }
          if (!front.length) r.divNoLand++;
          let best = Infinity;
          for (const t of front) {
            const dx = (t % w) - u.x;
            const dy = ((t / w) | 0) - u.y;
            best = Math.min(best, dx * dx + dy * dy);
          }
          if (best > FAR_TILES * FAR_TILES) {
            r.divFar++;
            const why = `${r.personality === 'turtle' ? 'turtle' : 'other'} ${u.mode ?? 'hold'}${front.length ? '' : ' noLandFoe'}${(u.retryTick ?? 0) > state.tick ? ' waiting' : ''}${u.detour !== undefined && u.detour > state.tick ? ' detour' : ''}`;
            r.farWhy[why] = (r.farWhy[why] ?? 0) + 1;
          }
        } else if (u.type === 'transport' && u.targetOwner > 0) {
          r.transAtSea++;
          if (state.units.some((e) => e.type === 'warship' && e.owner === r.id && e.hp > 0 && e.state === 4 && e.station === u.id)) r.transEscorted++;
        } else if (u.type === 'warship' && foes.length) {
          r.shipWar++;
          if (u.state >= 2) r.shipBusy++;
        }
      }
      if (portTiles.length) {
        let threat = false;
        let answer = false;
        for (const e of state.units) {
          if (e.type !== 'warship' || e.hp <= 0 || e.owner === r.id || !atWar(state, r.id, e.owner)) continue;
          if (!portTiles.some((t) => (t % w - e.x) ** 2 + (((t / w) | 0) - e.y) ** 2 <= THREAT_TILES * THREAT_TILES)) continue;
          threat = true;
          for (const m of state.units) {
            if (m.type === 'warship' && m.owner === r.id && m.hp > 0 && (m.x - e.x) ** 2 + (m.y - e.y) ** 2 <= RESPOND_TILES * RESPOND_TILES) answer = true;
          }
          if (answer) break;
        }
        let seaThreat = false;
        let seaAnswer = false;
        for (const e of state.units) {
          if (e.type !== 'warship' || e.hp <= 0 || e.owner === r.id || !atWar(state, r.id, e.owner)) continue;
          const et = Math.round(e.y) * w + Math.round(e.x);
          if (!portTiles.some((t) => (t % w - e.x) ** 2 + (((t / w) | 0) - e.y) ** 2 <= THREAT_TILES * THREAT_TILES && sameWater(state.map, t, et))) continue;
          seaThreat = true;
          if (state.units.some((m) => m.type === 'warship' && m.owner === r.id && m.hp > 0 && (m.x - e.x) ** 2 + (m.y - e.y) ** 2 <= RESPOND_TILES * RESPOND_TILES)) {
            seaAnswer = true;
            break;
          }
        }
        let surfThreat = false;
        let surfAnswer = false;
        for (const e of state.units) {
          if (e.type !== 'warship' || e.hp <= 0 || e.owner === r.id || e.variant === 'submarine' || !atWar(state, r.id, e.owner)) continue;
          const et = Math.round(e.y) * w + Math.round(e.x);
          if (!portTiles.some((t) => (t % w - e.x) ** 2 + (((t / w) | 0) - e.y) ** 2 <= THREAT_TILES * THREAT_TILES && sameWater(state.map, t, et))) continue;
          surfThreat = true;
          if (state.units.some((m) => m.type === 'warship' && m.owner === r.id && m.hp > 0 && m.variant !== 'submarine' && (m.x - e.x) ** 2 + (m.y - e.y) ** 2 <= RESPOND_TILES * RESPOND_TILES)) {
            surfAnswer = true;
            break;
          }
        }
        if (surfThreat) {
          r.threatSurf = (r.threatSurf ?? 0) + 1;
          if (surfAnswer) r.answeredSurf = (r.answeredSurf ?? 0) + 1;
        }
        if (seaThreat) {
          r.threatSea = (r.threatSea ?? 0) + 1;
          if (seaAnswer) r.answeredSea = (r.answeredSea ?? 0) + 1;
        }
        if (threat) {
          r.threatened++;
          if (answer) r.answered++;
          const job = this.intruderJob(r.id, portTiles);
          r.threatJob![job] = (r.threatJob![job] ?? 0) + 1;
          if (!answer) {
            const why = this.threatWhy(r.id, portTiles);
            r.threatWhy![why] = (r.threatWhy![why] ?? 0) + 1;
          }
        }
      }
    }
  }

  /** A warship sank: counts for the nations whose home waters it sank in (theirs: a loss; an enemy's: a kill). */
  private homeSinking(u: Unit): void {
    const state = this.state;
    const w = state.map.width;
    const at = Math.round(u.y) * w + Math.round(u.x);
    const r2 = HOME_TILES * HOME_TILES;
    for (const r of this.rowsBy.values()) {
      if (r.id !== u.owner && !atWar(state, r.id, u.owner)) continue;
      let near = false;
      for (const b of buildingsOf(state, r.id, 'port')) {
        if (b.owner !== r.id || b.buildLeft > 0) continue;
        if ((b.tile % w - u.x) ** 2 + (((b.tile / w) | 0) - u.y) ** 2 <= r2 && sameWater(state.map, b.tile, at)) {
          near = true;
          break;
        }
      }
      if (!near) continue;
      if (r.id === u.owner) r.homeLost = (r.homeLost ?? 0) + 1;
      else r.homeKills = (r.homeKills ?? 0) + 1;
    }
  }

  /** The hostile warship nearest one of the ports (within THREAT_TILES), surface ships first (as aiHomeDefence). */
  private nearestIntruder(id: number, portTiles: readonly number[], subs: boolean): Unit | null {
    const state = this.state;
    const w = state.map.width;
    let best: Unit | null = null;
    let bestD = THREAT_TILES * THREAT_TILES;
    for (const e of state.units) {
      if (e.type !== 'warship' || e.hp <= 0 || e.owner === id || !atWar(state, id, e.owner)) continue;
      if ((e.variant === 'submarine') !== subs) continue;
      for (const t of portTiles) {
        const d = (t % w - e.x) ** 2 + (((t / w) | 0) - e.y) ** 2;
        if (d <= bestD) {
          bestD = d;
          best = e;
        }
      }
    }
    return best;
  }

  /** What the intruder nearest a port does: its variant, stance and state (0 patrol, 1 ordered, 2 chase, 3 station, 4 escort). */
  private intruderJob(id: number, portTiles: readonly number[]): string {
    const e = this.nearestIntruder(id, portTiles, false) ?? this.nearestIntruder(id, portTiles, true);
    if (!e) return '?';
    return `${e.variant ?? 'warship'} ${warshipStance(e)}/${e.state}`;
  }

  /**
   * Why a threat sample went unanswered, for the intruder nearest a port: sub only (only submarines there), no
   * Navigation, no warship, none on its sea, only subs / carriers there, all of them mending, none within
   * NAVY_HUNT_DETECT (far: by the nearest one's stance), within it but weaker (our surface strength in reach below
   * theirs within oddsRadius of it), hunting on the way (a 'hunt' ship in reach, not yet within RESPOND_TILES), or
   * in reach and strong enough but on another job (by stance and state).
   */
  private threatWhy(id: number, portTiles: readonly number[]): string {
    const state = this.state;
    const p = state.players[id];
    const th = this.nearestIntruder(id, portTiles, false);
    if (!th) {
      const sub = this.nearestIntruder(id, portTiles, true)!;
      const st = Math.round(sub.y) * state.map.width + Math.round(sub.x);
      const dd = state.units.some((u) => u.type === 'warship' && u.owner === id && u.hp > 0 && u.variant === 'destroyer' && sameWater(state.map, Math.round(u.y) * state.map.width + Math.round(u.x), st));
      return `sub intruders only${dd ? ' (destroyer on its sea)' : ''}`;
    }
    if (!hasTech(p, 'navigation')) return 'no Navigation';
    const mine = state.units.filter((u) => u.type === 'warship' && u.owner === id && u.hp > 0);
    if (!mine.length) return 'no warship';
    const w = state.map.width;
    const at = Math.round(th.y) * w + Math.round(th.x);
    const tileOf = (u: Unit): number => Math.round(u.y) * w + Math.round(u.x);
    const sea = mine.filter((u) => sameWater(state.map, tileOf(u), at));
    if (!sea.length) {
      // The intruder is near one of our Ports in a straight line, but is that Port on its sea at all?
      const r2 = THREAT_TILES * THREAT_TILES;
      const onSea = portTiles.some((t) => (t % w - th.x) ** 2 + (((t / w) | 0) - th.y) ** 2 <= r2 && sameWater(state.map, t, at));
      if (!onSea) return 'no port of ours on its sea (across land)';
      const portsOnSea = state.players[id] && portTiles.filter((t) => sameWater(state.map, t, at)).length;
      return `none on its sea (${portsOnSea} of ${portTiles.length} ports there)`;
    }
    const fit = sea.filter((u) => u.variant !== 'submarine' && u.variant !== 'carrier');
    if (!fit.length) return 'only subs / carriers on its sea';
    const whole = fit.filter((u) => !aiNeedsRepair(state, u));
    if (!whole.length) return 'all mending';
    const d2 = (u: Unit): number => (u.x - th.x) ** 2 + (u.y - th.y) ** 2;
    whole.sort((a, b) => d2(a) - d2(b));
    const near = whole.filter((u) => d2(u) <= NAVY_HUNT_DETECT * NAVY_HUNT_DETECT);
    const tag = (u: Unit): string => `${warshipStance(u)}/${u.state}`;
    if (!near.length) {
      const d = Math.sqrt(d2(whole[0]));
      return `far (${tag(whole[0])}, ${d <= 480 ? '<=480' : d <= 800 ? '<=800' : '>800'})`;
    }
    const power = (u: Unit): number => u.hp * navalDamageMul(u, th);
    let foes = 0;
    for (const e of state.units) {
      if (e.type !== 'warship' || e.hp <= 0 || e.owner === id || e.variant === 'submarine' || !atWar(state, id, e.owner)) continue;
      if ((e.x - th.x) ** 2 + (e.y - th.y) ** 2 <= NAVY_REACH.oddsRadius * NAVY_REACH.oddsRadius) foes += power(e);
    }
    let ours = 0;
    for (const u of near) ours += power(u);
    if (ours < foes) return `weaker (${near.length} in reach)`;
    if (near.some((u) => warshipStance(u) === 'hunt')) return 'hunting, on the way';
    return `in reach, other job (${tag(near[0])})`;
  }

  rows(): ForceRow[] {
    return [...this.rowsBy.values()];
  }
}

/** Sum of the rows (all nations of all games), and per-game means. */
export function forcesReport(rows: ForceRow[], games: number): string[] {
  const out: string[] = [];
  const g = Math.max(1, games);
  const sum = (f: (r: ForceRow) => number, rs = rows): number => rs.reduce((a, r) => a + f(r), 0);
  const pct = (a: number, b: number): string => (b > 0 ? `${Math.round((100 * a) / b)}%` : '-');
  const f1 = (v: number): string => (Math.round(v * 10) / 10).toFixed(1);
  const coastal = rows.filter((r) => r.coastal);
  out.push(`\nForces (AI nations, ${rows.length} over ${games} games; ${coastal.length} coastal):`);
  out.push(`  Tank divisions per game: built ${f1(sum((r) => r.divBuilt) / g)}, spearheads ${f1(sum((r) => r.divSent) / g)}, lost ${f1(sum((r) => r.divLost) / g)}; nations with Mechanization ${rows.filter((r) => r.mechMinute >= 0).length}, of them with a division ${rows.filter((r) => r.mechMinute >= 0 && r.divBuilt > 0).length}, with a factory ${rows.filter((r) => r.mechMinute >= 0 && r.factories > 0).length}, with an oil well ${rows.filter((r) => r.mechMinute >= 0 && r.oilWells > 0).length}`);
  out.push(`  Divisions at war (10 s samples): ${sum((r) => r.divWar)}, active (driving / spearheading) ${pct(sum((r) => r.divActive), sum((r) => r.divWar))}, holding far (> ${FAR_TILES} tiles from a foe) ${pct(sum((r) => r.divFar), sum((r) => r.divWar))}, in hold mode ${pct(sum((r) => r.divHold), sum((r) => r.divWar))}, no land border with a foe ${pct(sum((r) => r.divNoLand), sum((r) => r.divWar))}`);
  out.push(`  Ports: coastal nations with a port ${coastal.filter((r) => r.ports > 0).length} of ${coastal.length} (median first port minute ${f1(median(coastal.filter((r) => r.portMinute >= 0).map((r) => r.portMinute)))}), mean most ports ${f1(sum((r) => r.ports, coastal) / Math.max(1, coastal.length))}; with Navigation ${coastal.filter((r) => r.navMinute >= 0).length}`);
  out.push(`  Warships per game: built ${f1(sum((r) => r.shipsBuilt) / g)}, engaged ${f1(sum((r) => r.shipsEngaged) / g)} (${pct(sum((r) => r.shipsEngaged), sum((r) => r.shipsBuilt))}), sunk ${f1(sum((r) => r.shipsSunk) / g)}; coastal nations with a warship ${coastal.filter((r) => r.shipsBuilt > 0).length} of ${coastal.length}`);
  out.push(`  Ship samples at war ${sum((r) => r.shipWar)}, busy (station / chase / escort) ${pct(sum((r) => r.shipBusy), sum((r) => r.shipWar))}; enemy fleet near our ports ${sum((r) => r.threatened)} samples, answered ${pct(sum((r) => r.answered), sum((r) => r.threatened))}`);
  out.push(`  Landings per game: tried ${f1(sum((r) => r.landTried) / g)} at nations + ${f1(sum((r) => r.landTriedNeutral) / g)} neutral, arrived ${f1(sum((r) => r.landArrived) / g)}, held after 60 s ${f1(sum((r) => r.landWon) / g)} (${pct(sum((r) => r.landWon), sum((r) => r.landTried))} of tried), sunk ${f1(sum((r) => r.landSunk) / g)}; invasion transports escorted ${pct(sum((r) => r.transEscorted), sum((r) => r.transAtSea))} of ${sum((r) => r.transAtSea)} samples at sea`);
  const tw: Record<string, number> = {};
  const tj: Record<string, number> = {};
  for (const r of rows) {
    for (const [k, v] of Object.entries(r.threatWhy ?? {})) tw[k] = (tw[k] ?? 0) + v;
    for (const [k, v] of Object.entries(r.threatJob ?? {})) tj[k] = (tj[k] ?? 0) + v;
  }
  const unans = sum((r) => r.threatened - r.answered);
  out.push(`  Enemy fleet near our ports on their sea (not across land) ${sum((r) => r.threatSea ?? 0)} samples, answered ${pct(sum((r) => r.answeredSea ?? 0), sum((r) => r.threatSea ?? 0))}`);
  out.push(`  Surface enemy fleet near our ports on their sea ${sum((r) => r.threatSurf ?? 0)} samples, answered by a surface ship ${pct(sum((r) => r.answeredSurf ?? 0), sum((r) => r.threatSurf ?? 0))}; sunk within ${HOME_TILES} tiles of our ports per game: enemy warships ${f1(sum((r) => r.homeKills ?? 0) / g)}, ours ${f1(sum((r) => r.homeLost ?? 0) / g)}`);
  out.push(`  Unanswered enemy fleet samples (${unans}), why: ${Object.entries(tw).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${k} ${pct(v, unans)}`).join(', ')}`);
  out.push(`  Intruder nearest our port, doing: ${Object.entries(tj).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k} ${pct(v, sum((r) => r.threatened))}`).join(', ')}`);
  const why: Record<string, number> = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.farWhy ?? {})) why[k] = (why[k] ?? 0) + v;
  const farAll = sum((r) => r.divFar);
  out.push(`  Holding far, why: ${Object.entries(why).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k} ${pct(v, farAll)}`).join(', ')}`);
  const pers = [...new Set(rows.map((r) => r.personality))].sort();
  out.push('  per personality (per nation): n  divBuilt divSent shipsBuilt engaged ports(coastal) landTried landWon');
  for (const k of pers) {
    const rs = rows.filter((r) => r.personality === k);
    const n = Math.max(1, rs.length);
    const cs = rs.filter((r) => r.coastal);
    out.push(`    ${k.padEnd(9)} ${String(rs.length).padStart(3)} ${f1(sum((r) => r.divBuilt, rs) / n).padStart(8)} ${f1(sum((r) => r.divSent, rs) / n).padStart(7)} ${f1(sum((r) => r.shipsBuilt, rs) / n).padStart(10)} ${f1(sum((r) => r.shipsEngaged, rs) / n).padStart(7)} ${f1(sum((r) => r.ports, cs) / Math.max(1, cs.length)).padStart(13)} ${f1(sum((r) => r.landTried, rs) / n).padStart(9)} ${f1(sum((r) => r.landWon, rs) / n).padStart(7)}`);
  }
  return out;
}

function median(v: number[]): number {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return s[s.length >> 1];
}
