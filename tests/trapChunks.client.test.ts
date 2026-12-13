// Tank trap hedgehogs from cached chunks (src/client/fx/trapChunks.ts): a still or panned view (whole or fractional
// pixels) only blits, a changed trap list, fog or zoom redraws just what changed, and every hedgehog lands within 1
// device px of where rounding it alone puts it (exactly there when the pan is a whole pixel).
import { describe, expect, it, vi } from 'vitest';
import { chunkEdge, chunkTiles, hedgehogWorld, MAX_CHUNKS, panDevice, TrapChunks, type TrapView } from '../src/client/fx/trapChunks';
import { DefenseFx } from '../src/client/fx/defenseFx';
import { isTrapTile, trapReach } from '../src/sim/defense';
import { hasTech } from '../src/sim/tech';
import { trenchLevel } from '../src/sim/trenches';
import { markBuildingsChanged } from '../src/sim/buildings';
import { newId } from '../src/sim/state';
import type { Building, GameState } from '../src/sim/types';
import { claimRect, makeFlatGame } from './helpers';

function fakeCtx() {
  return { drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn() };
}
type Fake = ReturnType<typeof fakeCtx>;
function maker(made: { width: number; height: number; g: Fake }[]) {
  return (w: number, h: number) => {
    const c = { width: w, height: h, g: fakeCtx(), getContext: () => c.g };
    made.push(c);
    return c as unknown as OffscreenCanvas;
  };
}
const SPRITE = { width: 5, height: 5 } as unknown as OffscreenCanvas;
const MAP_W = 400;
/** a dense trap field: every third tile of a 200 x 120 block */
function field(): number[] {
  const out: number[] = [];
  for (let y = 20; y < 140; y++) for (let x = 20; x < 220; x++) if ((x + 2 * y) % 3 === 0) out.push(y * MAP_W + x);
  return out;
}
const view = (o: Partial<TrapView> = {}): TrapView => ({ x: 120, y: 80, zoom: 4.5, viewW: 800, viewH: 500, dpr: 1, k: 1, ...o });

