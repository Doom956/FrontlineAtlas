// AI nations in a Teams game: teammates are allies when the AI plans (never the next target, always worth helping), and
// atom bombs spare the land of teammates and allies.
import { describe, expect, it } from 'vitest';
import { applyAction } from '../src/sim/actions';
import { allyStatus } from '../src/sim/allies';
import { markBuildingsChanged } from '../src/sim/buildings';
import { ATOM_RADIUS, TICKS_PER_SECOND } from '../src/sim/config';
import { formAlliance } from '../src/sim/diplomacy';
import { newId } from '../src/sim/state';
import { tick } from '../src/sim/sim';
import type { Building, BuildingType, GameState, Troops } from '../src/sim/types';
import { claimRect, makeFlatGame } from './helpers';

const inf = (n: number): Troops => ({ infantry: n, armor: 0, artillery: 0 });

/** Past the early minutes, everyone a turtle (wants a big advantage before a war), teams per player id. */
function teamGame(width: number, height: number, teams: number[], human = false): GameState {
  const s = makeFlatGame(width, height, teams.length, { human });
  s.tick = 10 * 60 * TICKS_PER_SECOND;
  s.playStartTick = 0;
  s.settings.mode = 'teams';
  s.settings.teamCount = 2;
  s.teams = [0, ...teams];
  for (const p of s.players) if (p.id > 0 && !p.isHuman) p.personality = 'turtle';
  return s;
}
function addBuilding(s: GameState, type: BuildingType, owner: number, tile: number, level: number): Building {
  const id = newId(s);
  const b = { id, type, owner, tile, level, buildLeft: 0, upgradeLeft: 0, fighters: 0, bombers: 0, cooldown: 0, dropCooldown: 0, disabledUntil: 0, hp: 1, queuedLevels: 0 } as unknown as Building;
  s.buildings.set(id, b);
  s.map.building[tile] = id + 1;
  markBuildingsChanged(s);
  return b;
}

describe('AI teammates', () => {
  it('a boxed-in nation with a full bar turns on the enemy, not on its weaker teammate', () => {
    // 1 (weak teammate) | 2 (full bar) | 3 (enemy, a bit stronger than 2: only the full-bar rule attacks it)
    const s = teamGame(90, 30, [1, 1, 2]);
    claimRect(s, 1, 0, 0, 29, 29);
    claimRect(s, 2, 30, 0, 59, 29);
    claimRect(s, 3, 60, 0, 89, 29);
    let attacked = false;
    for (let k = 0; k < 30 * TICKS_PER_SECOND && !attacked; k++) {
      s.players[1].troops = inf(20000);
      s.players[2].troops = inf(s.players[2].maxPop || 100000);
      s.players[3].troops = inf((s.players[2].maxPop || 100000) * 1.25);
      s.attacks = s.attacks.filter((a) => a.attacker !== 3); // 3 only stands there
      tick(s);
      attacked = s.attacks.some((a) => a.attacker === 2 && a.target === 3);
    }
    expect(attacked).toBe(true);
    expect(s.attacks.some((a) => a.attacker === 2 && a.target === 1)).toBe(false);
  });

  it('helps a teammate under attack without being asked, even one it does not like', () => {
    const run = (teams: number[]): string[] => {
      const s = teamGame(90, 30, teams, true);
      claimRect(s, 1, 0, 0, 29, 29);
      claimRect(s, 2, 30, 0, 59, 29);
      claimRect(s, 3, 60, 0, 89, 29);
      for (const p of s.players) if (p.id > 0) p.troops = inf(80000);
      s.players[2].troops = inf(200000);
      s.opinion[3][1] = -60;
      expect(applyAction(s, 2, { type: 'attack', tile: 10 * 90 + 29, troops: inf(150000) }).ok).toBe(true);
      for (let k = 0; k < 8 * TICKS_PER_SECOND; k++) tick(s);
      return s.events.filter((e) => e.kind === 'allyJoined' || e.kind === 'allyAid').map((e) => e.message);
    };
    expect(run([1, 2, 1]).some((m) => /^AI 3 (joins your war|sent you)/.test(m))).toBe(true);
    expect(run([1, 2, 3])).toEqual([]); // another team: not its fight
  });
});

describe('asking a teammate', () => {
  it('is never refused for lack of trust, an ally outside the team still can be', () => {
    const ask = (teams: number[]): string => {
      const s = teamGame(90, 30, teams, true);
      claimRect(s, 1, 0, 0, 29, 29);
      claimRect(s, 2, 30, 0, 59, 29);
      claimRect(s, 3, 60, 0, 89, 29);
      for (const p of s.players) if (p.id > 0) p.troops = inf(80000);
      if (teams[2] !== teams[0]) formAlliance(s, 1, 3);
      s.opinion[3][1] = -60;
      return allyStatus(s, 1, 3).reason;
    };
    expect(ask([1, 2, 1])).toMatch(/is ready to help/);
    expect(ask([1, 2, 3])).toMatch(/does not trust you enough/);
  });
});

describe('AI atom bombs', () => {
  /** 1 (silo, west), 2 (a strip between, its land inside the blast of 3's near city), 3 (huge leader, east). */
  function world(far: boolean): GameState {
    const s = teamGame(300, 120, [0, 0, 0]);
    s.settings.mode = 'ffa';
    s.teams = [];
    claimRect(s, 1, 0, 0, 59, 119);
    claimRect(s, 3, 60, 0, 229, 119); // about half the land: the leader, not yet the winner
    claimRect(s, 2, 60, 0, 89, 59);
    const p = s.players[1];
    p.techs.push('rocketry', 'nuclearFission');
    Object.assign(p, { gold: 1e9, iron: 1e6, oil: 1e6 });
    for (const q of s.players) if (q.id > 0) q.troops = inf(50000);
    addBuilding(s, 'silo', 1, 10 * 300 + 10, 3);
    addBuilding(s, 'city', 3, 30 * 300 + 100, 3);
    if (far) addBuilding(s, 'city', 3, 60 * 300 + 200, 1);
    s.players[3].capital = -1;
    s.opinion[1][2] = s.opinion[2][1] = -90; // or they would ally against the leader by themselves
    return s;
  }
  /** Tiles the first atom bomb of nation 1 is aimed at within 30 s (none = -1). */
  function firstBomb(s: GameState): number {
    for (let k = 0; k < 30 * TICKS_PER_SECOND; k++) {
      s.attacks = [];
      tick(s);
      const u = s.units.find((x) => x.owner === 1 && x.type === 'atomBomb');
      if (u) return u.target;
    }
    return -1;
  }
  const near = 30 * 300 + 100;

  it('spares the land of an ally and of a teammate, and takes a clean target instead', () => {
    expect(firstBomb(world(false))).toBe(near); // 2 is no friend: the near city goes
    const allied = world(false);
    formAlliance(allied, 1, 2);
    expect(firstBomb(allied)).toBe(-1);
    const team = world(true);
    team.settings.mode = 'teams';
    team.teams = [0, 1, 1, 2];
    const t = firstBomb(team);
    expect(t).toBe(60 * 300 + 200);
    expect((t % 300) - 89).toBeGreaterThan(ATOM_RADIUS);
  });
});
