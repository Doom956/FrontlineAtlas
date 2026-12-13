// Tank trap hedgehogs drawn into cached map chunks (client only; looks only). Late in a game tens of thousands of trap
// tiles can be on screen, and one drawImage per hedgehog per frame cost a slow machine most of its frame. Instead the
// hedgehogs of a world-aligned block of tiles (a chunk, S x S tiles) are stamped once into a canvas at device
// resolution and the chunk is blitted 1:1 each frame: a handful of drawImage calls.
//
// Positions do not depend on the camera's pan: at a given zoom every hedgehog and every chunk edge has a fixed whole
// device pixel in world space (hedgehogWorld, chunkEdge), and the whole frame is shifted by one whole device pixel
// offset (panDevice). So any pan, by whole or fractional pixels (keyboard, a drag at 125% or 150% Windows scaling, the
// nuke shake), keeps every chunk's picture: a still or panned view only blits. A hedgehog lands within 1 device px of
// where rounding it alone would put it (the old per-hedgehog path), and all of them move together. Chunks own
// disjoint device rectangles (shared edges come from one formula), and a hedgehog that crosses a chunk edge is stamped
// into both chunks, clipped, in the list's order. Each frame every chunk in view checks, per hedgehog, whether it is
// shown (fog of war); a change redraws that chunk. A new zoom or a refreshed trap list redraws the chunks that changed.
// While the zoom is changing (two frames in a row at different scales) the hedgehogs are stamped directly (the same
// positions), so a zoom animation costs no more than before.

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Device px a chunk side aims at (its tile count follows the scale). */
export const CHUNK_TARGET_PX = 256;
/** Chunks kept (least recently used ones go first); the canvases are reused. */
export const MAX_CHUNKS = 160;
/** Spare chunk canvases kept for reuse (a new zoom releases a whole view's worth and needs them again). */
export const POOL_MAX = 64;
/** Tiles round a chunk whose hedgehogs may reach into it (a hedgehog is 5 k CSS px wide, k <= 2, zoom >= 4). */
export const CHUNK_MARGIN = 2;

/** What the chunks need of the camera this frame (Camera fields; dpr of the canvas drawn on). */
export interface TrapView {
  x: number;
  y: number;
  zoom: number;
  viewW: number;
  viewH: number;
  dpr: number;
  /** pattern pixel size in CSS px (flak.ts drawHedgehog) */
  k: number;
}

/** Tiles per chunk side at this scale. */
export function chunkTiles(zoom: number, dpr: number): number {
  return Math.max(2, Math.round(CHUNK_TARGET_PX / (zoom * dpr)));
}

/** World device px (camera at 0, no view offset) of a hedgehog's top-left corner along one axis, a whole pixel. */
export function hedgehogWorld(tileCentre: number, zoom: number, k: number, dpr: number): number {
  return Math.round((tileCentre * zoom - 2.5 * k) * dpr);
}

/** World device px of a chunk edge at world tile coordinate `edge` (shared by the two chunks it parts). */
export function chunkEdge(edge: number, zoom: number, dpr: number): number {
  return Math.floor(edge * zoom * dpr);
}

/** The whole device px shift from world device px to the screen along one axis this frame (Camera.tileToScreen, rounded). */
export function panDevice(cam: number, zoom: number, viewHalf: number, dpr: number): number {
  return Math.round((viewHalf - cam * zoom) * dpr);
}

interface Chunk {
  cx: number;
  cy: number;
  /** the hedgehogs that may touch this chunk, in the trap list's order */
  tiles: number[];
  /** the trap list generation `tiles` came from */
  gen: number;
  canvas: AnyCanvas | null;
  ctx: Ctx2D | null;
  /** what the canvas holds: valid, region size, per hedgehog its offset in the chunk and whether it is shown */
  baked: boolean;
  w: number;
  h: number;
  relX: Int32Array;
  relY: Int32Array;
  shown: Uint8Array;
  used: number;
}

export interface TrapChunkStats {
  /** chunks blitted / redrawn this frame */
  blits: number;
  bakes: number;
  /** hedgehogs stamped this frame (into chunks or straight on screen) */
  stamps: number;
  /** hedgehogs on screen this frame (shown) */
  shown: number;
  /** true when the frame drew straight on the screen (zoom changing, or no canvas) */
  direct: boolean;
}

/** Makes a canvas (null where there is none, e.g. tests): OffscreenCanvas, else a DOM canvas. */
export type CanvasMaker = (w: number, h: number) => AnyCanvas | null;
export const defaultCanvasMaker: CanvasMaker = (w, h) =>
  typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: w, height: h }) : null;

