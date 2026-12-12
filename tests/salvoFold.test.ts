import { describe, expect, it } from 'vitest';
import { foldSalvo, strikeToastText, type SalvoFold } from '../src/client/strikes';
import type { GameEvent, Player } from '../src/sim/types';

const me = { id: 1, name: 'Tester' } as Player;
const ev = (tick: number, message: string, kind: GameEvent['kind'] = 'bombing', players = [1, 2]): GameEvent => ({ tick, kind, message, players, tile: 5 });
const run = (events: GameEvent[]): string[] => {
  let fold: SalvoFold | null = null;
  return events.map((e) => {
    const r = foldSalvo(fold, e, me);
    fold = r.fold;
    return strikeToastText(r.event, me)?.text ?? r.event.message;
  });
};

describe('salvo toast folds the bombers of one salvo', () => {
  it('adds up three bombers, the last of which finds nothing left', () => {
    const t = run([
      ev(100, 'Tester bombed Ashkara: 1 building destroyed, 125 troops killed'),
      ev(100, 'Tester bombed Ashkara: 0 buildings destroyed, 40 troops killed'),
      ev(101, 'Tester bombed Ashkara: 0 buildings destroyed, 0 troops killed'),
    ]);
    expect(t[0]).toBe('Bombing run on Ashkara: 1 building destroyed, 125 troops killed');
    expect(t[2]).toBe('Bombing run on Ashkara: 1 building destroyed, 165 troops killed');
  });
  it('sums damaged hubs and gold burnt', () => {
    const t = run([
      ev(10, 'Tester bombed Ashkara: 1 building damaged, 10 troops killed, 30 gold burnt'),
      ev(12, 'Tester bombed Ashkara: 2 buildings destroyed, 5 troops killed, 20 gold burnt'),
    ]);
    expect(t[1]).toBe('Bombing run on Ashkara: 2 buildings destroyed, 1 damaged, 15 troops killed, 50 gold burnt');
  });
  it('a hub only damaged by every bomber reads as damaged', () => {
    const t = run([ev(10, 'Tester bombed Ashkara: 1 building damaged, 0 troops killed'), ev(11, 'Tester bombed Ashkara: 0 buildings destroyed, 0 troops killed')]);
    expect(t[1]).toBe('Bombing run on Ashkara: 1 building damaged, 0 troops killed');
  });
  it('starts over for a later salvo or another nation', () => {
    const t = run([
      ev(10, 'Tester bombed Ashkara: 1 building destroyed, 100 troops killed'),
      ev(10000, 'Tester bombed Ashkara: 0 buildings destroyed, 7 troops killed'),
      ev(10001, 'Tester bombed Zorn: 3 buildings destroyed, 9 troops killed', 'bombing', [1, 3]),
    ]);
    expect(t[1]).toBe('Bombing run on Ashkara: 0 buildings destroyed, 7 troops killed');
    expect(t[2]).toBe('Bombing run on Zorn: 3 buildings destroyed, 9 troops killed');
  });
  it('folds rocket salvos too and leaves other events alone', () => {
    const t = run([
      ev(10, 'Rocket strike by Tester: 1 building destroyed, 50 troops killed', 'missile'),
      ev(11, 'Rocket strike by Tester: 0 buildings destroyed, 10 troops killed', 'missile'),
    ]);
    expect(t[1]).toBe('Rocket hit: 1 building destroyed, 60 troops killed');
    const other = ev(12, 'Zorn bombed Tester: 1 building destroyed, 5 troops killed', 'bombing', [3, 1]);
    expect(foldSalvo(null, other, me).event).toBe(other);
  });
});

describe('research nudge', () => {
  it('pulses when idle after a minute, but never in a tutorial', async () => {
    const { researchIdle } = await import('../src/client/hud/cluster');
    const s = { phase: 'playing', tick: 20 * 100, playStartTick: 0 } as never;
    const p = { researching: null, auto: { research: false } } as never;
    expect(researchIdle(s, p, false)).toBe(true);
    expect(researchIdle(s, p, true)).toBe(false);
  });
});
