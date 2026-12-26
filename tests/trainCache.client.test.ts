// Supply trains (art/detailed/supplyArt.ts drawTrain): a train that keeps its layout is put together once and then only
// drawn; the picture drawn is the same as one composed afresh.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TrainDraw } from '../src/client/art/detailed/supplyArt';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

interface Fake {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  getContext: () => unknown;
}

async function load() {
  vi.resetModules();
  const made: Fake[] = [];
  let composed = 0;
  vi.stubGlobal('document', {
    createElement: () => {
      const cv: Fake = {
        width: 0,
        height: 0,
        data: new Uint8ClampedArray(0),
        getContext: () => ({
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: (img: { data: Uint8ClampedArray }) => {
            composed++;
            cv.data = img.data;
          },
        }),
      };
      made.push(cv);
      return cv;
    },
  });
  const art = await import('../src/client/art/detailed/supplyArt');
  const drawn: { data: Uint8ClampedArray; box: number[] }[] = [];
  const ctx = {
    save: () => {},
    restore: () => {},
    imageSmoothingEnabled: true,
    drawImage: (cv: Fake, ...box: number[]) => void drawn.push({ data: cv.data.slice(), box }),
  } as unknown as CanvasRenderingContext2D;
  const draw = (over: Partial<TrainDraw> = {}, x = 0): void => {
    const path = [
      [100 + x, 100] as [number, number],
      [500 + x, 220] as [number, number],
    ];
    art.drawTrain(ctx, { path, head: 300, cars: art.trainCars(3, 5), owner: [200, 40, 40], scale: 4, dpr: 1, timeMs: 0, smoke: false, ...over });
  };
  return { art, draw, drawn, made, composed: () => composed };
}

describe('supply train pictures', () => {
  it('a parked train is composed once; a panned one is drawn moved with the same picture as a fresh one', async () => {
    const a = await load();
    a.draw();
    for (let i = 0; i < 20; i++) a.draw();
    expect(a.composed()).toBe(1);
    expect(a.drawn[0].data.some((v) => v > 0)).toBe(true);
    const offsets = [1, 2.4, 7, 13.5, 64];
    for (const x of offsets) a.draw({}, x);
    expect(a.composed()).toBeLessThan(1 + offsets.length);
    const panned = a.drawn.slice(-offsets.length);
    for (let i = 0; i < offsets.length; i++) {
      const b = await load();
      b.draw({}, offsets[i]);
      expect(panned[i]).toEqual(b.drawn[0]);
    }
  });

  it('another owner or load is another picture, and the store of pictures is bounded', async () => {
    const a = await load();
    a.draw();
    a.draw({ owner: [20, 40, 200] });
    a.draw({ cars: a.art.trainCars(1, 5) });
    expect(a.composed()).toBe(3);
    for (let i = 0; i < a.art.TRAIN_PICTURES + 40; i++) a.draw({ owner: [i & 255, i >> 8, 1] });
    expect(a.made.length).toBe(a.art.TRAIN_PICTURES);
    // the first one was dropped, so it is composed again, into a reused canvas
    const before = a.composed();
    a.draw();
    expect(a.composed()).toBe(before + 1);
    expect(a.made.length).toBe(a.art.TRAIN_PICTURES);
    expect(a.drawn[a.drawn.length - 1]).toEqual(a.drawn[0]);
  });
});
