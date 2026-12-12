// AI tank divisions and warships on big maps (src/sim/armor2.ts, naval2.ts, tanks.ts, ai.ts): routes found by the
// land flood for every division, turtles guarding the front they are attacked on, no new divisions for wars that are
// all overseas, and fleets that meet enemy warships off their ports.
import { describe, expect, it } from 'vitest';
import { applyAction } from '../src/sim/actions';
import { markBuildingsChanged } from '../src/sim/buildings';
import { AI_GUARD_GROUP, aiDivisionModes, divisionStrength } from '../src/sim/armor2';
import { AI_HOME_RECALL, AI_HOME_WATERS, aiHomeDefence, aiHomeIntruders, aiHomeThreatPort, aiNavy, aiWarshipPorts, blockadedPorts, clearNavyCache, warshipStance } from '../src/sim/naval2';
import { AI_HOME_FLEET_EXTRA, aiHomeFleetExtra, aiNavigationFirst } from '../src/sim/ai';
import { NAVY_HUNT_DETECT } from '../src/sim/config';
import { aiTankDivisions, aiWarsOverseas, spawnTankDivision } from '../src/sim/tanks';
import { computeCoastAndLand } from '../src/sim/mapgen';
import { hashState } from '../src/sim/hash';
import { tick } from '../src/sim/sim';
import { newId, setOwner } from '../src/sim/state';
import { spawnWarshipAt } from '../src/sim/units';
import { Terrain } from '../src/sim/types';
import type { Action, Attack, Building, BuildingType, Difficulty, GameState, Unit } from '../src/sim/types';
import { claimRect, makeFlatGame } from './helpers';

const at = (s: GameState, x: number, y: number): number => y * s.map.width + x;
const d2xy = (ax: number, ay: number, bx: number, by: number): number => (ax - bx) ** 2 + (ay - by) ** 2;

function addBuilding(s: GameState, type: BuildingType, owner: number, tile: number): Building {
  const id = newId(s);
  const b: Building = { id, type, owner, tile, level: 1, buildLeft: 0, upgradeLeft: 0, fighters: 0, bombers: 0, cooldown: 0, dropCooldown: 0, disabledUntil: 0, hp: 1, queuedLevels: 0 };
  s.buildings.set(id, b);
  s.map.building[tile] = id + 1;
  markBuildingsChanged(s);
  return b;
}
function asAI<T>(s: GameState, fn: () => T): T {
  s.admin!.aiFrozen = false;
  try {
    return fn();
  } finally {
    s.admin!.aiFrozen = true;
  }
}
function setup(s: GameState, difficulty: Difficulty): void {
  s.settings.difficulty = difficulty;
  s.settings.victoryLandShare = 0.99;
  s.settings.modifiers.seasonEffects = false; // spring mud would hold the divisions (seasons.test.ts covers that)
  s.admin = { aiPassive: [], godMode: [], aiFrozen: true, revealIntel: [] };
  for (const p of s.players) {
    if (p.id === 0) continue;
    p.gold = 1e6;
    p.iron = 1e5;
    p.oil = 1e5;
    p.personality = 'balanced';
    p.troops = { infantry: 60000, armor: 30000, artillery: 5000 };
  }
}

describe('AI division routes on big maps', () => {
  it('every AI division on support finds its long route by the land flood, whatever its id', () => {
    // 400 x 120: our land is a snake of 15 bands 7 tiles wide (y = 8b .. 8b + 6) with a water row between two bands,
    // open at alternate ends: a route far longer than the quick search covers. Player 2 holds the bottom row, next to
    // the last band only.
    const W = 400;
    const H = 120;
    const s = makeFlatGame(W, H, 2, { seed: 3 });
    for (let b = 0; b < 14; b++) {
      const y = 8 * b + 7;
      const gap = b % 2 === 0 ? W - 1 : 0;
      for (let x = 0; x < W; x++) if (x !== gap) s.map.terrain[at(s, x, y)] = Terrain.DeepWater;
    }
    computeCoastAndLand(s.map);
    for (let y = 0; y < 119; y++) for (let x = 0; x < W; x++) if (s.map.terrain[at(s, x, y)] !== Terrain.DeepWater) setOwner(s, at(s, x, y), 1);
    claimRect(s, 2, 0, 119, W - 1, 119);
    setup(s, 'normal');
    s.settings.victoryLandShare = 2; // player 1 holds 99% of the land here
    // Five divisions in a row: consecutive ids think on five different phases of the tick (only one of them used to
    // get a flood: the one whose id is a multiple of 5).
    const divs: Unit[] = [];
    for (let k = 0; k < 5; k++) divs.push(spawnTankDivision(s, 1, at(s, 4 + 2 * k, 3)));
    const front = at(s, W - 10, 119);
    asAI(s, () => applyAction(s, 1, { type: 'setDivisionMode', unitIds: divs.map((u) => u.id), mode: 'support', front }));
    expect(divs.every((u) => u.mode === 'support')).toBe(true);
    const drove = new Set<number>();
    for (let k = 0; k < 400 && drove.size < divs.length; k++) {
      tick(s);
      for (const u of divs) if (u.state === 1 && u.path.length > 3000) drove.add(u.id);
    }
    expect(drove.size).toBe(divs.length);
  });
});