describe('trap chunks', () => {
  it('fractional pans (keys, a drag on a 125% or 150% screen, the nuke shake) never redraw a chunk', () => {
    for (const [dpr, zoom, k] of [
      [1, 4.5, 1],
      [1.25, 4.5, 1],
      [1.5, 6.2, 1.5],
      [2, 9.4, 2],
    ]) {
      const tc = new TrapChunks(maker([]));
      const screen = fakeCtx();
      const tiles = field();
      const side = Math.ceil(5 * k * dpr);
      const sprite = { width: side, height: side } as unknown as OffscreenCanvas;
      let v = view({ dpr, zoom, k });
      tc.draw(screen as never, tiles, 1, MAP_W, v, null, sprite);
      tc.draw(screen as never, tiles, 1, MAP_W, v, null, sprite);
      expect(tc.stats.bakes).toBeGreaterThan(0);
      let bakes = 0;
      let stamps = 0;
      for (let i = 0; i < 60; i++) {
        // the keyboard pans by speed x frame time: a fraction of a pixel; a shake adds a little back and forth
        v = view({ dpr, zoom, k, x: v.x + 7.3 / zoom + (i % 2 ? 0.13 : -0.11), y: v.y + 0.37 / zoom });
        tc.draw(screen as never, tiles, 1, MAP_W, v, null, sprite);
        bakes += tc.stats.bakes;
        stamps += tc.stats.stamps;
        // chunks coming into view as the pan goes on bake once; none already drawn bakes again
      }
      expect(bakes).toBeLessThan(60);
      expect(stamps).toBeLessThan(tc.stats.shown * 2);
      // a still frame after it: nothing to redraw
      tc.draw(screen as never, tiles, 1, MAP_W, v, null, sprite);
      expect(tc.stats.bakes).toBe(0);
    }
  });

  it('every hedgehog lands within 1 device px of its own rounding, all moved together by the pan', () => {
    const tc = new TrapChunks(maker([]));
    const screen = fakeCtx();
    const tiles = field();
    const v = view({ x: 120.4137, y: 80.271, dpr: 1.5, zoom: 6.2, k: 1.5 });
    tc.draw(screen as never, tiles, 1, MAP_W, v, null, SPRITE);
    expect(tc.stats.direct).toBe(true);
    const got = screen.drawImage.mock.calls.map((c) => c.slice(1) as number[]);
    expect(got.length).toBeGreaterThan(500);
    let i = 0;
    for (const t of tiles) {
      const sx = ((t % MAP_W) + 0.5 - v.x) * v.zoom + v.viewW / 2;
      const sy = (((t / MAP_W) | 0) + 0.5 - v.y) * v.zoom + v.viewH / 2;
      const X = Math.round((sx - 2.5 * v.k) * v.dpr);
      const Y = Math.round((sy - 2.5 * v.k) * v.dpr);
      const x = hedgehogWorld((t % MAP_W) + 0.5, v.zoom, v.k, v.dpr) + panDevice(v.x, v.zoom, v.viewW / 2, v.dpr);
      const y = hedgehogWorld(((t / MAP_W) | 0) + 0.5, v.zoom, v.k, v.dpr) + panDevice(v.y, v.zoom, v.viewH / 2, v.dpr);
      expect(Math.abs(x - X)).toBeLessThanOrEqual(1);
      expect(Math.abs(y - Y)).toBeLessThanOrEqual(1);
      if (x < 1200 && y < 750 && x + 5 > 0 && y + 5 > 0) {
        expect(got[i]).toEqual([x, y]);
        i++;
      }
    }
    expect(i).toBe(got.length);
  });

  it('stamps straight while the zoom moves, then bakes once and only blits a still view', () => {
    const made: { width: number; height: number; g: Fake }[] = [];
    const tc = new TrapChunks(maker(made));
    const screen = fakeCtx();
    const tiles = field();
    tc.draw(screen as never, tiles, 1, MAP_W, view(), null, SPRITE);
    expect(tc.stats.direct).toBe(true);
    expect(tc.stats.bakes).toBe(0);
    const direct = tc.stats.shown;
    expect(direct).toBeGreaterThan(1000);
    expect(screen.drawImage).toHaveBeenCalledTimes(direct);
    // every direct stamp sits on the device pixel the old per-hedgehog path rounds it to, in list order
    const want: number[][] = [];
    for (const t of tiles) {
      const sx = ((t % MAP_W) + 0.5 - 120) * 4.5 + 400;
      const sy = (((t / MAP_W) | 0) + 0.5 - 80) * 4.5 + 250;
      const X = Math.round(sx - 2.5);
      const Y = Math.round(sy - 2.5);
      if (X < 800 && Y < 500 && X + 5 > 0 && Y + 5 > 0) want.push([X, Y]);
    }
    expect(screen.drawImage.mock.calls.map((c) => c.slice(1))).toEqual(want);
    // the same scale again: the chunks bake and blit
    screen.drawImage.mockClear();
    tc.draw(screen as never, tiles, 1, MAP_W, view(), null, SPRITE);
    expect(tc.stats.direct).toBe(false);
    expect(tc.stats.bakes).toBeGreaterThan(0);
    expect(tc.stats.blits).toBe(tc.stats.bakes);
    expect(tc.stats.shown).toBe(direct);
    expect(screen.drawImage).toHaveBeenCalledTimes(tc.stats.blits);
    const blits = tc.stats.blits;
    // still: no bake, the same blits
    tc.draw(screen as never, tiles, 1, MAP_W, view(), null, SPRITE);
    expect(tc.stats.bakes).toBe(0);
    expect(tc.stats.stamps).toBe(0);
    expect(tc.stats.blits).toBe(blits);
    // a new list generation with the same tiles keeps every picture
    tc.draw(screen as never, tiles.slice(), 2, MAP_W, view(), null, SPRITE);
    expect(tc.stats.bakes).toBe(0);
  });

  it('a whole-pixel pan keeps the chunks; a sub-pixel pan, a list change or fog redraws only what changed', () => {
    const tc = new TrapChunks(maker([]));
    const screen = fakeCtx();
    const tiles = field();
    tc.draw(screen as never, tiles, 1, MAP_W, view(), null, SPRITE);
    tc.draw(screen as never, tiles, 1, MAP_W, view(), null, SPRITE);
    const all = tc.stats.bakes;
    // 9 CSS px right at dpr 1 (a mouse drag): offsets in each chunk stay
    tc.draw(screen as never, tiles, 1, MAP_W, view({ x: 120 - 9 / 4.5 }), null, SPRITE);
    expect(tc.stats.bakes).toBe(0);
    // a quarter pixel: the pictures stay too (positions do not depend on the pan)
    tc.draw(screen as never, tiles, 1, MAP_W, view({ x: 120 - 9 / 4.5 + 0.25 / 4.5 }), null, SPRITE);
    expect(tc.stats.bakes).toBe(0);
    expect(tc.stats.stamps).toBe(0);
    tc.draw(screen as never, tiles, 1, MAP_W, view(), null, SPRITE);
    tc.draw(screen as never, tiles, 1, MAP_W, view(), null, SPRITE);
    expect(tc.stats.bakes).toBe(0);
    // one trap gone: its chunk (and a neighbour whose edge it reached) redraw, not all of them
    const gone = tiles.filter((t) => t !== 60 * MAP_W + 120 - ((120 + 120) % 3));
    expect(gone.length).toBe(tiles.length - 1);
    tc.draw(screen as never, gone, 2, MAP_W, view(), null, SPRITE);
    expect(tc.stats.bakes).toBeGreaterThan(0);
    expect(tc.stats.bakes).toBeLessThanOrEqual(4);
    expect(tc.stats.bakes).toBeLessThan(all);
    // fog hides one hedgehog: only the chunks that hold it redraw
    const hidden = gone[500];
    tc.draw(screen as never, gone, 2, MAP_W, view(), (t) => t !== hidden, SPRITE);
    expect(tc.stats.bakes).toBeGreaterThan(0);
    expect(tc.stats.bakes).toBeLessThanOrEqual(4);
    // a new zoom: straight for the moving frame, then new chunks
    tc.draw(screen as never, gone, 2, MAP_W, view({ zoom: 6 }), null, SPRITE);
    expect(tc.stats.direct).toBe(true);
    tc.draw(screen as never, gone, 2, MAP_W, view({ zoom: 6 }), null, SPRITE);
    expect(tc.stats.direct).toBe(false);
    expect(tc.stats.bakes).toBeGreaterThan(0);
    // most traps gone: the chunks left without any are forgotten (no growing map of empty chunks)
    const held = tc.size;
    tc.draw(screen as never, gone.slice(0, 3), 3, MAP_W, view({ zoom: 6 }), null, SPRITE);
    expect(tc.size).toBeLessThan(held);
    expect(tc.size).toBeLessThanOrEqual(3 * 4);
    // reset (a new game, zoomed out of the trap range): no chunk and no canvas kept
    tc.reset();
    expect(tc.size).toBe(0);
    expect(tc.canvases).toBe(0);
  });

  it('chunks share their edges, stamp hedgehogs that cross an edge into both, and stay within MAX_CHUNKS', () => {
    const made: { width: number; height: number; g: Fake }[] = [];
    const tc = new TrapChunks(maker(made));
    const screen = fakeCtx();
    const tiles = field();
    tc.draw(screen as never, tiles, 1, MAP_W, view({ x: 120.37 }), null, SPRITE);
    screen.drawImage.mockClear();
    tc.draw(screen as never, tiles, 1, MAP_W, view({ x: 120.37 }), null, SPRITE);
    const s = chunkTiles(4.5, 1);
    expect(tc.chunkSize).toBe(s);
    // blits: (page, sx, sy, w, h, dx, dy, w, h) at whole device px, 1:1; neighbours in a row meet exactly
    const rows = new Map<number, number[][]>();
    for (const c of screen.drawImage.mock.calls) {
      expect(c[1]).toBe(0);
      expect(c[3]).toBe(c[7]);
      expect(Number.isInteger(c[5])).toBe(true);
      rows.set(c[6], [...(rows.get(c[6]) ?? []), [c[5], c[3]]]);
    }
    for (const r of rows.values()) {
      r.sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < r.length; i++) expect(r[i][0]).toBe(r[i - 1][0] + r[i - 1][1]);
    }
    expect(chunkEdge(s, 4.5, 1)).toBe(Math.floor(s * 4.5));
    expect(panDevice(120.37, 4.5, 400, 1)).toBe(Math.round(400 - 120.37 * 4.5));
    // stamps inside the chunks add up to more than the hedgehogs: the ones on an edge go into both chunks
    const stamped = made.reduce((a, c) => a + c.g.drawImage.mock.calls.length, 0);
    expect(stamped).toBeGreaterThan(tc.stats.shown);
    expect(hedgehogWorld(10.5, 4.5, 1, 2)).toBe(Math.round((10.5 * 4.5 - 2.5) * 2));
    // panning far and wide: chunks with canvases stay within the cap
    const big = new TrapChunks(maker([]));
    const many: number[] = [];
    for (let y = 0; y < 400; y++) for (let x = 0; x < 400; x++) if ((x + 2 * y) % 3 === 0) many.push(y * MAP_W + x);
    for (let i = 0; i < 12; i++) {
      const v = view({ x: 40 + (i % 4) * 100, y: 40 + Math.floor(i / 4) * 100, zoom: 12, dpr: 2, k: 2 });
      big.draw(screen as never, many, 1, MAP_W, v, null, SPRITE);
      big.draw(screen as never, many, 1, MAP_W, v, null, SPRITE);
      expect(big.stats.blits).toBeGreaterThan(20);
      expect(big.canvases).toBeLessThanOrEqual(MAX_CHUNKS);
    }
  });
});

