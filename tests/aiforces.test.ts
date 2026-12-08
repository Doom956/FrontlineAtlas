// AI tank divisions and warships on big maps (src/sim/armor2.ts, naval2.ts, tanks.ts, ai.ts): routes found by the
// land flood for every division, turtles guarding the front they are attacked on, no new divisions for wars that are
// all overseas, and fleets that meet enemy warships off their ports.
import { describe, expect, it } from 'vitest';
import { applyAction } from '../src/sim/actions';
import { markBuildingsChanged } from '../src/sim/buildings';
import { aiDivisionModes } from '../src/sim/armor2';
import { AI_HOME_WATERS, aiHomeDefence, aiHomeIntruders, aiNavy } from '../src/sim/naval2';
import { AI_GUARD_GROUP } from '../src/sim/armor2';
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
      // The nearest go first (the ship at x 40, then x 30); out of hunting range, they sail toward it.
      if (d !== 'easy') {
        expect(hunters[hunters.length - 1].id).toBe(mine[2].id);
        for (const u of hunters) expect(u.state).toBe(1);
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
