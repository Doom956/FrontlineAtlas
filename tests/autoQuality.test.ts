import { describe, expect, it } from 'vitest';
import { AutoQuality } from '../src/client/render/autoQuality';
import { liteWanted } from '../src/client/render/glmap';

/** Feeds frames of `ms` each for `seconds`, from clock `t0`; returns the levels reported and the clock after. */
function run(q: AutoQuality, ms: number, seconds: number, t0: number, auto = true): { changes: number[]; t: number } {
  const changes: number[] = [];
  let t = t0;
  const end = t0 + seconds * 1000;
  while (t < end) {
    t += ms;
    const r = q.push(ms, t, auto);
    if (r !== null) changes.push(r);
  }
  return { changes, t };
}

describe('auto quality steps', () => {
  it('stays at full quality while frames are fast', () => {
    const q = new AutoQuality();
    const r = run(q, 16, 30, 0);
    expect(r.changes).toEqual([]);
    expect(q.level).toBe(0);
  });

  it('steps down once the median over about 3 s is above 33 ms, one step at a time', () => {
    const q = new AutoQuality();
    const r = run(q, 40, 3.5, 0);
    expect(r.changes).toEqual([1]);
    // still slow: the next step needs a fresh window of its own, then the last one; no more after level 3
    const r2 = run(q, 40, 12, r.t);
    expect(r2.changes).toEqual([2, 3]);
    expect(run(q, 40, 20, r2.t).changes).toEqual([]);
    expect(q.level).toBe(3);
  });

  it('does not step down for a short hitch, nor for a median just under the limit', () => {
    const q = new AutoQuality();
    let r = run(q, 16, 10, 0);
    r = run(q, 200, 0.6, r.t); // a hitch
    r = run(q, 16, 10, r.t);
    expect(q.level).toBe(0);
    expect(run(new AutoQuality(), 32, 20, 0).changes).toEqual([]);
  });

  it('steps down on many long frames even when the median is fine', () => {
    const q = new AutoQuality();
    let t = 0;
    const changes: number[] = [];
    for (let k = 0; k < 400; k++) {
      const ms = k % 3 === 0 ? 90 : 16; // a third of the frames are long
      t += ms;
      const r = q.push(ms, t, true);
      if (r !== null) changes.push(r);
    }
    expect(changes[0]).toBe(1);
  });

  it('comes back one step after frames stay fast for a good while, not sooner', () => {
    const q = new AutoQuality();
    let r = run(q, 40, 3.5, 0);
    expect(q.level).toBe(1);
    r = run(q, 16, 8, r.t); // not long enough
    expect(q.level).toBe(1);
    r = run(q, 16, 8, r.t);
    expect(r.changes).toEqual([0]);
  });

  it('waits twice as long after a step that came back down at once (no flicker)', () => {
    const q = new AutoQuality();
    let r = run(q, 40, 3.5, 0); // level 1
    r = run(q, 16, 13, r.t); // back to 0
    expect(q.level).toBe(0);
    r = run(q, 40, 3.5, r.t); // slow again right away: level 1 and a longer wait
    expect(q.level).toBe(1);
    r = run(q, 16, 14, r.t);
    expect(q.level).toBe(1); // 14 s is no longer enough (24 s now)
    r = run(q, 16, 12, r.t);
    expect(q.level).toBe(0);
  });

  it('the light map level is judged on its own work time: it needs a small one to come back', () => {
    const q = new AutoQuality();
    let r = run(q, 40, 3.5, 0);
    r = run(q, 40, 4, r.t);
    r = run(q, 40, 4, r.t);
    expect(q.level).toBe(3);
    r = run(q, 15, 20, r.t); // 15 ms of work per frame is not enough to leave level 3
    expect(q.level).toBe(3);
    r = run(q, 6, 14, r.t);
    expect(q.level).toBe(2);
  });

  it('a manual High or Low choice overrides Auto: the level goes to 0 and stays there', () => {
    const q = new AutoQuality();
    let r = run(q, 40, 3.5, 0);
    expect(q.level).toBe(1);
    const off = run(q, 40, 5, r.t, false);
    expect(off.changes).toEqual([0]);
    expect(q.level).toBe(0);
    expect(run(q, 40, 10, off.t, false).changes).toEqual([]);
  });

  it('level 3 asks for the light map only on Auto', () => {
    expect(liteWanted(false, 'auto', 3)).toBe(true);
    expect(liteWanted(false, 'auto', 2)).toBe(false);
    expect(liteWanted(false, 'high', 3)).toBe(false);
    expect(liteWanted(false, 'low', 0)).toBe(true);
    expect(liteWanted(true, 'auto', 0)).toBe(true);
  });
});

describe('auto quality on a very slow machine', () => {
  it('steps down at 2 frames a second too (few samples in the window)', () => {
    const q = new AutoQuality();
    expect(run(q, 500, 5, 0).changes).toEqual([1]);
  });
});
