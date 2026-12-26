// The sprite atlas (art/shared/atlas.ts) once it is full: it starts over and fills every page again, not only one.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { atlasStats, SpriteAtlas, type AtlasEntry, type RGBABitmap } from '../src/client/art/shared/atlas';

afterEach(() => vi.unstubAllGlobals());

function stubCanvas(): { made: () => number } {
  let made = 0;
  vi.stubGlobal('document', {
    createElement: () => {
      made++;
      const ctx = new Proxy({} as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : () => {}) });
      return { width: 0, height: 0, getContext: () => ctx };
    },
  });
  vi.stubGlobal('ImageData', class {});
  return { made: () => made };
}

// 15 x 15 sprites on 64 px pages: 16 a page, 48 in three pages
const sprite = (): RGBABitmap => ({ w: 15, h: 15, ox: 7, oy: 7, data: new Uint8ClampedArray(15 * 15 * 4) });

describe('sprite atlas pages', () => {
  it('holds every page again after each restart, and empties the entries it forgot', () => {
    const c = stubCanvas();
    const atlas = new SpriteAtlas(64, 3);
    const resets = atlasStats.resets;
    let key = 0;
    let first: AtlasEntry[] = [];
    for (let cycle = 0; cycle < 4; cycle++) {
      const held: AtlasEntry[] = [];
      for (let i = 0; i < 48; i++) held.push(atlas.get(key++, sprite)!);
      expect(atlasStats.resets - resets).toBe(cycle);
      // all 48 are still there, 16 on each of the three pages, none on top of another
      for (let i = 0; i < 48; i++) expect(atlas.peek(key - 48 + i)).toBe(held[i]);
      expect(new Set(held.map((e) => e.page)).size).toBe(3);
      expect(new Set(held.map((e) => `${held.findIndex((o) => o.page === e.page)},${e.sx},${e.sy}`)).size).toBe(48);
      expect(held.every((e) => e.w === 15 && e.h === 15)).toBe(true);
      // the cycle before is forgotten: whoever kept an entry draws nothing with it
      expect(first.every((e) => e.w === 0 && e.h === 0)).toBe(true);
      first = held;
    }
    expect(atlas.pageCount).toBe(3);
    expect(c.made()).toBe(3);
  });

  it('after clear() it fills from the first page again', () => {
    stubCanvas();
    const atlas = new SpriteAtlas(64, 3);
    const a = atlas.get('a', sprite)!;
    for (let i = 0; i < 20; i++) atlas.get(i, sprite);
    atlas.clear();
    const b = atlas.get('b', sprite)!;
    expect(b.page).toBe(a.page);
    expect([b.sx, b.sy]).toEqual([0, 0]);
  });
});
