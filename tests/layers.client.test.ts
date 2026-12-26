// Client layers after a change of scene: the gunfire bed ends when a game is left, the baked rail pieces are bounded and
// stay put, two sea lanes from one port have their own convoy ids, and a 2D fallback is sent the fog and overlays again.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { detailedUnits } from '../src/client/art/detailed/units';
import { AudioManager } from '../src/client/audio';
import { artPixelsPerTile } from '../src/client/render/glmap';
import { SupplyLayer, type SupplyFrame } from '../src/client/render/supplyLayer';
import { Renderer } from '../src/client/renderer';
import { makeFlatGame, makeTestGame } from './helpers';

const bakes = vi.hoisted(() => ({ n: 0 }));
vi.mock('../src/client/art/detailed/supplyArt', async (load) => ({
  ...(await load<typeof import('../src/client/art/detailed/supplyArt')>()),
  railArt: () => (bakes.n++, { x0: 0, y0: 0, w: 1, h: 1, rgba: new Uint8ClampedArray(4) }),
}));
vi.mock('../src/client/render/map2d', () => ({ Map2D: class { setGame(): void {} } }));

beforeAll(() => {
  const cx = { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => {} };
  vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => cx }) });
});
afterAll(() => vi.unstubAllGlobals());

describe('the gunfire bed', () => {
  const playing = () => {
    const a = new AudioManager({ storage: null });
    const stop = vi.fn();
    const inner = a as unknown as { bed: unknown; heat: number };
    inner.bed = { src: { stop, disconnect: () => {} }, gain: { gain: { setTargetAtTime: () => {} }, disconnect: () => {} } };
    inner.heat = 9;
    return { a, stop, inner };
  };
  it('stops when the game is left, and in a silent catch-up', () => {
    const left = playing();
    left.a.stopLoops();
    expect(left.stop).toHaveBeenCalledTimes(1);
    expect(left.inner.bed).toBeNull();
    expect(left.inner.heat).toBe(0);
    const caught = playing();
    caught.a.skipTo(makeTestGame());
    expect(caught.stop).toHaveBeenCalledTimes(1);
    expect(caught.inner.heat).toBe(0);
  });
  it('is stopped by endSession', () => {
    const main = readFileSync('src/client/main.ts', 'utf8');
    const body = main.slice(main.indexOf('function endSession()'));
    expect(body.slice(0, body.indexOf('\n}'))).toContain('audio?.stopLoops()');
  });
});

const noop = () => {};
const ctx = new Proxy({}, { get: () => noop, set: () => true }) as unknown as CanvasRenderingContext2D;

describe('the baked rail pieces', () => {
  const s = makeFlatGame(60, 60, 2, { human: true, seed: 3 });
  const frame = (zoom: number, x0: number, x1: number): SupplyFrame => ({
    state: s, terr: null, camX: 0, camY: 0, zoom, viewW: 1000, viewH: 600, view: { x0, y0: 1, x1, y1: 2 },
    colors: [[0, 0, 0], [64, 160, 255]], dpr: 1, me: 1, visible: null, fogGen: -1, tickF: 0, nowMs: 0,
  });
  const chunkAt = (zoom: number) => 512 / artPixelsPerTile(zoom);
  /** a layer whose one rail runs across `n` pieces at zoom 10 */
  const layer = (n: number) => {
    const L = new SupplyLayer();
    L.update(frame(10, 0, 10));
    const end = n * chunkAt(10);
    L.tracks = [{ owner: 1, id: 't', path: [[0, 2], [end, 2]], box: [0, 2, end, 2] }];
    return L;
  };
  const cache = (L: SupplyLayer) => L as unknown as { sprites: Map<string, unknown>; latest: Map<string, unknown> };

  it('a view that needs more pieces than the cap bakes each once and draws them all', () => {
    const L = layer(100);
    const f = frame(10, 0, 100 * chunkAt(10));
    bakes.n = 0;
    for (let i = 0; i < 80; i++) L.drawGround(ctx, f);
    const all = L.drawn;
    expect(all).toBeGreaterThan(72);
    expect(bakes.n).toBe(all);
    for (let i = 0; i < 80; i++) L.drawGround(ctx, f);
    expect(bakes.n).toBe(all);
    expect(L.drawn).toBe(all);
  });
  it('pieces left behind are freed', () => {
    const L = layer(400);
    const c = chunkAt(10);
    for (let x = 0; x < 390; x++) L.drawGround(ctx, frame(10, x * c + 2, x * c + 4));
    expect(cache(L).sprites.size).toBeLessThanOrEqual(72);
    expect(cache(L).latest.size).toBeLessThanOrEqual(72);
  });
  it('another art scale never gets a piece of another area', () => {
    expect(artPixelsPerTile(20)).not.toBe(artPixelsPerTile(10));
    const L = layer(20);
    const wide = 20 * chunkAt(10);
    for (let i = 0; i < 20; i++) L.drawGround(ctx, frame(10, 0, wide));
    L.drawGround(ctx, frame(20, 0, wide));
    expect(L.drawn).toBe(2);
  });
});

