// Area mode for salvos (src/client/areaMark.ts, areaStrike.ts): the marking state machine (drag and tap-tap), the
// radius clamp, which tiles get picked and in what order, ally / own exclusion, the fewer-targets case and the
// per-tile actions Confirm sends (applied to the sim, which has no new action).
import { describe, expect, it } from 'vitest';
import { applyAction } from '../src/sim/actions';
import { markBuildingsChanged } from '../src/sim/buildings';
import { newId } from '../src/sim/state';
import type { Building, BuildingType, GameState } from '../src/sim/types';
import { AREA_MAX_TILES, areaClampTo, areaMaxRadius, areaStep, IDLE_MARK, type AreaMark } from '../src/client/areaMark';
import { areaActions, areaActive, areaCandidates, areaCostText, buildAreaPlan, pickSpread, type AreaCand } from '../src/client/areaStrike';
import { defaultUiState } from '../src/client/uiState';
import { modeFor } from '../src/client/strikes';
import { claimRect, makeFlatGame } from './helpers';

const W = 100;
const at = (x: number, y: number): number => y * W + x;
const step = (m: AreaMark, ev: Parameters<typeof areaStep>[1], maxR = 20): AreaMark => areaStep(m, ev, W, maxR);

describe('area marking state machine', () => {
  it('press, drag, release: idle -> drag -> preview with the radius from the centre', () => {
    let m: AreaMark = IDLE_MARK;
    m = step(m, { t: 'drag', from: at(10, 10), to: at(13, 14) });
    expect(m).toMatchObject({ phase: 'drag', cx: 10, cy: 10, r: 5, clamped: false });
    m = step(m, { t: 'drag', from: at(10, 10), to: at(10, 16) });
    expect(m).toMatchObject({ phase: 'drag', r: 6 });
    m = step(m, { t: 'up', tile: at(10, 16), dragged: true });
    expect(m).toMatchObject({ phase: 'preview', cx: 10, cy: 10, r: 6 });
  });

  it('tap the centre, then tap the edge; the radius follows the pointer in between', () => {
    let m: AreaMark = IDLE_MARK;
    m = step(m, { t: 'up', tile: at(30, 30), dragged: false });
    expect(m).toMatchObject({ phase: 'edge', cx: 30, cy: 30, r: 0 });
    m = step(m, { t: 'hover', tile: at(34, 33) });
    expect(m).toMatchObject({ phase: 'edge', r: 5 });
    m = step(m, { t: 'up', tile: at(30, 38), dragged: false });
    expect(m).toMatchObject({ phase: 'preview', cx: 30, cy: 30, r: 8 });
  });

  it('a tap on the centre itself is not an edge; a drag that stays on the centre is dropped', () => {
    let m = step(IDLE_MARK, { t: 'up', tile: at(5, 5), dragged: false });
    m = step(m, { t: 'up', tile: at(5, 5), dragged: false });
    expect(m.phase).toBe('edge');
    let d = step(IDLE_MARK, { t: 'drag', from: at(5, 5), to: at(5, 5) });
    d = step(d, { t: 'up', tile: at(5, 5), dragged: true });
    expect(d).toEqual(IDLE_MARK);
  });

  it('a tap in preview starts a new circle; hover is ignored outside the edge phase', () => {
    const p: AreaMark = { phase: 'preview', cx: 10, cy: 10, r: 6, clamped: false };
    expect(step(p, { t: 'hover', tile: at(50, 50) })).toBe(p);
    expect(step(p, { t: 'up', tile: at(40, 40), dragged: false })).toMatchObject({ phase: 'edge', cx: 40, cy: 40 });
  });

  it('clamps the radius and says so (drag and tap-tap alike)', () => {
    const d = step(IDLE_MARK, { t: 'drag', from: at(10, 10), to: at(60, 10) }, 20);
    expect(d).toMatchObject({ phase: 'drag', r: 20, clamped: true });
    const e = step(step(IDLE_MARK, { t: 'up', tile: at(10, 10), dragged: false }, 20), { t: 'up', tile: at(90, 10), dragged: false }, 20);
    expect(e).toMatchObject({ phase: 'preview', r: 20, clamped: true });
    expect(areaClampTo({ phase: 'preview', cx: 1, cy: 1, r: 25, clamped: false }, 12)).toMatchObject({ r: 12, clamped: true });
  });

  it('the clamp is four blasts across, at most 30 tiles', () => {
    expect(areaMaxRadius(5)).toBe(20);
    expect(areaMaxRadius(7)).toBe(28);
    expect(areaMaxRadius(35)).toBe(AREA_MAX_TILES);
    expect(areaMaxRadius(0)).toBeGreaterThanOrEqual(2);
  });
});