export class TrapChunks {
  private chunks = new Map<number, Chunk>();
  private pool: AnyCanvas[] = [];
  private scaleKey = '';
  /** the scale of the frame before (a different one: the zoom is moving, draw straight) */
  private lastKey = '';
  private s = 64;
  private side = 0;
  /** chunk canvas side (device px) at this scale */
  private cw = 0;
  private gen = -1;
  private frame = 0;
  stats: TrapChunkStats = { blits: 0, bakes: 0, stamps: 0, shown: 0, direct: false };

  constructor(private makeCanvas: CanvasMaker = defaultCanvasMaker) {}

  /** Tiles per chunk side now. */
  get chunkSize(): number {
    return this.s;
  }
  /** Chunks held (tests). */
  get size(): number {
    return this.chunks.size;
  }

  /** Chunks holding a canvas (tests). */
  get canvases(): number {
    let n = 0;
    for (const c of this.chunks.values()) if (c.canvas) n++;
    return n;
  }

  /** Forget everything and free the canvases (a new game, the view zoomed out of the trap range, no traps in view). */
  reset(): void {
    this.chunks.clear();
    this.pool.length = 0;
    this.scaleKey = '';
    this.lastKey = '';
    this.gen = -1;
  }

  /**
   * The tile rectangle whose trap tiles the chunks in view need ([x0, x1) x [y0, y1), chunk aligned plus the margin,
   * clipped to the map), at the scale of `v`.
   */
  needRect(v: TrapView, mapW: number, mapH: number): { x0: number; y0: number; x1: number; y1: number } {
    const s = chunkTiles(v.zoom, v.dpr);
    const ax = v.x - v.viewW / 2 / v.zoom;
    const ay = v.y - v.viewH / 2 / v.zoom;
    const bx = v.x + v.viewW / 2 / v.zoom;
    const by = v.y + v.viewH / 2 / v.zoom;
    const cx0 = Math.floor(ax / s);
    const cy0 = Math.floor(ay / s);
    const cx1 = Math.floor(bx / s);
    const cy1 = Math.floor(by / s);
    return {
      x0: Math.max(0, cx0 * s - CHUNK_MARGIN),
      y0: Math.max(0, cy0 * s - CHUNK_MARGIN),
      x1: Math.min(mapW, (cx1 + 1) * s + CHUNK_MARGIN),
      y1: Math.min(mapH, (cy1 + 1) * s + CHUNK_MARGIN),
    };
  }