// ------------------------------------------------------------------------------------------------ the trap list

const at = (s: GameState, x: number, y: number): number => y * s.map.width + x;
function fort(s: GameState, owner: number, tile: number, extra: Partial<Building> = {}): Building {
  const id = newId(s);
  const b: Building = { id, type: 'fort', owner, tile, level: 1, buildLeft: 0, upgradeLeft: 0, fighters: 0, bombers: 0, cooldown: 0, dropCooldown: 0, disabledUntil: 0, hp: 1, queuedLevels: 0, ...extra };
  s.buildings.set(id, b);
  s.map.building[tile] = id + 1;
  markBuildingsChanged(s);
  return b;
}
/** the list as the per-frame path computed it before the chunks (a Set of seen tiles, isTrapTile for every tile) */
function reference(state: GameState, v: { x0: number; y0: number; x1: number; y1: number }): number[] {
  const out: number[] = [];
  const w = state.map.width;
  const seen = new Set<number>();
  for (const b of state.buildings.values()) {
    if (b.type !== 'fort' || b.buildLeft > 0 || b.disabledUntil > state.tick) continue;
    const p = state.players[b.owner];
    if (!p || !hasTech(p, 'tankTraps')) continue;
    const r = trapReach(state, b);
    const bx = b.tile % w;
    const by = (b.tile / w) | 0;
    for (let y = Math.max(v.y0, Math.floor(by - r)); y <= Math.min(v.y1 - 1, Math.ceil(by + r)); y++) {
      for (let x = Math.max(v.x0, Math.floor(bx - r)); x <= Math.min(v.x1 - 1, Math.ceil(bx + r)); x++) {
        if ((x + 2 * y) % 3 !== 0) continue;
        const t = y * w + x;
        if (seen.has(t) || state.map.owner[t] !== b.owner) continue;
        if (trenchLevel(state, t) < 1 && (x + 2 * y) % 6 !== 0) continue;
        if ((x - bx) * (x - bx) + (y - by) * (y - by) > r * r) continue;
        seen.add(t);
        if (isTrapTile(state, t, b.owner)) out.push(t);
      }
    }
  }
  return out;
}

