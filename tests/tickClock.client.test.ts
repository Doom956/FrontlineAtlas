// The single-player clock (src/client/tickClock.ts): real time times the speed in ticks, a time budget per frame so a
// slow frame does not snowball, the backlog caught up over the next frames, and the old hard cap.
import { describe, expect, it } from 'vitest';
import { CARRY_TICKS, MAX_TICKS_PER_FRAME, SIM_BUDGET_MS, STEP_MS, TickClock } from '../src/client/tickClock';

/** a clock whose ticks each cost `cost` ms of fake time */
function rig(cost: number) {
  let t = 0;
  let ticks = 0;
  const c = new TickClock();
  const frame = (dt: number, speed = 1): number => {
    t += dt;
    return c.run(
      dt,
      speed,
      () => {
        t += cost;
        ticks++;
        return true;
      },
      () => t,
    );
  };
  return { c, frame, ticks: () => ticks };
}

describe('single-player tick clock', () => {
  it('keeps real time at any frame rate when ticks are cheap, at every speed', () => {
    for (const speed of [1, 2, 4]) {
      for (const dt of [16.7, 50, 200]) {
        const r = rig(1);
        const frames = Math.round(10_000 / dt);
        for (let i = 0; i < frames; i++) r.frame(dt, speed);
        expect(Math.abs(r.ticks() - (frames * dt * speed) / STEP_MS)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('a slow frame does not make the next one run more sim: expensive ticks stop at the budget', () => {
    const r = rig(15);
    let most = 0;
    for (let i = 0; i < 50; i++) most = Math.max(most, r.frame(200));
    // 2 ticks owed a frame, but after the first (15 ms) the 12 ms budget is spent: one a frame, the game slows
    expect(most).toBe(1);
    expect(r.c.lastStop).toBe('budget');
    // the backlog kept for later stays bounded
    expect(r.c.acc).toBeLessThanOrEqual(CARRY_TICKS * STEP_MS + 200);
    // at x2 the budget doubles
    const r2 = rig(15);
    for (let i = 0; i < 10; i++) most = r2.frame(200, 2);
    expect(most).toBe(2);
    expect(SIM_BUDGET_MS).toBe(12);
  });

  it('a one-off long frame is caught up over the next frames instead of all at once', () => {
    const r = rig(9);
    const per: number[] = [];
    for (let i = 0; i < 30; i++) per.push(r.frame(i === 10 ? 250 : 16.7));
    // the long frame owes 2.5 ticks: two run (9 + 9 ms), the rest waits for the next frames
    expect(Math.max(...per)).toBe(2);
    const total = per.reduce((a, b) => a + b, 0);
    expect(Math.abs(total - (29 * 16.7 + 250) / STEP_MS)).toBeLessThanOrEqual(1);
  });

  it('the hard cap drops what is beyond it (the game slows down), and a failing tick stops the frame', () => {
    const r = rig(0);
    expect(r.frame(1000)).toBe(MAX_TICKS_PER_FRAME);
    expect(r.c.lastStop).toBe('cap');
    expect(r.c.acc).toBeLessThanOrEqual(STEP_MS);
    expect(r.frame(1000, 4)).toBe(MAX_TICKS_PER_FRAME * 4);
    const c = new TickClock();
    let n = 0;
    expect(c.run(500, 1, () => ++n < 2, () => 0)).toBe(1);
    expect(c.acc).toBe(0);
    c.acc = 300;
    c.reset();
    expect(c.acc).toBe(0);
  });
});
