// Map previews (src/client/mapThumbs.ts): while holdThumbsWhile says so (a game is being played) nothing is made; the
// queue goes on by itself afterwards. A tiny fake canvas, fake timers.
import { afterAll, describe, expect, it, vi } from 'vitest';

const loads: string[] = [];
vi.mock('../src/sim/worldmaps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/sim/worldmaps')>()),
  loadWorldMap: async (id: string) => {
    loads.push(id);
    return { width: 1, height: 1, terrain: new Uint8Array(1) };
  },
}));

const g = globalThis as Record<string, unknown>;
const saved = g.document;
g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => null, toDataURL: () => 'data:x' }) };
afterAll(() => {
  g.document = saved;
  vi.useRealTimers();
});

const { holdThumbsWhile, requestThumb } = await import('../src/client/mapThumbs');

describe('map previews', () => {
  it('wait while held, then are all made, none lost', async () => {
    vi.useFakeTimers();
    let playing = true;
    holdThumbsWhile(() => playing);
    const got: string[] = [];
    requestThumb('world:a', () => got.push('a'));
    requestThumb('world:b', () => got.push('b'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(loads).toEqual([]);
    expect(got).toEqual([]);
    playing = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(loads).toEqual(['a', 'b']);
    expect(got).toEqual(['a', 'b']);
  });
});