describe('pickSpread', () => {
  const c = (x: number, y: number, score: number, dist = 0): AreaCand => ({ tile: at(x, y), score, dist });

  it('takes the best first and keeps blasts apart', () => {
    const cands = [c(10, 10, 100), c(11, 10, 90), c(20, 10, 80), c(30, 10, 70)];
    expect(pickSpread(cands, 3, 5, W)).toEqual([at(10, 10), at(20, 10), at(30, 10)]);
  });

  it('relaxes the spacing when the circle is short of far-apart targets, still best first', () => {
    const cands = [c(10, 10, 100), c(11, 10, 90), c(20, 10, 80)];
    expect(pickSpread(cands, 3, 6, W)).toEqual([at(10, 10), at(20, 10), at(11, 10)]);
  });

  it('gives fewer when there are fewer targets, and skips tiles the check refuses', () => {
    const cands = [c(10, 10, 100), c(20, 10, 90), c(30, 10, 80)];
    expect(pickSpread(cands, 5, 5, W)).toHaveLength(3);
    expect(pickSpread(cands, 5, 5, W, (t) => t !== at(20, 10))).toEqual([at(10, 10), at(30, 10)]);
  });
});

// ---------------------------------------------------------------------------------------------------- with a game

function game(): GameState {
  // 100 x 40: the human (1) holds x 0..39, nation 2 holds x 40..69, nation 3 (an ally of the human) x 70..99
  const s = makeFlatGame(100, 40, 3, { human: true, seed: 5 });
  claimRect(s, 1, 0, 0, 39, 39);
  claimRect(s, 2, 40, 0, 69, 39);
  claimRect(s, 3, 70, 0, 99, 39);
  s.players[1].capital = at(10, 20);
  s.players[2].capital = at(60, 20);
  s.players[3].capital = at(90, 20);
  for (const p of s.players) {
    if (p.id === 0) continue;
    p.gold = 1e6;
    p.iron = 1e5;
    p.oil = 1e5;
    p.troops = { infantry: 100000, armor: 0, artillery: 0 };
  }
  return s;
}
function addBuilding(s: GameState, type: BuildingType, owner: number, tile: number, level = 1): Building {
  const id = newId(s);
  const b: Building = { id, type, owner, tile, level, buildLeft: 0, upgradeLeft: 0, fighters: 0, bombers: 0, cooldown: 0, dropCooldown: 0, disabledUntil: 0, hp: 1, queuedLevels: 0 };
  s.buildings.set(id, b);
  s.map.building[tile] = id + 1;
  markBuildingsChanged(s);
  return b;
}

describe('area candidates', () => {
  it('buildings first by value, then the front, then other land; never own, unowned or allied land', () => {
    const s = game();
    s.alliances.push({ a: 1, b: 3, expiresTick: 1e9 });
    addBuilding(s, 'farm', 2, at(55, 20));
    addBuilding(s, 'city', 2, at(58, 25));
    addBuilding(s, 'market', 3, at(72, 20)); // an ally's building
    const cands = areaCandidates(s, 1, at(55, 20), 25);
    expect(cands[0].tile).toBe(at(58, 25)); // the City outranks the Farm
    expect(cands[1].tile).toBe(at(55, 20));
    const owners = new Set(cands.map((x) => s.map.owner[x.tile]));
    expect(owners).toEqual(new Set([2]));
    // the front (touching your land at x = 40) comes before the land behind it
    const front = cands.findIndex((x) => x.tile % W === 40);
    const back = cands.findIndex((x) => x.tile % W === 52 && x.tile !== at(55, 20));
    expect(front).toBeGreaterThan(1);
    expect(front).toBeLessThan(back);
    expect(cands.some((x) => s.map.owner[x.tile] === 1)).toBe(false);
  });

  it('a circle on your own land has no candidates', () => {
    const s = game();
    expect(areaCandidates(s, 1, at(10, 20), 8)).toHaveLength(0);
  });
});

