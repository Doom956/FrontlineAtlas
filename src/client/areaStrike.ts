// Area mode for salvos (the planning half, client only): which tiles of a marked circle each bomb or missile of a salvo
// goes to, and what it costs. Confirm sends the plan as the existing per-tile actions (one bomb / launchMissile with
// count 1 per target tile), so the sim and multiplayer have no new action.
//   - areaCandidates: enemy tiles in the circle, scored (buildings by value, then the front, then other enemy land)
//   - pickSpread (pure): the best targets, spread so the blasts do not stack, relaxing the spacing when short
//   - buildAreaPlan: validates each pick with the same check as a normal click (strikeTarget) and adds the cost
//   - areaActions: the actions Confirm sends
import { ATOM_RADIUS, BUILDINGS, ROCKET_RADIUS } from '../sim/config';
import { areAllied } from '../sim/diplomacy';
import { buildingAt } from '../sim/buildings';
import { forEachInRadius } from '../sim/grid';
import { unitCost } from '../sim/units';
import type { Action, BuildingType, GameState, Player } from '../sim/types';
import { areaCentre, areaMaxRadius, areaShown, type AreaMark } from './areaMark';
import { activeFog } from './fog/fogView';
import { bomberRadiusOf, previewStrike } from './airSim';
import { salvoKindOf, salvoOf, strikeOfMode, strikeTarget } from './strikes';
import { salvoLabel, type SalvoKind } from './salvoPrefs';
import type { TargetMode, UiState } from './uiState';

/** Most strikes one Confirm sends (the sim's salvo cap, STRIKE.maxSalvo). */
export const AREA_MAX_STRIKES = 64;

/** A tile that could be hit and how much it is worth hitting (higher first). */
export interface AreaCand {
  tile: number;
  score: number;
  /** distance from the circle centre (tiles): the tie-break, nearer first */
  dist: number;
}

export interface AreaPlan {
  kind: SalvoKind;
  /** target tiles, best first (one bomb or missile each) */
  targets: number[];
  /** how many the salvo size asks for (All = every one ready) */
  want: number;
  /** how many will be sent (= targets.length) */
  count: number;
  /** what the missiles cost together (bombs cost nothing extra) */
  gold: number;
  iron: number;
  oil: number;
  /** blast radius of one strike (tiles) */
  blast: number;
  /** targets with a SAM / flak warning on the route */
  covered: number;
  /** a line for the bar: "Only 3 targets in the area: sending 3", or why nothing can be sent ('' = a full salvo) */
  note: string;
  /** '' = can be sent; else why not */
  reason: string;
}

/** The salvo kind and the strike mode an area plan is for, or null (not a bomb / missile aim). */
export function areaKindOf(m: TargetMode): SalvoKind | null {
  return salvoKindOf(strikeOfMode(m));
}

/** Is Area mode in force: aiming a bomb / missile, Area switched on for it and a salvo bigger than x1? */
export function areaActive(ui: Pick<UiState, 'mode' | 'salvo' | 'areaOn'>): boolean {
  const kind = areaKindOf(ui.mode);
  return kind !== null && ui.areaOn?.[kind] === true && salvoOf(ui, kind) !== 1;
}

/** Can Area be offered for this salvo kind right now (a salvo bigger than x1)? */
export function areaAvailable(ui: Pick<UiState, 'salvo'>, kind: SalvoKind): boolean {
  return salvoOf(ui, kind) !== 1;
}

// ------------------------------------------------------------------------------------------------ picking (pure)

function d2(w: number, a: number, b: number): number {
  return Math.hypot((a % w) - (b % w), Math.floor(a / w) - Math.floor(b / w));
}

/** Candidates best first: score high to low, then nearer the centre, then lower tile index. */
export function sortCands(c: AreaCand[]): AreaCand[] {
  return c.sort((a, b) => b.score - a.score || a.dist - b.dist || a.tile - b.tile);
}

/**
 * The first `n` candidates (already sorted best first) that pass `ok`, spread: a pass takes only tiles at least
 * `spacing` tiles from every pick; short of `n`, the spacing is halved, then dropped (any other tile). Picks come back
 * in the order taken (the first pass's, best first, then the later ones).
 */
export function pickSpread(cands: readonly AreaCand[], n: number, spacing: number, w: number, ok: (tile: number) => boolean = () => true): number[] {
  const picks: number[] = [];
  const taken = new Set<number>();
  const verdict = new Map<number, boolean>();
  const pass = (gap: number): void => {
    for (const c of cands) {
      if (picks.length >= n) return;
      if (taken.has(c.tile)) continue;
      if (gap > 0 && picks.some((p) => d2(w, p, c.tile) < gap)) continue;
      let v = verdict.get(c.tile);
      if (v === undefined) {
        v = ok(c.tile);
        verdict.set(c.tile, v);
      }
      if (!v) continue;
      taken.add(c.tile);
      picks.push(c.tile);
    }
  };
  for (const gap of [spacing, spacing / 2, 0]) {
    if (picks.length >= n) break;
    pass(gap);
  }
  return picks;
}