  /**
   * Draws the hedgehogs of `tiles` (the trap list, in drawing order; `gen` changes whenever the list does) on `ctx`
   * (its transform: dpr). `shown(t)` false hides one (fog of war; null = all shown). `sprite` is the hedgehog at this
   * (k, dpr). Returns the number of hedgehogs shown.
   */
  draw(ctx: CanvasRenderingContext2D, tiles: readonly number[], gen: number, mapW: number, v: TrapView, shown: ((t: number) => boolean) | null, sprite: AnyCanvas): number {
    this.frame++;
    const st = this.stats;
    st.blits = st.bakes = st.stamps = st.shown = 0;
    st.direct = false;
    const key = `${v.zoom}|${v.dpr}|${v.k}|${sprite.width}`;
    const moving = key !== this.lastKey;
    this.lastKey = key;
    if (moving) {
      // the zoom is changing: chunks made now would be thrown away next frame
      st.direct = true;
      return this.direct(ctx, tiles, mapW, v, shown, sprite);
    }
    if (key !== this.scaleKey) {
      for (const c of this.chunks.values()) this.release(c);
      this.chunks.clear();
      this.scaleKey = key;
      this.s = chunkTiles(v.zoom, v.dpr);
      this.side = sprite.width;
      this.cw = Math.ceil(this.s * v.zoom * v.dpr) + 2;
      this.gen = -1;
    }
    const s = this.s;
    if (gen !== this.gen) this.bucket(tiles, gen, mapW);
    const dpr = v.dpr;
    const hw = v.viewW / 2;
    const hh = v.viewH / 2;
    const devW = Math.round(v.viewW * dpr);
    const devH = Math.round(v.viewH * dpr);
    const px = panDevice(v.x, v.zoom, hw, dpr);
    const py = panDevice(v.y, v.zoom, hh, dpr);
    const cx0 = Math.floor((v.x - hw / v.zoom) / s);
    const cy0 = Math.floor((v.y - hh / v.zoom) / s);
    const cx1 = Math.floor((v.x + hw / v.zoom) / s);
    const cy1 = Math.floor((v.y + hh / v.zoom) / s);
    let blitting = false;
    for (let cy = cy0; cy <= cy1; cy++) {
      const ey0 = chunkEdge(cy * s, v.zoom, dpr);
      const ey1 = chunkEdge((cy + 1) * s, v.zoom, dpr);
      const dy0 = ey0 + py;
      const dy1 = ey1 + py;
      if (dy1 <= 0 || dy0 >= devH) continue;
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = this.chunks.get(this.id(cx, cy));
        if (!c || !c.tiles.length) continue;
        const ex0 = chunkEdge(cx * s, v.zoom, dpr);
        const ex1 = chunkEdge((cx + 1) * s, v.zoom, dpr);
        const dx0 = ex0 + px;
        const dx1 = ex1 + px;
        if (dx1 <= 0 || dx0 >= devW) continue;
        c.used = this.frame;
        const n = this.check(c, ex0, ey0, ex1 - ex0, ey1 - ey0, px, py, mapW, v, shown, devW, devH);
        if (n < 0) continue; // nothing in it shows
        if (!c.baked) {
          if (!this.bake(c, sprite)) {
            // no canvas: straight on the screen
            this.stampChunk(ctx, c, dx0, dy0, sprite, true);
            continue;
          }
          st.bakes++;
        }
        if (!blitting) {
          blitting = true;
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
        }
        ctx.drawImage(c.canvas!, 0, 0, c.w, c.h, dx0, dy0, c.w, c.h);
        st.blits++;
      }
    }
    if (blitting) ctx.restore();
    this.trim();
    return st.shown;
  }

  private id(cx: number, cy: number): number {
    return (cy + 1024) * 65536 + (cx + 1024);
  }

  /** The trap list into chunks: each hedgehog goes to every chunk it may touch, in list order. */
  private bucket(tiles: readonly number[], gen: number, mapW: number): void {
    const s = this.s;
    const m = CHUNK_MARGIN;
    const fresh = new Map<number, number[]>();
    for (const t of tiles) {
      const x = t % mapW;
      const y = (t / mapW) | 0;
      const ax = Math.floor((x - m) / s);
      const bx = Math.floor((x + m) / s);
      const ay = Math.floor((y - m) / s);
      const by = Math.floor((y + m) / s);
      for (let cy = ay; cy <= by; cy++) {
        for (let cx = ax; cx <= bx; cx++) {
          const id = this.id(cx, cy);
          let l = fresh.get(id);
          if (!l) fresh.set(id, (l = []));
          l.push(t);
        }
      }
    }
    // chunks whose list did not change keep their picture
    for (const [id, c] of this.chunks) {
      const l = fresh.get(id);
      if (!l) {
        // no traps in it now (or outside this list's rectangle): forget it, its canvas goes back to the pool
        this.release(c);
        this.chunks.delete(id);
        continue;
      }
      if (!sameList(c.tiles, l)) {
        c.tiles = l;
        c.baked = false;
      }
      c.gen = gen;
      fresh.delete(id);
    }
    for (const [id, l] of fresh) {
      const cx = (id % 65536) - 1024;
      const cy = Math.floor(id / 65536) - 1024;
      this.chunks.set(id, { cx, cy, tiles: l, gen, canvas: null, ctx: null, baked: false, w: 0, h: 0, relX: new Int32Array(0), relY: new Int32Array(0), shown: new Uint8Array(0), used: this.frame });
    }
    this.gen = gen;
  }

  /**
   * Where each hedgehog of the chunk lands, relative to the chunk's corner (whole device px, the same at any pan), and
   * whether it shows: a difference from what the canvas holds marks it for a redraw. (ex0, ey0) is the chunk's corner
   * in world device px, (px, py) the frame's shift to the screen. Returns the hedgehogs shown inside the chunk, -1 when
   * none.
   */
  private check(c: Chunk, ex0: number, ey0: number, w: number, h: number, px: number, py: number, mapW: number, v: TrapView, shown: ((t: number) => boolean) | null, devW: number, devH: number): number {
    const n = c.tiles.length;
    if (c.relX.length !== n) {
      c.relX = new Int32Array(n);
      c.relY = new Int32Array(n);
      c.shown = new Uint8Array(n);
      c.baked = false;
    }
    if (c.w !== w || c.h !== h) {
      c.w = w;
      c.h = h;
      c.baked = false;
    }
    let same = c.baked;
    let inside = 0;
    const side = this.side;
    const s0 = this.s;
    const dx0 = ex0 + px;
    const dy0 = ey0 + py;
    // a baked chunk's offsets cannot have changed (same tiles, same scale): only fog is checked then
    const place = !same;
    for (let i = 0; i < n; i++) {
      const t = c.tiles[i];
      const tx = t % mapW;
      const ty = (t / mapW) | 0;
      if (place) {
        c.relX[i] = hedgehogWorld(tx + 0.5, v.zoom, v.k, v.dpr) - ex0;
        c.relY[i] = hedgehogWorld(ty + 0.5, v.zoom, v.k, v.dpr) - ey0;
      }
      const rx = c.relX[i];
      const ry = c.relY[i];
      const on = !shown || shown(t) ? 1 : 0;
      if (same && c.shown[i] !== on) same = false;
      c.shown[i] = on;
      // counted once (in the chunk that holds its tile), when it is on the screen
      if (on && Math.floor(tx / s0) === c.cx && Math.floor(ty / s0) === c.cy && rx + dx0 < devW && rx + dx0 + side > 0 && ry + dy0 < devH && ry + dy0 + side > 0) this.stats.shown++;
      if (on && rx < w && rx + side > 0 && ry < h && ry + side > 0) inside++;
    }
    c.baked = same;
    return inside > 0 ? inside : -1;
  }

  /** Stamps the chunk's hedgehogs into its canvas (cleared). False without a canvas. */
  private bake(c: Chunk, sprite: AnyCanvas): boolean {
    if (!c.canvas) {
      const cw = this.cw;
      const cv = this.pool.pop() ?? this.makeCanvas(cw, cw);
      if (!cv) return false;
      if (cv.width !== cw || cv.height !== cw) {
        cv.width = cw;
        cv.height = cw;
      }
      const g = cv.getContext('2d') as Ctx2D | null;
      if (!g) return false;
      c.canvas = cv;
      c.ctx = g;
    }
    const g = c.ctx!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, c.w + 1, c.h + 1);
    this.stampChunk(g, c, 0, 0, sprite, false);
    c.baked = true;
    return true;
  }

  /**
   * The chunk's shown hedgehogs that reach into it, at (ox, oy) device px + their offsets, identity transform; `direct`
   * (on the screen) clips them to the chunk's rectangle.
   */
  private stampChunk(g: Ctx2D, c: Chunk, ox: number, oy: number, sprite: AnyCanvas, direct: boolean): void {
    const side = this.side;
    if (direct) {
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.beginPath();
      g.rect(ox, oy, c.w, c.h);
      g.clip();
    }
    for (let i = 0; i < c.tiles.length; i++) {
      if (!c.shown[i]) continue;
      const rx = c.relX[i];
      const ry = c.relY[i];
      if (rx >= c.w || rx + side <= 0 || ry >= c.h || ry + side <= 0) continue;
      g.drawImage(sprite, ox + rx, oy + ry);
      this.stats.stamps++;
    }
    if (direct) g.restore();
  }

  /** The zoom is moving: every shown hedgehog straight on the screen (the old way). */
  private direct(ctx: CanvasRenderingContext2D, tiles: readonly number[], mapW: number, v: TrapView, shown: ((t: number) => boolean) | null, sprite: AnyCanvas): number {
    const side = sprite.width;
    const devW = Math.round(v.viewW * v.dpr);
    const devH = Math.round(v.viewH * v.dpr);
    const px = panDevice(v.x, v.zoom, v.viewW / 2, v.dpr);
    const py = panDevice(v.y, v.zoom, v.viewH / 2, v.dpr);
    let drew = false;
    for (const t of tiles) {
      if (shown && !shown(t)) continue;
      const x = hedgehogWorld((t % mapW) + 0.5, v.zoom, v.k, v.dpr) + px;
      const y = hedgehogWorld(((t / mapW) | 0) + 0.5, v.zoom, v.k, v.dpr) + py;
      if (x >= devW || y >= devH || x + side <= 0 || y + side <= 0) continue;
      if (!drew) {
        drew = true;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      ctx.drawImage(sprite, x, y);
      this.stats.stamps++;
      this.stats.shown++;
    }
    if (drew) ctx.restore();
    return this.stats.shown;
  }

  private release(c: Chunk): void {
    if (c.canvas && this.pool.length < POOL_MAX) this.pool.push(c.canvas);
    c.canvas = null;
    c.ctx = null;
    c.baked = false;
  }

  /** Keeps at most MAX_CHUNKS chunks with a canvas: the ones not drawn for longest lose theirs. */
  private trim(): void {
    let held = 0;
    for (const c of this.chunks.values()) if (c.canvas) held++;
    if (held <= MAX_CHUNKS) return;
    const old = [...this.chunks.values()].filter((c) => c.canvas && c.used !== this.frame).sort((a, b) => a.used - b.used);
    for (const c of old) {
      if (held <= MAX_CHUNKS) break;
      this.release(c);
      held--;
    }
  }
}

function sameList(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
