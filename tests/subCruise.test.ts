// Submarines fire cruise missiles with Naval Mastery (units.ts cruiseHull / launchCruise, variants.subFiredReveal):
// firing reveals the submarine to every nation for CRUISE.subRevealSeconds, then it hides again. Carriers still
// carry none. The AI fires from surface ships first. Hashed (Unit.revealedUntil) and deterministic.
import { describe, expect, it } from 'vitest';
import { applyAction } from '../src/sim/actions';
import { markBuildingsChanged } from '../src/sim/buildings';
import { CRUISE, TICKS_PER_SECOND, TECHS } from '../src/sim/config';
import { aiCruise } from '../src/sim/cruise';
import { unitSeen } from '../src/sim/fog';
import { hashState } from '../src/sim/hash';
import { computeCoastAndLand } from '../src/sim/mapgen';
import { tick } from '../src/sim/sim';
import { newId } from '../src/sim/state';
import { unitVisibleTo } from '../src/sim/techtree';
import { cruiseHull, cruiseShipReason, spawnWarshipAt, updateUnits } from '../src/sim/units';
import { navalCanTarget, subFiredReveal } from '../src/sim/variants';
import { Terrain } from '../src/sim/types';
import type { Building, BuildingType, GameState, Unit } from '../src/sim/types';
import { cruiseBody, cruiseButton, cruiseTarget } from '../src/client/cruise';
import { claimRect, makeFlatGame } from './helpers';

const at = (s: GameState, x: number, y: number): number => y * s.map.width + x;

/** 120 x 60: land y 0..29 (player 1 x 0..59, player 2 x 60..119), sea y 30..59. Rich; Naval Mastery for 1; AIs frozen. */
function game(seed = 5): GameState {
  const s = makeFlatGame(120, 60, 3, { human: true, seed });
  for (let y = 30; y < 60; y++) for (let x = 0; x < 120; x++) s.map.terrain[at(s, x, y)] = Terrain.DeepWater;
  computeCoastAndLand(s.map);
  claimRect(s, 1, 0, 0, 59, 29);
  claimRect(s, 2, 60, 0, 119, 29);
  s.admin = { aiPassive: [], godMode: [], aiFrozen: true, revealIntel: [] };
  s.settings.victoryLandShare = 0.99;
  for (const p of s.players) {
    if (p.id === 0) continue;
    p.gold = 1e6;
    p.iron = 1e5;
    p.oil = 1e5;
    p.techs.push('navigation');
    p.troops = { infantry: 300000, armor: 0, artillery: 0 };
  }
  s.players[1].techs.push('submarines', 'carriers', 'navalMastery');
  return s;
}
function addBuilding(s: GameState, type: BuildingType, owner: number, tile: number): Building {
  const id = newId(s);
  const b: Building = { id, type, owner, tile, level: 1, buildLeft: 0, upgradeLeft: 0, fighters: 0, bombers: 0, cooldown: 0, dropCooldown: 0, disabledUntil: 0, hp: 1, queuedLevels: 0 };
  s.buildings.set(id, b);
  s.map.building[tile] = id + 1;
  markBuildingsChanged(s);
  return b;
}
function ship(s: GameState, owner: number, x: number, y: number, variant?: Unit['variant']): Unit {
  const u = spawnWarshipAt(s, owner, at(s, owner === 1 ? 30 : 90, 29), at(s, x, y));
  u.stance = 'hold';
  if (variant) u.variant = variant;
  return u;
}
const fire = (s: GameState, u: Unit, tile: number) => applyAction(s, u.owner, { type: 'cruiseMissile', ship: u.id, tile });
const war = (s: GameState): void => {
  s.attacks.push({ id: 900, attacker: 1, target: 2, troops: { infantry: 1000, armor: 0, artillery: 0 }, focusTile: at(s, 60, 10), progress: 0, startTick: s.tick, amphibious: false, losses: 0, tilesTaken: 0 });
};
/** A submarine of player 1 out at sea: more than submarineRevealRange from enemy land and ships. */
const SUB_X = 30;
const SUB_Y = 55;
/** Enemy land within CRUISE.reach of the submarine. */
const TARGET = (s: GameState): number => at(s, 62, 25);

describe('submarine cruise missiles: who may fire', () => {
  it('a submarine with Naval Mastery fires; a carrier still cannot; without the mastery it says why', () => {
    const s = game();
    const sub = ship(s, 1, SUB_X, SUB_Y, 'submarine');
    expect(cruiseHull(sub)).toBe(true);
    expect(cruiseShipReason(s, 1, sub)).toBe('');
    const carrier = ship(s, 1, 40, 55, 'carrier');
    expect(cruiseHull(carrier)).toBe(false);
    expect(fire(s, carrier, TARGET(s)).reason).toBe('Carriers carry no cruise missiles');
    expect(fire(s, sub, TARGET(s)).ok).toBe(true);
    expect(s.units.some((u) => u.type === 'cruiseMissile' && u.cargo === sub.id)).toBe(true);
    expect(cruiseShipReason(s, 1, sub)).toBe(`Reloading ${CRUISE.reloadSeconds} s`);
    // no mastery: the plain reason
    const n = game();
    n.players[1].techs = n.players[1].techs.filter((t) => t !== 'navalMastery');
    expect(cruiseShipReason(n, 1, ship(n, 1, SUB_X, SUB_Y, 'submarine'))).toBe('Needs Naval Mastery');
  });

  it('the Naval Mastery text names submarines and the reveal', () => {
    expect(TECHS.navalMastery.description).toContain('battleships and submarines fire cruise missiles at the coast');
    expect(TECHS.navalMastery.description).toContain(`a submarine is revealed for ${CRUISE.subRevealSeconds} s when it fires`);
  });
});