describe('Turtle divisions guard the front they are attacked on', () => {
  /** 60 x 120: AI 1 (a turtle) x 0..29, AI 2 x 30..59; AI 2 attacks the north end, the divisions wait at the south end. */
  function turtleGame(d: Difficulty): { s: GameState; divs: Unit[] } {
    const s = makeFlatGame(60, 120, 2, { seed: 5 });
    claimRect(s, 1, 0, 0, 29, 119);
    claimRect(s, 2, 30, 0, 59, 119);
    setup(s, d);
    s.players[1].personality = 'turtle';
    const divs = [0, 1, 2, 3].map((k) => spawnTankDivision(s, 1, at(s, 4 + 2 * k, 115)));
    const r = asAI(s, () => applyAction(s, 2, { type: 'attack', tile: at(s, 29, 4), troops: { infantry: 20000, armor: 0, artillery: 0 } }));
    expect(r.reason ?? 'ok').toBe('ok');
    return { s, divs };
  }

  it('from Normal up, ready divisions far from the push drive up to hold behind it (a few at a time); Easy stays home', () => {
    for (const d of ['normal', 'easy'] as Difficulty[]) {
      const { s, divs } = turtleGame(d);
      const acts: Action[] = [];
      asAI(s, () => aiDivisionModes(s, 1, (a) => (acts.push(a), applyAction(s, 1, a))));
      const moved = divs.filter((u) => u.state === 1);
      if (d === 'easy') {
        expect(acts.some((a) => a.type === 'moveTankDivision')).toBe(false);
        expect(moved.length).toBe(0);
        continue;
      }
      expect(moved.length).toBe(AI_GUARD_GROUP);
      // They hold where they are sent: still in hold mode (a turtle's divisions never go on support), on own land
      // near the attacked stretch (y ~ 4).
      for (const u of moved) {
        expect(u.mode ?? 'hold').toBe('hold');
        expect(s.map.owner[u.target]).toBe(1);
        expect((u.target / s.map.width) | 0).toBeLessThan(30);
      }
    }
  });

  it('the guards count over decisions: a second decision sends no more than AI_GUARD_GROUP in all', () => {
    const { s, divs } = turtleGame('hard');
    divs.push(spawnTankDivision(s, 1, at(s, 14, 115)), spawnTankDivision(s, 1, at(s, 16, 115)));
    for (let k = 0; k < 2; k++) asAI(s, () => aiDivisionModes(s, 1, (a) => applyAction(s, 1, a)));
    expect(divs.filter((u) => u.state === 1).length).toBe(AI_GUARD_GROUP);
  });

  it('they hold behind the push wherever it hits a long border (not the first stretch of the border list)', () => {
    const s = makeFlatGame(60, 120, 2, { seed: 5 });
    claimRect(s, 1, 0, 0, 29, 119);
    claimRect(s, 2, 30, 0, 59, 119);
    setup(s, 'normal');
    s.players[1].personality = 'turtle';
    const divs = [0, 1, 2].map((k) => spawnTankDivision(s, 1, at(s, 4 + 2 * k, 4)));
    const r = asAI(s, () => applyAction(s, 2, { type: 'attack', tile: at(s, 29, 110), troops: { infantry: 20000, armor: 0, artillery: 0 } }));
    expect(r.reason ?? 'ok').toBe('ok');
    asAI(s, () => aiDivisionModes(s, 1, (a) => applyAction(s, 1, a)));
    const moved = divs.filter((u) => u.state === 1);
    expect(moved.length).toBe(3);
    for (const u of moved) expect((u.target / s.map.width) | 0).toBeGreaterThan(90);
  });

  it('over a minute of a steady push the guards stay at the front (no trips home to refit) and the rest stay home', () => {
    const s = makeFlatGame(60, 120, 2, { seed: 5 });
    claimRect(s, 1, 0, 0, 29, 119);
    claimRect(s, 2, 30, 0, 59, 119);
    setup(s, 'normal');
    s.players[1].personality = 'turtle';
    s.players[1].techs.push('mechanization');
    s.players[1].troops.infantry = 80000;
    s.players[2].troops.infantry = 5e6;
    addBuilding(s, 'factory', 1, at(s, 8, 112));
    const divs = [0, 1, 2, 3, 4, 5].map((k) => spawnTankDivision(s, 1, at(s, 4 + 2 * k, 115)));
    const sent = new Set<number>();
    let most = 0;
    const refits: number[] = [];
    const refitted = new Set<number>();
    for (let k = 0; k < 600; k++) {
      if (!s.attacks.some((a) => a.attacker === 2)) {
        let t = at(s, 0, 4);
        for (let x = 59; x >= 0; x--) {
          if (s.map.owner[at(s, x, 4)] === 1) {
            t = at(s, x, 4);
            break;
          }
        }
        asAI(s, () => applyAction(s, 2, { type: 'attack', tile: t, troops: { infantry: 60000, armor: 0, artillery: 0 } }));
      }
      if (k % 10 === 0) {
        asAI(s, () =>
          aiDivisionModes(s, 1, (a) => {
            if (a.type === 'moveTankDivision') for (const id of a.unitIds) sent.add(id);
            if (a.type === 'setDivisionMode' && a.mode === 'refit') for (const id of a.unitIds) {
              refits.push(divisionStrength(divs.find((u) => u.id === id)!));
              refitted.add(id);
            }
            return applyAction(s, 1, a);
          }),
        );
        // Guards at once: divisions up north (y < 40) or driving there, not on their way home to refit.
        const north = divs.filter((u) => u.hp > 0 && u.mode !== 'refit' && (u.state === 1 ? (u.target / s.map.width) | 0 : u.y) < 40).length;
        most = Math.max(most, north);
      }
      tick(s);
    }
    expect(most).toBe(AI_GUARD_GROUP);
    // Only worn divisions go back to refit (a fresh one sent forward stays at the front).
    for (const st of refits) expect(st).toBeLessThan(0.6);
    const alive = divs.filter((u) => u.hp > 0);
    const guards = alive.filter((u) => sent.has(u.id) && !refitted.has(u.id));
    expect(guards.length).toBeGreaterThan(0);
    for (const u of guards) expect(u.y).toBeLessThan(40);
    // At least half the turtle's divisions never left home.
    expect(alive.filter((u) => !sent.has(u.id) && u.y > 100).length).toBeGreaterThanOrEqual(2);
  });

  it('no attack on the turtle: its divisions stay where they are', () => {
    const s = makeFlatGame(60, 120, 2, { seed: 5 });
    claimRect(s, 1, 0, 0, 29, 119);
    claimRect(s, 2, 30, 0, 59, 119);
    setup(s, 'hard');
    s.players[1].personality = 'turtle';
    const div = spawnTankDivision(s, 1, at(s, 4, 115));
    asAI(s, () => aiDivisionModes(s, 1, (a) => applyAction(s, 1, a)));
    expect(div.state).toBe(0);
  });
});