// ------------------------------------------------------------------------------------------------ candidates

/** Worth of an enemy building as a target (above any plain land tile): its price, plus a little per level. */
export function buildingScore(type: BuildingType, level: number): number {
  const info = BUILDINGS[type];
  return 1000 + info.cost + info.iron * 2 + 50 * level;
}

/** Land next to your own land (the front) is worth more than land behind it. */
const FRONT_SCORE = 200;
const BORDER_SCORE = 20;

/**
 * Enemy tiles inside the circle (centre tile, radius in tiles), scored: buildings by value (what you know of them
 * under fog), then front tiles (touching your land), then other borders, then the rest. Never your own or an ally's
 * land, never unowned land.
 */
export function areaCandidates(state: GameState, me: number, centre: number, r: number): AreaCand[] {
  const map = state.map;
  const w = map.width;
  const fog = activeFog(state);
  const out: AreaCand[] = [];
  const ownerAt = (i: number): number => (fog ? fog.knownOwner(state, i) : map.owner[i]);
  forEachInRadius(map, centre, r, (i, d) => {
    const o = ownerAt(i);
    if (o <= 0 || o === me || !state.players[o]?.alive || areAllied(state, me, o)) return;
    let score = 1;
    const b = fog ? fog.buildingAt(state, i) : (() => { const x = map.building[i] ? buildingAt(state, i) : undefined; return x ? { type: x.type, owner: x.owner, level: x.level } : null; })();
    if (b && b.owner > 0 && b.owner !== me && !areAllied(state, me, b.owner)) score = buildingScore(b.type, b.level);
    else {
      const x = i % w;
      const y = (i - x) / w;
      let front = false;
      let border = false;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < map.height - 1 ? i + w : -1]) {
        if (j < 0) continue;
        const q = ownerAt(j);
        if (q === me) front = true;
        else if (q !== o) border = true;
      }
      score = front ? FRONT_SCORE : border ? BORDER_SCORE : 1;
    }
    out.push({ tile: i, score, dist: Math.hypot((i % w) - (centre % w), Math.floor(i / w) - Math.floor(centre / w)) || d });
  });
  return sortCands(out);
}

// ------------------------------------------------------------------------------------------------ the plan

const EMPTY = (kind: SalvoKind, want: number, blast: number, reason: string): AreaPlan => ({ kind, targets: [], want, count: 0, gold: 0, iron: 0, oil: 0, blast, covered: 0, note: reason, reason });

/** The ui with this strike's salvo size forced to x1: strikeTarget then checks one launcher at one tile. */
function singleUi(ui: UiState, m: TargetMode): UiState {
  const kind = areaKindOf(m);
  return kind ? { ...ui, salvo: { ...ui.salvo, [kind]: 1 } } : ui;
}

/** Blast radius of one strike of this kind (tiles). */
export function areaBlastOf(state: GameState, pid: number, kind: SalvoKind): number {
  return kind === 'rocket' ? ROCKET_RADIUS : kind === 'atomBomb' ? ATOM_RADIUS : bomberRadiusOf(state, pid);
}

/** The widest circle for a strike of this kind (blast radius x 4, at most 30 tiles). */
export function areaMaxFor(state: GameState, pid: number, kind: SalvoKind): number {
  return areaMaxRadius(areaBlastOf(state, pid, kind));
}