describe('submarine cruise missiles: the reveal', () => {
  it('is seen by enemies for exactly CRUISE.subRevealSeconds after firing, then hides again', () => {
    const s = game();
    const sub = ship(s, 1, SUB_X, SUB_Y, 'submarine');
    const foe = ship(s, 2, 100, 55); // far away: no gun range, no reveal range
    expect(unitVisibleTo(s, 2, sub)).toBe(false);
    expect(navalCanTarget(s, foe, sub)).toBe(false);
    const t0 = s.tick;
    expect(fire(s, sub, TARGET(s)).ok).toBe(true);
    const len = Math.round(CRUISE.subRevealSeconds * TICKS_PER_SECOND);
    expect(sub.revealedUntil).toBe(t0 + len);
    for (let k = 0; k < len; k++) {
      expect(subFiredReveal(s, sub)).toBe(true);
      expect(unitVisibleTo(s, 2, sub)).toBe(true);
      expect(unitSeen(s, 2, sub)).toBe(true);
      expect(navalCanTarget(s, foe, sub)).toBe(true); // fired at like any ship
      s.tick++; // (ships stay put: a chase would bring them in sight anyway)
    }
    expect(s.tick).toBe(t0 + len);
    expect(subFiredReveal(s, sub)).toBe(false);
    expect(unitVisibleTo(s, 2, sub)).toBe(false);
    expect(navalCanTarget(s, foe, sub)).toBe(false);
  });

  it('an enemy warship in gun range but out of sight fires back only while the submarine is revealed', () => {
    /** the submarine's hull after CRUISE.subRevealSeconds of sailing (it may also mend a little meanwhile) */
    const hullAfter = (reveal: boolean): number => {
      const s = game(9);
      s.phase = 'playing';
      const sub = ship(s, 1, SUB_X, SUB_Y, 'submarine');
      ship(s, 2, SUB_X + 16, SUB_Y); // beyond subTargetRange and submarineRevealRange, inside gun range
      if (reveal) expect(fire(s, sub, TARGET(s)).ok).toBe(true);
      for (let k = 0; k < Math.round(CRUISE.subRevealSeconds * TICKS_PER_SECOND); k++) {
        updateUnits(s);
        s.tick++;
      }
      return sub.hp;
    };
    expect(hullAfter(true)).toBeLessThan(hullAfter(false) - 1);
  });

  it('a surface ship that fires is not marked; the client line and cursor card warn about the reveal', () => {
    const s = game();
    const w = ship(s, 1, 40, 50);
    expect(fire(s, w, TARGET(s)).ok).toBe(true);
    expect(w.revealedUntil).toBeUndefined();
    const sub = ship(s, 1, SUB_X, SUB_Y, 'submarine');
    const me = s.players[1];
    s.phase = 'playing';
    const b = cruiseButton(s, me, [sub.id]);
    expect(b.ok).toBe(true);
    expect(b.line).toContain(`A submarine that fires is seen by every enemy for ${CRUISE.subRevealSeconds} s.`);
    const t = cruiseTarget(s, me, [sub.id], TARGET(s));
    expect(t.ok).toBe(true);
    expect(cruiseBody(s, t)).toContain(`it is seen for ${CRUISE.subRevealSeconds} s`);
    // a selection with a loaded surface ship in reach fires from it, not from the submarine
    const w2 = ship(s, 1, 35, 52);
    expect(cruiseTarget(s, me, [sub.id, w2.id], TARGET(s)).ship?.id).toBe(w2.id);
  });
});

describe('submarine cruise missiles: AI', () => {
  it('an AI fires from its submarines, but from a surface ship first when both are in reach', () => {
    const s = game();
    s.admin!.aiFrozen = false;
    s.players[1].isHuman = false;
    war(s);
    const sub = ship(s, 1, SUB_X, SUB_Y, 'submarine');
    addBuilding(s, 'city', 2, at(s, 64, 24));
    expect(aiCruise(s, 1)).toBe(1);
    expect(sub.revealedUntil).toBeGreaterThan(s.tick);
    const m = game();
    m.admin!.aiFrozen = false;
    m.players[1].isHuman = false;
    war(m);
    const msub = ship(m, 1, 36, 40, 'submarine'); // the nearer one
    const surface = ship(m, 1, SUB_X, SUB_Y);
    addBuilding(m, 'city', 2, at(m, 64, 24));
    expect(aiCruise(m, 1)).toBe(1);
    expect(surface.cruiseReady).toBeDefined();
    expect(msub.cruiseReady).toBeUndefined();
    expect(msub.revealedUntil).toBeUndefined();
  });
});

describe('submarine cruise missiles: determinism', () => {
  it('two games fed the same orders hash the same, and the reveal tick is in the hash', () => {
    const run = (): GameState => {
      const s = game(13);
      s.phase = 'playing';
      const sub = ship(s, 1, SUB_X, SUB_Y, 'submarine');
      ship(s, 2, 100, 55);
      addBuilding(s, 'city', 2, at(s, 64, 24));
      for (let k = 0; k < 120; k++) {
        if (k === 5) expect(fire(s, sub, TARGET(s)).ok).toBe(true);
        tick(s);
      }
      return s;
    };
    const a = run();
    const b = run();
    expect(hashState(a)).toBe(hashState(b));
    const sa = a.units.find((u) => u.variant === 'submarine')!;
    expect(sa.revealedUntil).toBeDefined();
    const h = hashState(a);
    sa.revealedUntil = sa.revealedUntil! + 1;
    expect(hashState(a)).not.toBe(h);
  });
});