describe('No new divisions for wars that are all overseas', () => {
  /** 80 x 40: AI 1 on the west island (x 0..29), AI 2 on the east island (x 50..79), sea between; AI 3 borders AI 1. */
  function islands(d: Difficulty): GameState {
    const s = makeFlatGame(80, 40, 3, { seed: 9 });
    for (let y = 0; y < 40; y++) for (let x = 30; x < 50; x++) s.map.terrain[at(s, x, y)] = Terrain.DeepWater;
    computeCoastAndLand(s.map);
    claimRect(s, 1, 0, 0, 29, 29);
    claimRect(s, 2, 50, 0, 79, 39);
    claimRect(s, 3, 0, 30, 29, 39);
    setup(s, d);
    s.players[1].techs.push('mechanization');
    addBuilding(s, 'factory', 1, at(s, 5, 5));
    addBuilding(s, 'factory', 1, at(s, 8, 5));
    addBuilding(s, 'factory', 1, at(s, 11, 5));
    return s;
  }
  /** A landing's attack of AI 1 on AI 2 (overseas). */
  function landed(s: GameState): void {
    const a: Attack = { id: newId(s), attacker: 1, target: 2, troops: { infantry: 5000, armor: 0, artillery: 0 }, focusTile: at(s, 50, 10), progress: 0, startTick: s.tick } as Attack;
    s.attacks.push(a);
    clearNavyCache(s);
  }

  it('aiWarsOverseas: only wars, and only when none of them is over land', () => {
    const s = islands('normal');
    expect(aiWarsOverseas(s, 1)).toBe(false); // no war at all
    landed(s);
    expect(aiWarsOverseas(s, 1)).toBe(true);
    const r = asAI(s, () => applyAction(s, 3, { type: 'attack', tile: at(s, 10, 29), troops: { infantry: 10000, armor: 0, artillery: 0 } }));
    expect(r.reason ?? 'ok').toBe('ok');
    expect(aiWarsOverseas(s, 1)).toBe(false); // a war over land too
  });

  it('from Normal up an AI with two divisions and only overseas wars builds no third; Easy still does', () => {
    for (const d of ['normal', 'hard', 'easy'] as Difficulty[]) {
      const s = islands(d);
      spawnTankDivision(s, 1, at(s, 6, 8));
      spawnTankDivision(s, 1, at(s, 9, 8));
      landed(s);
      const acts: Action[] = [];
      asAI(s, () => aiTankDivisions(s, 1, (a) => (acts.push(a), applyAction(s, 1, a))));
      expect(acts.some((a) => a.type === 'buildTankDivision')).toBe(d === 'easy');
    }
  });

  it('a land war between two waves of attacks (in the war memory) still counts; a beachhead overseas does not', () => {
    const s = islands('normal');
    landed(s);
    setOwner(s, at(s, 50, 10), 1); // a held beachhead: a border with AI 2, on the other island
    clearNavyCache(s);
    expect(aiWarsOverseas(s, 1)).toBe(true);
    s.warMemory = [1, 3, s.tick + 300]; // at war with AI 3 next door, no attack running right now
    clearNavyCache(s);
    expect(aiWarsOverseas(s, 1)).toBe(false);
    spawnTankDivision(s, 1, at(s, 6, 8));
    spawnTankDivision(s, 1, at(s, 9, 8));
    const acts: Action[] = [];
    asAI(s, () => aiTankDivisions(s, 1, (a) => (acts.push(a), applyAction(s, 1, a))));
    expect(acts.some((a) => a.type === 'buildTankDivision')).toBe(true);
  });

  it('a war over land still gets new divisions', () => {
    const s = islands('hard');
    spawnTankDivision(s, 1, at(s, 6, 8));
    spawnTankDivision(s, 1, at(s, 9, 8));
    landed(s);
    asAI(s, () => applyAction(s, 3, { type: 'attack', tile: at(s, 10, 29), troops: { infantry: 10000, armor: 0, artillery: 0 } }));
    const acts: Action[] = [];
    asAI(s, () => aiTankDivisions(s, 1, (a) => (acts.push(a), applyAction(s, 1, a))));
    expect(acts.some((a) => a.type === 'buildTankDivision')).toBe(true);
  });
});