/** What Confirm would send for this circle: the targets, their cost and the line for the bar. */
export function buildAreaPlan(state: GameState, me: Player, ui: UiState, mark: AreaMark, maxStrikes: number = AREA_MAX_STRIKES): AreaPlan {
  const m = ui.mode;
  const kind = areaKindOf(m);
  if (!kind || !areaShown(mark) || mark.r <= 0) return EMPTY(kind ?? 'bomb', 0, 0, 'Mark a circle on the map');
  const one = singleUi(ui, m);
  const fixed = m.kind === 'bomb' ? m.airfield : m.kind === 'missile' ? m.silo : -1;
  const w = state.map.width;
  const centre = areaCentre(mark, w);
  const size = salvoOf(ui, kind);
  // how many are ready (All) and the most this salvo may send
  const cands = areaCandidates(state, me.id, centre, mark.r);
  const launchersAt = (tile: number): number => Math.max(0, previewStrike(state, me.id, kind, tile, 0, fixed).pv.launchers);
  // bombers depend on reach, so "All" is the most any likely target has in reach (not just the centre); missiles have no range
  let ready = launchersAt(centre);
  if (kind === 'bomb') for (const c of cands.slice(0, 40)) ready = Math.max(ready, launchersAt(c.tile));
  const want = Math.min(maxStrikes, size === 0 ? ready : size);
  const atom = kind === 'atomBomb';
  const checked = new Map<number, ReturnType<typeof strikeTarget>>();
  const check = (tile: number) => {
    let t = checked.get(tile);
    if (!t) {
      t = strikeTarget(state, me, one, m, tile);
      checked.set(tile, t);
    }
    return t;
  };
  // an atom bomb hits everything within its radius, so none may reach your own land or buildings
  const ok = (tile: number): boolean => {
    const t = check(tile);
    return t.ok && !t.blind && (!atom || (t.ownTiles === 0 && t.ownBuildings === 0));
  };
  let blast = 0;
  for (const c of cands.slice(0, 40)) {
    const t = check(c.tile);
    if (t.radius > 0) {
      blast = t.radius;
      break;
    }
  }
  if (blast <= 0) blast = check(centre).radius;
  const first = want > 0 ? pickSpread(cands, want, Math.max(1, blast), w, ok) : [];
  if (!first.length) {
    // say why: the click's own reason at the centre, else nothing there
    const why = !cands.length ? 'No enemy land in the circle' : check(cands[0].tile).reason || 'Nothing in the circle can be hit';
    return EMPTY(kind, want, blast, want === 0 ? 'None ready to fire' : why);
  }
  // the launchers at hand limit the salvo (bombers in reach, silos loaded, missiles paid for)
  let targets: number[];
  if (kind === 'bomb') {
    // each target has its own bombers in reach: take the most constrained first, so no strike is promised that the sim refuses
    const lf = first.map((tile) => ({ tile, l: launchersAt(tile) }));
    const keep = new Set<number>();
    for (const x of [...lf].sort((a, b) => a.l - b.l)) if (x.l > keep.size) keep.add(x.tile);
    targets = first.filter((t) => keep.has(t));
  } else {
    const cap = launchersAt(first[0]);
    targets = first.slice(0, Math.min(first.length, cap > 0 ? cap : first.length));
  }
  const count = targets.length;
  if (!count) return EMPTY(kind, want, blast, 'None ready to fire');
  const c = kind === 'bomb' ? { gold: 0, iron: 0, oil: 0 } : unitCost(state, me.id, kind);
  let covered = 0;
  for (const t of targets) if (check(t).covered) covered++;
  let note = '';
  if (first.length < want) note = `Only ${first.length} target${first.length === 1 ? '' : 's'} in the area: sending ${count}`;
  else if (count < want) note = `Only ${count} ready: sending ${count}`;
  return { kind, targets, want, count, gold: c.gold * count, iron: c.iron * count, oil: c.oil * count, blast, covered, note, reason: '' };
}

/** The per-tile actions Confirm sends: one bomb / launchMissile (count 1, from the nearest ready site) per target tile. */
export function areaActions(m: TargetMode, plan: AreaPlan): Action[] {
  const fixed = m.kind === 'bomb' ? m.airfield : m.kind === 'missile' ? m.silo : -1;
  return plan.targets.map((tile): Action => (plan.kind === 'bomb' ? { type: 'bomb', airfield: fixed, tile, count: 1 } : { type: 'launchMissile', silo: fixed, kind: plan.kind, tile, count: 1 }));
}

/** "6 strikes, 1,200 gold, 90 oil" (iron only when a strike takes it); bombers cost nothing more. */
export function areaCostText(plan: AreaPlan): string {
  const n = plan.count;
  const head = `${n} strike${n === 1 ? '' : 's'}`;
  if (plan.kind === 'bomb') return `${head}, 0 gold, 0 oil (bombers are already paid for)`;
  const f = (v: number): string => v.toLocaleString('en-US');
  return `${head}, ${f(plan.gold)} gold${plan.iron > 0 ? `, ${f(plan.iron)} iron` : ''}, ${f(plan.oil)} oil`;
}

/** The chip's line while Area aims ("Bombing run x3, Area: mark a circle on the map"). */
export function areaInstruction(ui: Pick<UiState, 'mode' | 'salvo'>): string {
  const kind = areaKindOf(ui.mode);
  if (!kind) return '';
  const name = kind === 'bomb' ? 'Bombing run' : kind === 'rocket' ? 'Rocket' : 'Atom bomb';
  return `${name} ${salvoLabel(salvoOf(ui, kind))}, Area: mark a circle on enemy land.`;
}
