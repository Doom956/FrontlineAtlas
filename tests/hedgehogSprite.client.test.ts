// Tank trap hedgehogs (src/client/art/detailed/flak.ts): drawn once per (k, dpr) into a small sprite and stamped with one
// drawImage per trap tile (late games show thousands); without a canvas (tests, workers) the old fillRect path runs.
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const ctx = () => ({ fillRect: vi.fn(), drawImage: vi.fn(), setTransform: vi.fn(), fillStyle: '' });

describe('hedgehog sprite cache', () => {
  it('draws the pattern once per size, then one drawImage per trap at the snapped corner', async () => {
    const made: { width: number; height: number; g: ReturnType<typeof ctx> }[] = [];
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        g = ctx();
        constructor(public width: number, public height: number) {
          made.push(this);
        }
        getContext() {
          return this.g;
        }
      },
    );
    const { drawHedgehog } = await import('../src/client/art/detailed/flak');
    const screen = ctx();
    for (let i = 0; i < 50; i++) drawHedgehog(screen as never, 10 + i * 7.3, 20, 2, 2);
    drawHedgehog(screen as never, 5, 5, 1, 2);
    expect(made.map((c) => [c.width, c.height])).toEqual([
      [20, 20],
      [10, 10],
    ]);
    expect(made[0].g.fillRect).toHaveBeenCalled();
    expect(screen.fillRect).not.toHaveBeenCalled();
    expect(screen.drawImage).toHaveBeenCalledTimes(51);
    // centred: x - 2.5 k, snapped to the device pixel grid, drawn at its CSS size
    expect(screen.drawImage.mock.calls[0].slice(1)).toEqual([5, 15, 10, 10]);
  });

  it('falls back to drawing the pattern when there is no canvas', async () => {
    vi.stubGlobal('OffscreenCanvas', undefined);
    vi.stubGlobal('document', undefined);
    const { drawHedgehog } = await import('../src/client/art/detailed/flak');
    const screen = ctx();
    drawHedgehog(screen as never, 10, 10, 1, 1);
    expect(screen.drawImage).not.toHaveBeenCalled();
    expect(screen.fillRect).toHaveBeenCalled();
  });
});