describe('two sea lanes from one port', () => {
  it('give their convoys their own ids, kept while the lane stays', () => {
    const s = makeFlatGame(1100, 40, 2, { human: true, seed: 3 });
    const port = 5 * 1100 + 5;
    const link = (b: number) => ({ a: port, b, kind: 'sea', path: null, cut: false });
    const net = { hubs: [{ tile: port, kind: 'port', connected: true, damagedUntil: 0 }], links: [link(port + 20), link(port + 1000)], cut: [] };
    const f: SupplyFrame = {
      state: s, terr: null, camX: 20, camY: 5, zoom: 12, viewW: 1000, viewH: 600, view: { x0: 0, y0: 0, x1: 1100, y1: 40 },
      colors: [[0, 0, 0], [64, 160, 255]], dpr: 1, me: 1, visible: null, fogGen: -1, tickF: 0, nowMs: 0,
    };
    const L = new SupplyLayer();
    type Lanes = { lanes: SupplyLayer['lanes'] };
    const inner = L as unknown as {
      ownerView(...a: unknown[]): Lanes;
      drawConvoys(...a: unknown[]): void;
      wakes: unknown;
    };
    const first = inner.ownerView(f, 1, net, 'a', undefined);
    const again = inner.ownerView(f, 1, net, 'b', first);
    expect(again.lanes).toEqual(first.lanes);
    for (const l of first.lanes) l.lane = [[5, 5], [25, 5]];
    L.lanes = first.lanes;
    const seen = new Set<number>();
    let ships = 0;
    inner.wakes = { frame: (_c: unknown, units: { id: number }[]) => units.forEach((u) => (ships++, seen.add(u.id))), clear: noop };
    const draw = vi.spyOn(detailedUnits, 'drawUnit').mockImplementation(() => true);
    // step the clock until both convoys are at sea at once
    for (let t = 0; t < 4000; t += 10) {
      ships = 0;
      seen.clear();
      inner.drawConvoys(ctx, { ...f, tickF: t }, 0, 0, () => true);
      if (ships >= 6) break;
    }
    draw.mockRestore();
    expect(ships).toBe(6);
    expect(seen.size).toBe(6);
  });
});

describe('a lost WebGL context', () => {
  it('sends the fog and the aux overlay to the new 2D layer', () => {
    const r = Object.create(Renderer.prototype) as Record<string, unknown> & { dropGl(): void };
    Object.assign(r, { gl: {}, glCanvas: { remove: noop }, map2d: null, state: { map: {} }, terr: {}, feed: { full: noop }, fogSent: 7, auxSig: '12,', auxMs: 500 });
    r.dropGl();
    expect(r.map2d).not.toBeNull();
    expect([r.fogSent, r.auxSig, r.auxMs]).toEqual([-1, '', -Infinity]);
  });
});
