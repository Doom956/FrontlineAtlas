// Map sharpness on high-resolution screens (render/autoQuality.ts mapBackingScale, Settings > Display): the map's own
// canvas steps from every screen pixel to 1.5 and then 1 pixel per CSS px as Auto quality steps down, never above the
// screen's dpr, never on a 1x screen; Sharpest and Faster are the player's pick; High quality is never changed.
import { describe, expect, it } from 'vitest';
import { AQ_MAP_SCALE, LITE_MAP_FACTOR, mapBackingScale, mapCanvasFactor } from '../src/client/render/autoQuality';
import { DEFAULT_SETTINGS, DISPLAY_KEYS, parseSettings } from '../src/client/settings/store';

describe('map backing scale', () => {
  it('Auto steps a 2x screen down to 1.5 then 1 with the Auto quality level; the light map level keeps 1', () => {
    expect([0, 1, 2, 3].map((l) => mapBackingScale(2, 'auto', 'auto', l))).toEqual([2, 1.5, 1, 1]);
    expect([0, 1, 2, 3].map((l) => mapBackingScale(3, 'auto', 'auto', l))).toEqual([3, 1.5, 1, 1]);
    // a 1.25x laptop: never above its own dpr
    expect([0, 1, 2].map((l) => mapBackingScale(1.25, 'auto', 'auto', l))).toEqual([1.25, 1.25, 1]);
    // a normal screen is never changed
    for (const l of [0, 1, 2, 3]) expect(mapBackingScale(1, 'auto', 'auto', l)).toBe(1);
    expect(AQ_MAP_SCALE[0]).toBe(Infinity);
  });

  it('Sharpest and Faster are kept whatever the level; High and Low quality leave Auto sharpness at full', () => {
    for (const l of [0, 1, 2]) {
      expect(mapBackingScale(2, 'full', 'auto', l)).toBe(2);
      expect(mapBackingScale(2, 'fast', 'auto', l)).toBe(1);
    }
    expect(mapBackingScale(2, 'auto', 'high', 2)).toBe(2);
    expect(mapBackingScale(2, 'auto', 'low', 0)).toBe(2);
    expect(mapBackingScale(0.5, 'fast', 'auto', 0)).toBe(0.5);
    expect(mapBackingScale(0, 'auto', 'auto', 0)).toBe(1);
  });

  it('the light map never draws more pixels than the step before it, and keeps half the screen where that is fewer', () => {
    // a 3x screen on Auto: level 2 draws 1 pixel per CSS px; the light map (level 3) must not go back up to 1.5
    const css = (dpr: number, lite: boolean, level: number): number => dpr * mapCanvasFactor(dpr, lite, mapBackingScale(dpr, 'auto', 'auto', level));
    expect(css(3, false, 2)).toBe(1);
    expect(css(3, true, 3)).toBe(1);
    expect(css(3, true, 3)).toBeLessThanOrEqual(css(3, false, 2));
    // a 2x screen: the light map at 1 pixel per CSS px, as before; a 1x screen: half, as before
    expect(css(2, true, 3)).toBe(1);
    expect(css(1, true, 3)).toBe(LITE_MAP_FACTOR);
    // Low quality (light map) with Faster on a 3x screen: Faster counts too
    expect(3 * mapCanvasFactor(3, true, mapBackingScale(3, 'fast', 'low', 0))).toBe(1);
    // Low quality, Sharpest, 2x: the light map's own half
    expect(mapCanvasFactor(2, true, mapBackingScale(2, 'full', 'low', 0))).toBe(LITE_MAP_FACTOR);
    // not the light map: the backing scale over the dpr
    expect(mapCanvasFactor(2, false, 1.5)).toBe(0.75);
  });

  it('is a Display setting, Auto by default; bad saved values fall back', () => {
    expect(DEFAULT_SETTINGS.mapSharpness).toBe('auto');
    expect(DISPLAY_KEYS).toContain('mapSharpness');
    expect(parseSettings({ mapSharpness: 'fast' }).mapSharpness).toBe('fast');
    expect(parseSettings({ mapSharpness: 'blurry' }).mapSharpness).toBe('auto');
  });
});