describe('AI fleets meet enemy warships off their ports', () => {
  /** 200 x 60: land y 0..19 (player 1 x 0..99, AI 2 x 100..199), sea y 20..59; AI 2 has a Port at x 180. */
  function seaGame(d: Difficulty): GameState {
    const s = makeFlatGame(200, 60, 2, { seed: 7 });
    for (let y = 20; y < 60; y++) for (let x = 0; x < 200; x++) s.map.terrain[at(s, x, y)] = Terrain.DeepWater;
    computeCoastAndLand(s.map);
    claimRect(s, 1, 0, 0, 99, 19);
    claimRect(s, 2, 100, 0, 199, 19);
    setup(s, d);
    for (const p of s.players) if (p.id) p.techs.push('navigation');
    addBuilding(s, 'port', 2, at(s, 180, 19));
    addBuilding(s, 'port', 1, at(s, 20, 19));
    // AI 1 attacks AI 2: a war.
    const r = asAI(s, () => applyAction(s, 1, { type: 'attack', tile: at(s, 100, 5), troops: { infantry: 20000, armor: 0, artillery: 0 } }));
    expect(r.reason ?? 'ok').toBe('ok');
    return s;
  }
  const ship = (s: GameState, owner: number, x: number, y: number): Unit => spawnWarshipAt(s, owner, at(s, owner === 1 ? 20 : 180, 19), at(s, x, y));
  /** 700 x 60: the same, wide (player 1 x 0..349, AI 2 x 350..699, AI 2's Port at x 680, player 1's at x 20). */
  function wideSeaGame(d: Difficulty): GameState {
    const s = makeFlatGame(700, 60, 2, { seed: 7 });
    for (let y = 20; y < 60; y++) for (let x = 0; x < 700; x++) s.map.terrain[at(s, x, y)] = Terrain.DeepWater;
    computeCoastAndLand(s.map);
    claimRect(s, 1, 0, 0, 349, 19);
    claimRect(s, 2, 350, 0, 699, 19);
    setup(s, d);
    for (const p of s.players) if (p.id) p.techs.push('navigation');
    addBuilding(s, 'port', 2, at(s, 680, 19));
    addBuilding(s, 'port', 1, at(s, 20, 19));
    const r = asAI(s, () => applyAction(s, 1, { type: 'attack', tile: at(s, 350, 5), troops: { infantry: 20000, armor: 0, artillery: 0 } }));
    expect(r.reason ?? 'ok').toBe('ok');
    return s;
  }
  const wship = (s: GameState, owner: number, x: number, y: number): Unit => spawnWarshipAt(s, owner, at(s, owner === 1 ? 20 : 680, 19), at(s, x, y));
  /** AI 2 decides its fleet (aiNavy) every 3 s of game time for `seconds` (the sim ticks in between); the war goes on. */
  function decideFor(s: GameState, seconds: number, each?: () => void): void {
    for (let k = 0; k < seconds * 10; k++) {
      if (k % 30 === 0) {
        s.warMemory = [1, 2, s.tick + 600]; // still at war after the first attack is over (naval2.updateWarMemory)
        clearNavyCache(s);
        asAI(s, () => aiNavy(s, 2, (a) => applyAction(s, 2, a)));
        each?.();
      }
      tick(s);
    }
  }

  it('aiHomeIntruders counts surface warships of nations at war within AI_HOME_WATERS of our Ports', () => {
    const s = seaGame('normal');
    expect(aiHomeIntruders(s, 2)).toBe(0);
    ship(s, 1, 175, 30);
    expect(aiHomeIntruders(s, 2)).toBe(1);
    ship(s, 1, 180 - AI_HOME_WATERS - 30, 30); // too far
    expect(aiHomeIntruders(s, 2)).toBe(1);
    const sub = ship(s, 1, 178, 35);
    sub.variant = 'submarine'; // unseen: the destroyers' sonar job
    expect(aiHomeIntruders(s, 2)).toBe(1);
    ship(s, 2, 170, 30); // our own
    expect(aiHomeIntruders(s, 2)).toBe(1);
  });

  it('from Normal up the nearest free ships go hunt the intruder, as many as it has there (one more from Hard up); Easy keeps its jobs', () => {
    for (const d of ['easy', 'normal', 'hard'] as Difficulty[]) {
      const s = seaGame(d);
      const mine = [ship(s, 2, 20, 40), ship(s, 2, 30, 40), ship(s, 2, 40, 40)];
      ship(s, 1, 176, 28);
      asAI(s, () => aiNavy(s, 2, (a) => applyAction(s, 2, a)));
      const hunters = mine.filter((u) => u.stance === 'hunt');
      expect(hunters.length).toBe(d === 'easy' ? 0 : d === 'normal' ? 1 : 2);
      // The nearest go first (the ship at x 40, then x 30); 'hunt' finds the intruder by itself (no sail orders).
      if (d !== 'easy') {
        expect(hunters[0].id).toBe(d === 'normal' ? mine[2].id : mine[1].id);
        expect(hunters.some((u) => u.id === mine[2].id)).toBe(true);
        for (const u of hunters) expect(u.state).not.toBe(1);
      }
    }
  });

  it('outnumbered on that sea: no ship is sent alone at the bigger fleet', () => {
    const s = seaGame('hard');
    const mine = [ship(s, 2, 60, 40)];
    ship(s, 1, 176, 28);
    ship(s, 1, 172, 30);
    const free = new Set(mine.map((u) => u.id));
    const set: string[] = [];
    expect(aiHomeDefence(s, 2, mine, free, (_u, st) => set.push(st))).toEqual([]);
    expect(set).toEqual([]);
    expect(free.size).toBe(1);
  });

  it('the defenders keep hunting once they engage (the next decision does not send them back to their jobs)', () => {
    const s = seaGame('normal');
    const mine = [ship(s, 2, 150, 40), ship(s, 2, 155, 40)];
    ship(s, 1, 176, 28);
    asAI(s, () => aiNavy(s, 2, (a) => applyAction(s, 2, a)));
    const hunter = mine.find((u) => u.stance === 'hunt')!;
    expect(hunter).toBeDefined();
    let k = 0;
    while (hunter.state !== 2 && k++ < 200) tick(s);
    expect(hunter.state).toBe(2);
    const chase = hunter.chase;
    asAI(s, () => aiNavy(s, 2, (a) => applyAction(s, 2, a)));
    for (let j = 0; j < 5; j++) tick(s);
    expect(hunter.stance).toBe('hunt');
    expect(hunter.state).toBe(2);
    expect(hunter.chase).toBe(chase);
  });

  it('strength, not numbers: two plain warships do not take on a battleship; three do', () => {
    for (const n of [2, 3]) {
      const s = seaGame('normal');
      const mine = [ship(s, 2, 150, 40), ship(s, 2, 155, 40), ship(s, 2, 160, 40)].slice(0, n);
      const bb = ship(s, 1, 176, 28);
      bb.variant = 'battleship';
      bb.hp = 6;
      const free = new Set(mine.map((u) => u.id));
      const sent = aiHomeDefence(s, 2, mine, free, () => {});
      expect(sent.length).toBe(n === 2 ? 0 : 3);
    }
  });

  it('only ships within AI_HOME_RECALL of the intruder are counted or sent (Normal 3 x NAVY_HUNT_DETECT, Hard the whole sea), never carriers', () => {
    expect(AI_HOME_RECALL[1]).toBe(3 * NAVY_HUNT_DETECT);
    expect(AI_HOME_RECALL[2]).toBe(Infinity);
    for (const d of ['normal', 'hard'] as Difficulty[]) {
      const s = wideSeaGame(d);
      const far = wship(s, 2, 20, 50);
      expect(d2xy(far.x, far.y, 676, 28)).toBeGreaterThan(AI_HOME_RECALL[1] * AI_HOME_RECALL[1]);
      const carrier = wship(s, 2, 670, 40);
      carrier.variant = 'carrier';
      wship(s, 1, 676, 28);
      const fleet = [far, carrier];
      const free = new Set(fleet.map((u) => u.id));
      const sent = aiHomeDefence(s, 2, fleet, free, () => {});
      // Hard calls the far ship home across the sea (it sails to the Port); Normal leaves it.
      expect(sent).toEqual(d === 'hard' ? [far.id] : []);
      expect(far.state).toBe(d === 'hard' ? 1 : 0);
      const near = wship(s, 2, 660, 40);
      fleet.push(near);
      free.add(near.id);
      expect(aiHomeDefence(s, 2, fleet, free, () => {})).toContain(near.id);
      expect(free.has(carrier.id)).toBe(true);
    }
  });

  it('enemy warships off our ports: a few more warships kept (Normal 1, Hard up 3, Easy none) and Navigation first', () => {
    expect(AI_HOME_FLEET_EXTRA).toEqual([0, 1, 3]);
    for (const d of ['easy', 'normal', 'hard'] as Difficulty[]) {
      const s = seaGame(d);
      expect(aiHomeFleetExtra(s, 2)).toBe(0);
      for (let k = 0; k < 4; k++) ship(s, 1, 170 + 2 * k, 28);
      expect(aiHomeFleetExtra(s, 2)).toBe(d === 'easy' ? 0 : d === 'normal' ? 1 : 3);
      // Navigation first only without it, and only from Normal up.
      expect(aiNavigationFirst(s, 2)).toBe(false); // has it already
      s.players[2].techs = s.players[2].techs.filter((t) => t !== 'navigation');
      expect(aiNavigationFirst(s, 2)).toBe(d !== 'easy');
    }
  });

  it('an enemy ship near our Port but on another sea (across land) is no intruder', () => {
    // 200 x 80: sea y 0..19 (north), land y 20..39 (AI 2 x 100..199 with a Port at x 180 on the south shore), sea y 40..79.
    const s = makeFlatGame(200, 80, 2, { seed: 7 });
    for (let x = 0; x < 200; x++) {
      for (let y = 0; y < 20; y++) s.map.terrain[at(s, x, y)] = Terrain.DeepWater;
      for (let y = 40; y < 80; y++) s.map.terrain[at(s, x, y)] = Terrain.DeepWater;
    }
    computeCoastAndLand(s.map);
    claimRect(s, 1, 0, 20, 99, 39);
    claimRect(s, 2, 100, 20, 199, 39);
    setup(s, 'normal');
    for (const p of s.players) if (p.id) p.techs.push('navigation');
    const port = at(s, 180, 39);
    addBuilding(s, 'port', 2, port);
    addBuilding(s, 'port', 1, at(s, 20, 39));
    asAI(s, () => applyAction(s, 1, { type: 'attack', tile: at(s, 100, 25), troops: { infantry: 20000, armor: 0, artillery: 0 } }));
    const north = spawnWarshipAt(s, 1, at(s, 20, 39), at(s, 180, 12)); // 27 tiles from the Port, across the land strip
    expect(d2xy(north.x, north.y, 180, 39)).toBeLessThan(AI_HOME_WATERS * AI_HOME_WATERS);
    expect(aiHomeIntruders(s, 2)).toBe(0);
    expect(aiHomeThreatPort(s, 2)).toBe(-1);
    const south = spawnWarshipAt(s, 1, at(s, 20, 39), at(s, 176, 50));
    expect(aiHomeIntruders(s, 2)).toBe(1);
    expect(aiHomeThreatPort(s, 2)).toBe(port);
    void south;
  });

  it('Normal: a ship far down the sea (beyond NAVY_HUNT_DETECT, within recall) gathers short of the intruder, then hunts it, over decisions', () => {
    const s = wideSeaGame('normal');
    const home = wship(s, 2, 330, 45); // about 350 tiles off
    expect(d2xy(home.x, home.y, 676, 28)).toBeGreaterThan(NAVY_HUNT_DETECT * NAVY_HUNT_DETECT);
    const foe = wship(s, 1, 676, 28);
    foe.stance = 'hold';
    let route = -1;
    let reroutes = 0;
    let reached = false;
    let hunting = false;
    decideFor(s, 120, () => {
      if (foe.hp <= 0) return;
      const st = warshipStance(home);
      if (!hunting) {
        // On its way it holds fire (no chase of something else on the way) and keeps its route.
        expect(st === 'hold' || st === 'hunt').toBe(true);
        if (route < 0) route = home.target;
        else if (home.state === 1 && home.target !== route) reroutes++;
      }
      if (st === 'hunt') hunting = true;
      if (d2xy(home.x, home.y, foe.x, foe.y) <= 40 * 40) reached = true;
    });
    expect(route).toBeGreaterThanOrEqual(0);
    expect(reroutes).toBe(0);
    expect(hunting).toBe(true);
    expect(reached || foe.hp <= 0).toBe(true);
  });

  it('the fleet gathers before the fight: a near ship too weak alone keeps its job until the far one is near, then both hunt', () => {
    const s = wideSeaGame('normal');
    const near = wship(s, 2, 540, 50); // 140 tiles off: within NAVY_HUNT_DETECT
    const far = wship(s, 2, 250, 45); // over 400 tiles off: within Normal's recall
    for (const u of [near, far]) u.stance = 'bombard';
    const foes = [wship(s, 1, 676, 28), wship(s, 1, 672, 30)];
    for (const f of foes) f.stance = 'hold';
    // First decision: the far ship sails home; the near one alone (half the enemy's strength) waits on its job.
    asAI(s, () => aiNavy(s, 2, (a) => applyAction(s, 2, a)));
    expect(warshipStance(far)).toBe('hold');
    expect(far.state).toBe(1);
    expect(warshipStance(near)).not.toBe('hunt');
    let joinedAt = -1;
    decideFor(s, 80, () => {
      if (joinedAt < 0 && warshipStance(near) === 'hunt') {
        joinedAt = Math.sqrt(d2xy(far.x, far.y, 676, 28));
        expect(warshipStance(far)).toBe('hunt'); // both together
      }
    });
    // The near ship joins only once the far one is within NAVY_HUNT_DETECT of the intruder.
    expect(joinedAt).toBeGreaterThan(0);
    expect(joinedAt).toBeLessThanOrEqual(NAVY_HUNT_DETECT + 1);
  });

  it('defenders in a fight stay in it when the enemy drifts out of home waters (within 2 x AI_HOME_WATERS of the Port)', () => {
    const s = wideSeaGame('normal');
    const hunter = wship(s, 2, 640, 40);
    const foe = wship(s, 1, 610, 50); // 75 tiles from the Port: out of home waters, within the hold radius
    foe.stance = 'hold';
    expect(aiHomeIntruders(s, 2)).toBe(0);
    hunter.stance = 'hunt';
    hunter.state = 2;
    hunter.chase = foe.id;
    for (let k = 0; k < 4; k++) {
      asAI(s, () => aiNavy(s, 2, (a) => applyAction(s, 2, a)));
      expect(hunter.stance).toBe('hunt');
      for (let j = 0; j < 30 && foe.hp > 0; j++) tick(s);
      if (foe.hp <= 0) break;
    }
    // Far from our ports the chase is the ship's role's business again.
    const s2 = wideSeaGame('normal');
    const h2 = wship(s2, 2, 300, 40);
    const f2 = wship(s2, 1, 250, 40);
    h2.stance = 'hunt';
    h2.state = 2;
    h2.chase = f2.id;
    asAI(s2, () => aiNavy(s2, 2, (a) => applyAction(s2, 2, a)));
    expect(h2.stance).not.toBe('hunt');
  });

  it('a Port blockaded by unseen submarines gets the nearest free destroyer on auto, which sweeps it (from Normal up; Easy keeps its roles)', () => {
    for (const d of ['easy', 'normal'] as Difficulty[]) {
      const s = wideSeaGame(d);
      const port = at(s, 680, 19);
      const dd = wship(s, 2, 520, 45);
      dd.variant = 'destroyer';
      dd.stance = 'bombard';
      const other = wship(s, 2, 600, 45);
      other.variant = 'destroyer';
      other.stance = 'bombard';
      const sub = wship(s, 1, 682, 22);
      sub.variant = 'submarine';
      sub.stance = 'hold';
      clearNavyCache(s);
      expect(blockadedPorts(s, 2)).toContain(port);
      if (d !== 'easy') {
        // The nearest free destroyer on that sea is put on 'auto' (and kept off other jobs); the other keeps its role.
        const set: [number, string][] = [];
        const free = new Set([dd.id, other.id]);
        expect(aiHomeDefence(s, 2, [dd, other], free, (u, st) => set.push([u.id, st]))).toEqual([other.id]);
        expect(set).toEqual([[other.id, 'auto']]);
        expect(free.has(dd.id)).toBe(true);
      }
      let swept = false;
      decideFor(s, 40, () => {
        if (d2xy(other.x, other.y, 680, 19) <= 16 * 16 || sub.hp < 3) swept = true;
      });
      // From Normal up the nearer destroyer goes; it reaches the Port (its sonar finds the submarine there). Easy
      // destroyers keep their roles (none sweeps: that is navalroles' job from Normal up).
      if (d === 'easy') expect(swept).toBe(false);
      else {
        expect(warshipStance(other)).toBe('auto');
        expect(swept).toBe(true);
      }
    }
  });

  it('with an enemy fleet off a Port, new warships are built on its sea (a gun ship): at a safe Port, or under its guns only when that matches it (Normal up)', () => {
    // 400 x 80: AI 2 (x 200..399, y 20..39) has a Port on the north sea (x 250) and two on the south sea: A (x 220),
    // which the enemy sits off, and B (x 380), 160 tiles away.
    const game = (d: Difficulty, seed: number, foes: number, withB = true): { s: GameState; first: () => Unit | undefined } => {
      const s = makeFlatGame(400, 80, 2, { seed });
      for (let x = 0; x < 400; x++) {
        for (let y = 0; y < 20; y++) s.map.terrain[at(s, x, y)] = Terrain.DeepWater;
        for (let y = 40; y < 80; y++) s.map.terrain[at(s, x, y)] = Terrain.DeepWater;
      }
      computeCoastAndLand(s.map);
      claimRect(s, 1, 0, 20, 199, 39);
      claimRect(s, 2, 200, 20, 399, 39);
      setup(s, d);
      for (const p of s.players) if (p.id) p.techs.push('navigation');
      s.players[2].techs.push('submarines', 'battleships');
      addBuilding(s, 'port', 2, at(s, 250, 20));
      addBuilding(s, 'port', 2, at(s, 220, 39));
      if (withB) addBuilding(s, 'port', 2, at(s, 380, 39));
      addBuilding(s, 'port', 1, at(s, 20, 39));
      asAI(s, () => applyAction(s, 1, { type: 'attack', tile: at(s, 200, 25), troops: { infantry: 20000, armor: 0, artillery: 0 } }));
      for (let k = 0; k < foes; k++) spawnWarshipAt(s, 1, at(s, 20, 39), at(s, 224 + 3 * k, 50)).stance = 'hold';
      const before = new Set(s.units.map((u) => u.id));
      return { s, first: () => s.units.find((u) => u.type === 'warship' && u.owner === 2 && !before.has(u.id)) };
    };
    const run = (s: GameState, first: () => Unit | undefined): Unit | undefined => {
      s.admin!.aiFrozen = false;
      let u: Unit | undefined;
      for (let k = 0; k < 900 && !u; k++) {
        if (k % 30 === 0) s.warMemory = [1, 2, s.tick + 600];
        tick(s);
        u = first();
      }
      return u;
    };
    for (const seed of [7, 8, 9, 10]) {
      // One intruder: a new ship at B lets us match it: built there, a battleship rather than a submarine.
      const a = game('normal', seed, 1);
      expect(aiWarshipPorts(a.s, 2, [at(a.s, 250, 20), at(a.s, 220, 39), at(a.s, 380, 39)]).prefer).toBe(at(a.s, 380, 39));
      const u = run(a.s, a.first)!;
      expect(u).toBeDefined();
      expect(u.x).toBeGreaterThan(330);
      expect(u.y).toBeGreaterThanOrEqual(40);
      expect(u.variant).not.toBe('submarine');
      // Three intruders: still at B (out of their reach, on their sea: the ships gather there), never at A.
      const b = game('normal', seed, 3);
      const v = run(b.s, b.first)!;
      expect(v).toBeDefined();
      expect(v.x).toBeGreaterThan(330);
      expect(v.y).toBeGreaterThanOrEqual(40);
      // Without B, A is the only Port on their sea: one intruder is matched by the new ship (built at A, under its
      // guns); three are not (built on the north sea instead, no ship thrown at them).
      const c = game('normal', seed, 1, false);
      const cu = run(c.s, c.first)!;
      expect(cu.y).toBeGreaterThanOrEqual(40);
      expect(cu.x).toBeLessThan(260);
      const e3 = game('normal', seed, 3, false);
      expect(run(e3.s, e3.first)!.y).toBeLessThan(20);
    }
    // Easy orders where it always did (any Port, A included).
    const e = game('easy', 7, 3);
    expect(run(e.s, e.first)).toBeDefined();
  });

  it('a scratched defender at its Port fights on while the enemy is off it (Normal up); badly damaged, or on Easy, it mends', () => {
    for (const [d, hp] of [['normal', 2], ['normal', 1.2], ['easy', 2]] as [Difficulty, number][]) {
      const s = wideSeaGame(d);
      const mine = wship(s, 2, 686, 21); // at the Port
      mine.hp = hp;
      mine.stance = 'hunt';
      const foe = wship(s, 1, 648, 30); // 34 tiles off the Port (home waters), 39 from our ship (out of gun range)
      foe.stance = 'escort'; // nothing to escort: it stays about there
      let chased = false;
      for (let k = 0; k < 300 && !chased; k++) {
        if (k % 30 === 0) {
          s.warMemory = [1, 2, s.tick + 600];
          clearNavyCache(s);
          asAI(s, () => aiNavy(s, 2, (a) => applyAction(s, 2, a)));
        }
        tick(s);
        if (mine.state === 2 && mine.chase === foe.id) chased = true;
      }
      // Normal with two thirds of its hp: it stays on 'hunt' and goes after the intruder. Under half its hp (or on
      // Easy) it is sent to mend at the Port ('auto') and doesn't chase.
      const fights = d !== 'easy' && hp >= 1.5;
      expect(chased).toBe(fights);
      if (!fights) expect(warshipStance(mine)).toBe('auto');
    }
  });

  it('stays deterministic', () => {
    const go = (): number => {
      const s = seaGame('hard');
      s.admin!.aiFrozen = false;
      ship(s, 2, 60, 40);
      ship(s, 2, 70, 40);
      ship(s, 1, 176, 28);
      for (let k = 0; k < 300; k++) tick(s);
      return hashState(s);
    };
    expect(go()).toBe(go());
  });
});
