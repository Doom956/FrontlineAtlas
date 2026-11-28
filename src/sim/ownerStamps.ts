// Owner change stamps per block of tiles (derived data, never game state, never hashed). setOwner stamps the block of
// every tile that changes hands with a running count; a search that reads only the owners (and the fixed terrain) of a
// box of tiles can then tell that no owner in its box changed since it last ran, so running it again would give the
// same answer (supplylines.ts: a failed rail route is not searched again while nothing under it changed).
//
// The stamps start when first asked for (ownerStamp); changes before that are unknown, so a stamp of -1 (taken before)
// never counts as unchanged. Blocks are coarse: a change anywhere in a block counts for the whole block (a false
// "changed" only costs the search it would have run anyway).
import type { GameState } from './types';

/** Tiles along a side of one block. */
export const STAMP_BLOCK = 16;

interface Stamps {
  w: number;
  bw: number;
  seq: number;
  /** per block: the count at its last owner change (0 = none since the stamps started) */
  last: Float64Array;
}
const stamps = new WeakMap<GameState, Stamps>();

/** setOwner (state.ts): a tile changed hands. */
export function stampOwnerChange(state: GameState, tile: number): void {
  const s = stamps.get(state);
  if (!s) return;
  const x = tile % s.w;
  const y = (tile / s.w) | 0;
  s.last[((y / STAMP_BLOCK) | 0) * s.bw + ((x / STAMP_BLOCK) | 0)] = ++s.seq;
}

/** The running count now (starts the stamps on first use). */
export function ownerStamp(state: GameState): number {
  let s = stamps.get(state);
  if (!s) {
    const w = state.map.width;
    const bw = Math.ceil(w / STAMP_BLOCK);
    const bh = Math.ceil(state.map.height / STAMP_BLOCK);
    s = { w, bw, seq: 1, last: new Float64Array(bw * bh) };
    stamps.set(state, s);
  }
  return s.seq;
}

/** True unless no owner in tile box x0..x1, y0..y1 (inclusive) changed after `since` (a count from ownerStamp). */
export function ownersChangedSince(state: GameState, x0: number, y0: number, x1: number, y1: number, since: number): boolean {
  const s = stamps.get(state);
  if (!s || since < 0) return true;
  const bx0 = Math.max(0, (x0 / STAMP_BLOCK) | 0);
  const by0 = Math.max(0, (y0 / STAMP_BLOCK) | 0);
  const bx1 = Math.min(s.bw - 1, (x1 / STAMP_BLOCK) | 0);
  const by1 = Math.floor(s.last.length / s.bw) - 1;
  const byEnd = Math.min(by1, (y1 / STAMP_BLOCK) | 0);
  for (let by = by0; by <= byEnd; by++) {
    const row = by * s.bw;
    for (let bx = bx0; bx <= bx1; bx++) if (s.last[row + bx] > since) return true;
  }
  return false;
}
