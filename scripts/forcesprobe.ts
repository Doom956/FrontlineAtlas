// Forces probe for scripts/batch.ts: per AI nation, how it builds and uses tank divisions, warships, ports and
// landings (read-only; never changes a value of the game). One probe per game: beforeTick / afterTick around every
// tick, sample() every 10 s, rows() at the end. Counts AI nations only (no humans, no tribes).
import { buildingsOf } from '../src/sim/buildings';
import { frontTiles } from '../src/sim/combat';
import { atWar } from '../src/sim/naval2';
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
        shipsBuilt: 0, shipsEngaged: 0, shipsSunk: 0, shipWar: 0, shipBusy: 0, threatened: 0, answered: 0,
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
        if (threat) {
          r.threatened++;
          if (answer) r.answered++;
        }
      }
    }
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
