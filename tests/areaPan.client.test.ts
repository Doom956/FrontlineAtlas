// Area mode and the map (src/client/input.ts): before the centre is marked a drag pans the map as usual and a tap
// marks the centre; after that a press on the centre that drags out sets the radius, and a drag anywhere else pans.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setupInput } from '../src/client/input';
import type { InputDeps } from '../src/client/input';
import { defaultUiState } from '../src/client/uiState';
import { modeFor } from '../src/client/strikes';
import { claimRect, makeFlatGame } from './helpers';

type H = (e: Record<string, unknown>) => void;
const Z = 8; // screen px per tile

function setup() {
  const s = makeFlatGame(100, 40, 3, { human: true, seed: 5 });
  claimRect(s, 1, 0, 0, 39, 39);
  claimRect(s, 2, 40, 0, 99, 39);
  s.players[1].techs.push('rocketry' as never);
  const on: Record<string, H> = {};
  const canvas = {
    clientWidth: 800,
    clientHeight: 320,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 320 }),
    addEventListener: (t: string, h: H) => (on[t] = h),
    setPointerCapture: () => {},
    classList: { add: () => {}, remove: () => {} },
  };
  vi.stubGlobal('window', { addEventListener: () => {}, setTimeout, clearTimeout, innerWidth: 800, innerHeight: 320 });
  vi.stubGlobal('document', { addEventListener: () => {}, querySelector: () => canvas });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const camera = {
    zoom: Z,
    pan: vi.fn(),
    screenToTile: (x: number, y: number) => ({ x: x / Z, y: y / Z }),
    tileToScreen: (x: number, y: number) => ({ x: x * Z, y: y * Z }),
  };
  const ui = defaultUiState();
  ui.salvo = { bomb: 1, rocket: 5, atomBomb: 1 };
  ui.areaOn = { bomb: false, rocket: true, atomBomb: false };
  ui.mode = modeFor('rocket');
  const stop = setupInput({ canvas, minimap: { addEventListener: () => {} }, camera, renderer: {}, ui, getState: () => s, dispatch: () => ({ ok: true }), openResearch: () => {}, toggleHelp: () => {} } as unknown as InputDeps);
  const ev = (x: number, y: number) => ({ pointerId: 1, button: 0, clientX: x, clientY: y, pointerType: 'mouse', shiftKey: false, preventDefault: () => {} });
  const drag = (x0: number, y0: number, x1: number, y1: number) => {
    on.pointerdown(ev(x0, y0));
    on.pointermove(ev((x0 + x1) / 2, (y0 + y1) / 2));
    on.pointermove(ev(x1, y1));
    on.pointerup(ev(x1, y1));
  };
  const tap = (x: number, y: number) => {
    on.pointerdown(ev(x, y));
    on.pointerup(ev(x, y));
  };
  return { ui, camera, stop, drag, tap };
}

describe('Area mode leaves the map free to move', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a drag before the centre is marked pans the map and marks nothing', () => {
    const { ui, camera, stop, drag } = setup();
    drag(404, 164, 484, 164);
    expect(camera.pan).toHaveBeenCalled();
    expect(ui.area.mark.phase).toBe('idle');
    stop();
  });

  it('a tap marks the centre; a drag away from it still pans; a drag out from it sets the radius', () => {
    const { ui, camera, stop, drag, tap } = setup();
    tap(404, 164); // tile (50, 20)
    expect(ui.area.mark).toMatchObject({ phase: 'edge', cx: 50, cy: 20 });
    // far from the centre (15 tiles): the map moves, the centre stays
    drag(524, 164, 600, 200);
    expect(camera.pan).toHaveBeenCalled();
    expect(ui.area.mark).toMatchObject({ phase: 'edge', cx: 50, cy: 20 });
    camera.pan.mockClear();
    // on the centre: drag out 6 tiles, release there
    drag(406, 166, 406 + 6 * Z, 166);
    expect(camera.pan).not.toHaveBeenCalled();
    expect(ui.area.mark).toMatchObject({ phase: 'preview', cx: 50, cy: 20, r: 6 });
    stop();
  });

  it('tap the centre, then tap the edge still works', () => {
    const { ui, stop, tap } = setup();
    tap(404, 164);
    tap(404 + 5 * Z, 164);
    expect(ui.area.mark).toMatchObject({ phase: 'preview', cx: 50, cy: 20, r: 5 });
    stop();
  });
});
