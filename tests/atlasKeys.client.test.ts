// Unit sprites in the detailed style's atlas (src/client/art/detailed/units.ts, art/shared/atlas.ts): every picture
// (body, turret, shadow, propeller blade frame, bank) is baked once per key and then only drawn. A unit that keeps
// flying, turning, driving or swaying bakes nothing new once its few frames are in: no key carries the clock or a
// continuous angle, and the atlas does not start over while it has room.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MotionParams } from '../src/client/art/motion';
import { SPRITE_KEYS, type SpriteKey } from '../src/client/art/shared/keys';
import type { UnitDraw } from '../src/client/art/types';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function stubCanvas(): { puts: () => number } {
  let puts = 0;
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, k) => (k in t ? t[k as string] : k === 'putImageData' ? () => void puts++ : () => {}),
    set: (t, k, v) => ((t[k as string] = v), true),
  });
  vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) });
  vi.stubGlobal(
    'ImageData',
    class {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    },
  );
  return { puts: () => puts };
}

async function load() {
  const { detailedUnits } = await import('../src/client/art/detailed/units');
  const { motionOf } = await import('../src/client/art/registry');
  const { atlasStats } = await import('../src/client/art/shared/atlas');
  return { detailedUnits, motion: motionOf('cinematic') as MotionParams, atlasStats };
}

function unit(key: SpriteKey, over: Partial<UnitDraw> = {}): UnitDraw {
  return { key, mods: 0, owner: [200, 40, 40], x: 300, y: 200, angle: 0.7, zoom: 4.5, scale: 2, lod: 'near', dpr: 1, timeMs: 0, turnRate: 0, speed: 1, moving: true, seed: 17, alpha: 1, shadow: true, outline: true, damage: 0, ...over };
}

describe('unit sprite atlas keys', () => {
  it('a unit that keeps moving bakes its frames once, then only draws (every unit kind)', async () => {
    const c = stubCanvas();
    const { detailedUnits, motion, atlasStats } = await load();
    expect(motion.reduced).toBe(false);
    const ctx = { drawImage: vi.fn(), fillRect: vi.fn(), save: () => {}, restore: () => {}, globalAlpha: 1, imageSmoothingEnabled: true } as unknown as CanvasRenderingContext2D;
    for (const key of SPRITE_KEYS) {
      // a steady turn (planes bank), driving (tread frames), swaying turrets, spinning propellers, flickering nozzles
      const u = unit(key, { turnRate: 0.3 });
      let bakedAfterWarmup = 0;
      for (let f = 0; f < 1200; f++) {
        u.timeMs = f * 16.7;
        if (f === 600) bakedAfterWarmup = c.puts();
        // the bake budget is per 16 ms of wall clock; a fake clock lets every frame bake
        vi.spyOn(performance, 'now').mockReturnValue(f * 100);
        detailedUnits.drawUnit(ctx, u, motion);
      }
      expect({ key, extra: c.puts() - bakedAfterWarmup }).toEqual({ key, extra: 0 });
    }
    expect(atlasStats.resets).toBe(0);
    expect(c.puts()).toBeGreaterThan(SPRITE_KEYS.length);
  });

  it('the same frame drawn again hits the atlas; another bank, heading or propeller frame is its own picture', async () => {
    const c = stubCanvas();
    const { detailedUnits, motion } = await load();
    const ctx = { drawImage: vi.fn(), fillRect: vi.fn(), save: () => {}, restore: () => {}, globalAlpha: 1, imageSmoothingEnabled: true } as unknown as CanvasRenderingContext2D;
    vi.spyOn(performance, 'now').mockReturnValue(0);
    const plane = unit('bomber', { timeMs: 1000 });
    detailedUnits.drawUnit(ctx, plane, motion);
    const first = c.puts();
    expect(first).toBeGreaterThan(0);
    for (let i = 0; i < 5; i++) detailedUnits.drawUnit(ctx, plane, motion);
    expect(c.puts()).toBe(first);
    // a hard turn: a new bank (body, propellers), so new pictures
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    detailedUnits.drawUnit(ctx, { ...plane, turnRate: 2 }, motion);
    expect(c.puts()).toBeGreaterThan(first);
  });
});
