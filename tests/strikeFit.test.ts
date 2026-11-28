// Which strike buttons stay on the bottom bar and which go into More (client/hud/strikeFit.ts).
import { describe, expect, it } from 'vitest';
import { fitStrikes, rowWidth, type FitLevel } from '../src/client/hud/strikeFit';

const GAP = 3;
/** nine buttons: five strikes and four masteries, a little narrower at each level */
const lv = (w: number, avail: number, more = 50): FitLevel => ({ widths: Array(9).fill(w), avail, more });
const levels = (avail: number): FitLevel[] => [lv(56, avail), lv(48, avail), lv(42, avail)];

describe('fitStrikes', () => {
  it('rowWidth adds the gaps', () => {
    expect(rowWidth([10, 20, 30], 3, 3)).toBe(66);
    expect(rowWidth([10, 20, 30], 2, 3)).toBe(33);
    expect(rowWidth([10], 0, 3)).toBe(0);
  });

  it('keeps everything at normal size when there is room', () => {
    expect(fitStrikes(levels(9 * 56 + 8 * GAP), GAP)).toEqual({ level: 0, shown: 9, hidden: 0 });
  });

  it('shrinks one step before moving anything', () => {
    // too narrow for 9 x 56, fits at 9 x 48
    expect(fitStrikes(levels(9 * 48 + 8 * GAP), GAP)).toEqual({ level: 1, shown: 9, hidden: 0 });
    expect(fitStrikes(levels(9 * 42 + 8 * GAP), GAP)).toEqual({ level: 2, shown: 9, hidden: 0 });
  });

  it('moves the last buttons into More once the smallest size still does not fit', () => {
    // 6 buttons of 42 plus More (50) and 6 gaps = 252 + 18 + 50 = 320
    const r = fitStrikes(levels(6 * 42 + 6 * GAP + 50), GAP);
    expect(r).toEqual({ level: 2, shown: 6, hidden: 3 });
  });

  it('the count is how many are hidden, and the first ones stay (the last go)', () => {
    for (let shown = 0; shown <= 7; shown++) {
      const avail = shown * 42 + shown * GAP + 50;
      const r = fitStrikes(levels(avail), GAP);
      expect(r.shown).toBe(shown);
      expect(r.hidden).toBe(9 - shown);
      expect(r.shown + r.hidden).toBe(9);
    }
  });

  it('puts everything into More when not even one button fits next to it', () => {
    expect(fitStrikes(levels(60), GAP)).toEqual({ level: 2, shown: 0, hidden: 9 });
  });

  it('does not show More for a single button that would fit without it', () => {
    // 4 strikes only; the 4th fits at the smallest level, so no More
    const four = (w: number, avail: number): FitLevel => ({ widths: [w, w, w, w], avail, more: 50 });
    expect(fitStrikes([four(56, 200), four(48, 200), four(42, 4 * 42 + 3 * GAP)], GAP)).toEqual({ level: 2, shown: 4, hidden: 0 });
  });

  it('copes with no buttons', () => {
    expect(fitStrikes([], GAP)).toEqual({ level: 0, shown: 0, hidden: 0 });
    expect(fitStrikes([{ widths: [], avail: 100, more: 50 }], GAP)).toEqual({ level: 0, shown: 0, hidden: 0 });
  });

  it('uses different widths per button (a long word like Breakthrough)', () => {
    const l: FitLevel = { widths: [40, 40, 40, 90], avail: 40 * 3 + 2 * GAP + GAP + 50, more: 50 };
    expect(fitStrikes([l], GAP)).toEqual({ level: 0, shown: 3, hidden: 1 });
  });
});
