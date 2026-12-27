// Fitting the strike buttons into the bottom bar (hud/strikeBar.ts). Pure arithmetic, no DOM: the bar measures what
// the buttons need at each shrink level and this says what to do.
//   1. Shrink: try the levels from normal to the smallest readable one; the first where every button fits wins.
//   2. More: at the smallest level, the last buttons move into a "More" tray until the rest and the More button fit.
// The order of the buttons never changes: the first ones stay on the bar, the last ones go into the tray.

/** What one shrink level measured: the width each visible strike button needs, the room, the More button's width. */
export interface FitLevel {
  /** natural width of each visible strike button, in bar order */
  widths: readonly number[];
  /** the width the strike buttons (and gaps between them) may use at this level */
  avail: number;
  /** width of the More button at this level */
  more: number;
}

export interface FitResult {
  /** index of the shrink level to use (0 = normal size) */
  level: number;
  /** how many buttons stay on the bar (the first ones) */
  shown: number;
  /** how many go into the More tray (the last ones); also the More button's count badge */
  hidden: number;
}

const sum = (a: readonly number[], n = a.length): number => {
  let t = 0;
  for (let i = 0; i < n; i++) t += a[i];
  return t;
};

/** Width of `n` buttons side by side with `gap` between them. */
export function rowWidth(widths: readonly number[], n: number, gap: number): number {
  return n <= 0 ? 0 : sum(widths, n) + gap * (n - 1);
}

/**
 * Picks the shrink level and how many buttons stay on the bar. `levels` runs from normal size to the smallest;
 * an empty list means nothing to fit. All buttons that fit at some level stay on the bar at the biggest such level.
 */
export function fitStrikes(levels: readonly FitLevel[], gap: number): FitResult {
  if (!levels.length || !levels[0].widths.length) return { level: 0, shown: levels[0]?.widths.length ?? 0, hidden: 0 };
  const n = levels[0].widths.length;
  for (let l = 0; l < levels.length; l++) {
    if (rowWidth(levels[l].widths, n, gap) <= levels[l].avail + 0.01) return { level: l, shown: n, hidden: 0 };
  }
  const last = levels.length - 1;
  const lv = levels[last];
  for (let k = n - 1; k >= 0; k--) {
    // k buttons, then the More button, all with gaps between
    if (rowWidth(lv.widths, k, gap) + (k > 0 ? gap : 0) + lv.more <= lv.avail + 0.01) return { level: last, shown: k, hidden: n - k };
  }
  return { level: last, shown: 0, hidden: n };
}

/** Two-row bar: with less room than this (px) beside the quick bar the strikes take a row of their own. */
const THREE_BUTTONS = 140;

/**
 * The room the strikes may use in a two-row bar, at one shrink level: `beside` = what the build row leaves next to the
 * quick bar, `row` = a whole row. A short screen keeps them beside it (at the smallest size, partly in More) and only
 * wraps them when not even More (`more` wide) fits there.
 */
export function sharedRowRoom(beside: number, row: number, more: number, short: boolean, smallest: boolean): number {
  if (beside >= (short ? more : THREE_BUTTONS)) return beside;
  // too narrow at this size: on a short screen try the next smaller one before taking a row
  return short && !smallest ? 0 : row;
}