describe('area plan and actions', () => {
  function rocketGame(silos: number): { s: GameState; ui: ReturnType<typeof defaultUiState> } {
    const s = game();
    s.players[1].techs.push('rocketry' as never);
    for (let i = 0; i < silos; i++) addBuilding(s, 'silo', 1, at(5 + i * 2, 5), 1);
    const ui = defaultUiState();
    ui.salvo = { bomb: 1, rocket: 5, atomBomb: 1 };
    ui.areaOn = { bomb: false, rocket: true, atomBomb: false };
    ui.mode = modeFor('rocket');
    return { s, ui };
  }
  const mark = (cx: number, cy: number, r: number): AreaMark => ({ phase: 'preview', cx, cy, r, clamped: false });

  it('Area is in force only for a salvo bigger than x1', () => {
    const { ui } = rocketGame(1);
    expect(areaActive(ui)).toBe(true);
    ui.salvo = { ...ui.salvo, rocket: 1 };
    expect(areaActive(ui)).toBe(false);
  });

  it('spreads x5 rockets over enemy buildings and the Confirm actions are plain per-tile launches the sim accepts', () => {
    const { s, ui } = rocketGame(5);
    for (const [x, y] of [[50, 5], [50, 15], [50, 25], [50, 35], [60, 20], [65, 30]]) addBuilding(s, 'farm', 2, at(x, y));
    const plan = buildAreaPlan(s, s.players[1], ui, mark(55, 20, 22));
    expect(plan.reason).toBe('');
    expect(plan.count).toBe(5);
    expect(new Set(plan.targets).size).toBe(5);
    for (const t of plan.targets) expect(s.map.owner[t]).toBe(2);
    expect(plan.targets.filter((t) => s.map.building[t] > 0).length).toBe(5); // buildings before bare land
    expect(areaCostText(plan)).toMatch(/^5 strikes, [\d,]+ gold, [\d,]+ iron, [\d,]+ oil$/);
    const acts = areaActions(ui.mode, plan);
    expect(acts).toHaveLength(5);
    expect(acts[0]).toMatchObject({ type: 'launchMissile', silo: -1, kind: 'rocket', count: 1 });
    expect(acts.map((a) => (a as { tile: number }).tile)).toEqual(plan.targets);
    const before = s.players[1].gold;
    for (const a of acts) expect(applyAction(s, 1, a).ok).toBe(true);
    expect(s.players[1].gold).toBeLessThan(before);
  });

  it('fewer targets than missiles: sends fewer and says so', () => {
    const { s, ui } = rocketGame(5);
    // a circle of radius 1.2 at the front holds a handful of tiles; make it exactly 2 by a 1 x 2 sliver of enemy land
    for (let x = 40; x < 100; x++) for (let y = 0; y < 40; y++) s.map.owner[at(x, y)] = 1;
    s.map.owner[at(90, 10)] = 2;
    s.map.owner[at(90, 11)] = 2;
    const plan = buildAreaPlan(s, s.players[1], ui, mark(90, 10, 1.2));
    expect(plan.count).toBe(2);
    expect(plan.note).toBe('Only 2 targets in the area: sending 2');
  });

  it('never targets an ally and says why when only allied or own land is inside', () => {
    const { s, ui } = rocketGame(3);
    s.alliances.push({ a: 1, b: 3, expiresTick: 1e9 });
    const plan = buildAreaPlan(s, s.players[1], ui, mark(85, 20, 8));
    expect(plan.count).toBe(0);
    expect(plan.reason).toBe('No enemy land in the circle');
    expect(buildAreaPlan(s, s.players[1], ui, mark(10, 20, 8)).count).toBe(0);
  });

  it('limits the salvo to the missiles loaded', () => {
    const { s, ui } = rocketGame(2);
    const plan = buildAreaPlan(s, s.players[1], ui, mark(55, 20, 20));
    expect(plan.count).toBe(2);
    expect(plan.note).toBe('Only 2 ready: sending 2');
  });

  it('maxStrikes caps the salvo (online sends at most 30)', () => {
    const { s, ui } = rocketGame(5);
    ui.salvo = { ...ui.salvo, rocket: 0 };
    const plan = buildAreaPlan(s, s.players[1], ui, mark(55, 20, 20), 2);
    expect(plan.count).toBeLessThanOrEqual(2);
  });

  it('atom bombs keep out of your own land', () => {
    const { s, ui } = rocketGame(1);
    s.players[1].techs.push('nuclearFission' as never);
    ui.mode = modeFor('atomBomb');
    ui.salvo = { ...ui.salvo, atomBomb: 3 };
    ui.areaOn = { ...ui.areaOn, atomBomb: true };
    const plan = buildAreaPlan(s, s.players[1], ui, mark(55, 20, 15));
    // the blast is 35 tiles: from x = 40..70 every target reaches your land (x < 40) or is not allowed
    expect(plan.count).toBe(0);
  });

  it('bombers: spread over the best targets from the airfields in reach', () => {
    const s = game();
    s.players[1].techs.push('flight');
    const a = addBuilding(s, 'airfield', 1, at(30, 20), 2);
    a.bombers = 4;
    for (const [x, y] of [[45, 10], [45, 30], [55, 20]]) addBuilding(s, 'farm', 2, at(x, y));
    const ui = defaultUiState();
    ui.salvo = { bomb: 3, rocket: 1, atomBomb: 1 };
    ui.areaOn = { bomb: true, rocket: false, atomBomb: false };
    ui.mode = modeFor('bomb');
    const plan = buildAreaPlan(s, s.players[1], ui, mark(50, 20, 15));
    expect(plan.count).toBe(3);
    expect(areaCostText(plan)).toMatch(/^3 strikes, 0 gold, 0 oil/);
    for (const act of areaActions(ui.mode, plan)) expect(applyAction(s, 1, act).ok).toBe(true);
    expect(s.units.filter((u) => u.type === 'bomber' && u.owner === 1)).toHaveLength(3);
  });
});

describe('area preference', () => {
  it('bombs and rockets remember Area, atom bombs start off', async () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: () => {}, clear: () => {}, key: () => null, length: 0 } as unknown as Storage;
    const { vi } = await import('vitest');
    vi.stubGlobal('localStorage', store);
    const { loadArea, saveArea } = await import('../src/client/salvoPrefs');
    expect(loadArea()).toEqual({ bomb: false, rocket: false, atomBomb: false });
    saveArea({ bomb: true, rocket: true, atomBomb: true });
    expect(loadArea()).toEqual({ bomb: true, rocket: true, atomBomb: false });
    vi.unstubAllGlobals();
  });
});
