// The single-player clock (src/client/tickClock.ts): real time times the speed in ticks, the steady share of a frame
// always runs (speed steps keep their meaning), a time budget only for catch-up after a one-off slow frame, the
// backlog caught up over the next frames, a speed change drops the old speed's backlog, and the old hard cap.
import { describe, expect, it } from 'vitest';
import { MAX_TICKS_PER_FRAME, SIM_BUDGET_MS, STEP_MS, TickClock } from '../src/client/tickClock';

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

  it('keeps every speed when frames are slow but the machine can carry it (as before the budget)', () => {
    /** game speed reached when each frame draws for `render` ms and each tick costs `cost` ms (the next frame's dt) */
    const speedOf = (render: number, cost: number, speed: number): number => {
      const r = rig(cost);
      let dt = render;
      let real = 0;
      for (let i = 0; i < 400; i++) {
        real += dt;
        const n = r.frame(dt, speed);
        dt = render + n * cost;
      }
      return (r.ticks() * STEP_MS) / real;
    };
    for (const [render, cost] of [
      [60, 30],
      [140, 25],
      [100, 15],
      [16.7, 2],
      [200, 3],
    ]) {
      expect(speedOf(render, cost, 1)).toBeGreaterThan(0.97);
      expect(speedOf(render, cost, 2)).toBeGreaterThan(1.94);
    }
    // x4 at 2 to 3 ms a tick (the owner's late game): full speed at any frame rate
    expect(speedOf(140, 3, 4)).toBeGreaterThan(3.88);
    // x4 at 30 ms a tick needs 120 ms of sim per 100 ms: beyond any machine; the hard cap keeps it above x2 (as before)
    expect(speedOf(60, 30, 4)).toBeGreaterThan(2);
    expect(speedOf(60, 30, 4)).toBeLessThan(4);
  });

  it('a speed change drops the old speed\'s backlog instead of running it as a burst', () => {
    const r = rig(30);
    r.frame(16.7, 4);
    r.frame(250, 4);
    const after: number[] = [];
    for (let i = 0; i < 5; i++) after.push(r.frame(16.7, 1));
    // 5 frames of 16.7 ms at x1 owe under one tick; at most the one kept from before
    expect(after.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1);
    expect(SIM_BUDGET_MS).toBe(12);
  });

  it('a one-off long frame is caught up over the next frames instead of all at once', () => {
    const r = rig(9);
    const per: number[] = [];
    for (let i = 0; i < 30; i++) per.push(r.frame(i === 10 ? 250 : 16.7));
    // the long frame owes 2.5 ticks: its steady share (1) and one more within the budget (9 + 9 ms), the rest waits
    expect(Math.max(...per)).toBe(2);
    expect(per[10]).toBe(2);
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
