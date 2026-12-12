// Area mode for salvos: marking the circle on the map (client only, pure). Two ways to mark, both end in `preview`:
//   - tap the centre, then tap the edge ('edge' waits for the second tap; the radius follows the pointer), or
//   - tap the centre, then press on it and drag outward, release at the edge ('drag').
// A drag before the centre is down pans the map (input.ts only feeds 'drag' events for a press on the marked centre).
// A tap on the map in `preview` starts a new circle. The radius is clamped to `maxR` tiles (`clamped` says so).

export type AreaMark =
  | { phase: 'idle' }
  /** a press is held: centre fixed, radius follows the pointer */
  | { phase: 'drag'; cx: number; cy: number; r: number; clamped: boolean }
  /** centre tapped, waiting for the tap on the edge */
  | { phase: 'edge'; cx: number; cy: number; r: number; clamped: boolean }
  /** circle done: the plan is shown with Confirm / Cancel */
  | { phase: 'preview'; cx: number; cy: number; r: number; clamped: boolean };

export const IDLE_MARK: AreaMark = { phase: 'idle' };

/** The smallest circle (tiles): a tap on the centre itself is not an edge. */
export const AREA_MIN_R = 1;
/** The widest circle (tiles) whatever the blast radius is. */
export const AREA_MAX_TILES = 30;

/** Widest circle for a strike with this blast radius: four blasts across, at most 30 tiles. */
export function areaMaxRadius(blast: number): number {
  return Math.max(AREA_MIN_R + 1, Math.min(AREA_MAX_TILES, Math.round(blast * 4)));
}

export type AreaEvent =
  /** the pointer moved with a press held after a drag began: the press started on tile `from` */
  | { t: 'drag'; from: number; to: number }
  /** the pointer moved with no press (the radius follows it while the edge is awaited) */
  | { t: 'hover'; tile: number }
  /** the press ended on `tile`; dragged = it moved far enough to be a drag, not a tap */
  | { t: 'up'; tile: number; dragged: boolean };

function radiusTo(cx: number, cy: number, tile: number, w: number, maxR: number): { r: number; clamped: boolean } {
  const d = Math.hypot((tile % w) - cx, Math.floor(tile / w) - cy);
  return d > maxR ? { r: maxR, clamped: true } : { r: d, clamped: false };
}

/** Is a mark in progress or done (the circle is drawn)? */
export function areaShown(m: AreaMark): m is Exclude<AreaMark, { phase: 'idle' }> {
  return m.phase !== 'idle';
}

/** One step of the marking state machine. `w` = map width in tiles, `maxR` = the radius clamp. */
export function areaStep(m: AreaMark, ev: AreaEvent, w: number, maxR: number): AreaMark {
  if (ev.t === 'drag') {
    if (ev.from < 0) return m;
    const cx = ev.from % w;
    const cy = Math.floor(ev.from / w);
    const to = ev.to >= 0 ? ev.to : ev.from;
    return { phase: 'drag', cx, cy, ...radiusTo(cx, cy, to, w, maxR) };
  }
  if (ev.t === 'hover') {
    if (m.phase !== 'edge' || ev.tile < 0) return m;
    return { ...m, ...radiusTo(m.cx, m.cy, ev.tile, w, maxR) };
  }
  // up
  if (ev.tile < 0) return m.phase === 'drag' ? IDLE_MARK : m;
  if (ev.dragged) {
    if (m.phase !== 'drag') return m;
    const r = radiusTo(m.cx, m.cy, ev.tile, w, maxR);
    return r.r >= AREA_MIN_R ? { phase: 'preview', cx: m.cx, cy: m.cy, ...r } : IDLE_MARK;
  }
  // a tap
  if (m.phase === 'edge') {
    const r = radiusTo(m.cx, m.cy, ev.tile, w, maxR);
    return r.r >= AREA_MIN_R ? { phase: 'preview', cx: m.cx, cy: m.cy, ...r } : m;
  }
  // idle, preview (a new circle) or a stray drag: this tap is the centre
  return { phase: 'edge', cx: ev.tile % w, cy: Math.floor(ev.tile / w), r: 0, clamped: false };
}

/** The centre tile of a mark (-1 when idle). */
export function areaCentre(m: AreaMark, w: number): number {
  return m.phase === 'idle' ? -1 : m.cy * w + m.cx;
}

/** Re-clamps a mark after the clamp changed (a different strike or research): same circle, radius at most maxR. */
export function areaClampTo(m: AreaMark, maxR: number): AreaMark {
  if (m.phase === 'idle' || m.r <= maxR) return m;
  return { ...m, r: maxR, clamped: true };
}