describe('trap tile list', () => {
  it('matches the per-tile check, fort by fort, for any rectangle (overlapping, disabled and unfinished forts)', () => {
    const s = makeFlatGame(160, 100, 3, { human: true, seed: 9 });
    claimRect(s, 1, 0, 0, 79, 99);
    claimRect(s, 2, 80, 0, 159, 99);
    s.players[1].techs.push('fortification', 'tankTraps');
    s.players[2].techs.push('fortification', 'tankTraps');
    for (let y = 10; y < 90; y++) for (let x = 30; x < 120; x += 2) s.trench!.dig[at(s, x, y)] = 50;
    fort(s, 1, at(s, 40, 40));
    fort(s, 1, at(s, 60, 50));
    fort(s, 2, at(s, 90, 30));
    fort(s, 2, at(s, 100, 70), { buildLeft: 5 });
    fort(s, 2, at(s, 130, 50), { disabledUntil: s.tick + 100 });
    fort(s, 2, at(s, 85, 60));
    const fx = new DefenseFx(() => 0.5);
    const list = (r: { x0: number; y0: number; x1: number; y1: number }, now: number): number[] => (fx as unknown as { trapTiles: (s: GameState, r: object, n: number) => number[] }).trapTiles(s, r, now);
    let now = 0;
    for (const r of [
      { x0: 0, y0: 0, x1: 160, y1: 100 },
      { x0: 35, y0: 20, x1: 95, y1: 60 },
      { x0: 70, y0: 45, x1: 71, y1: 90 },
    ]) {
      const got = list(r, (now += 1000));
      expect(got.length).toBeGreaterThan(0);
      expect(got).toEqual(reference(s, r));
    }
    // a smaller rectangle keeps the order of the tiles it holds
    const whole = list({ x0: 0, y0: 0, x1: 160, y1: 100 }, (now += 1000));
    const part = list({ x0: 50, y0: 30, x1: 120, y1: 80 }, (now += 1000));
    const inPart = whole.filter((t) => t % 160 >= 50 && t % 160 < 120 && ((t / 160) | 0) >= 30 && ((t / 160) | 0) < 80);
    expect(part).toEqual(inPart);
  });
});
