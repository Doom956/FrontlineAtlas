// Auto graphics quality while playing (look only; nothing here touches the sim). When Settings > Graphics quality is
// Auto and frames stay slow, the heaviest visual extras go off in steps; when frames stay fast for a good while, they
// come back one step at a time.
//   level 1  night lights and the glow round blasts off; on a high-resolution screen the map is drawn at 1.5 screen
//            pixels per CSS px instead of every screen pixel (Map sharpness Auto, mapBackingScale)
//   level 2  map effects (smoke, ripples, blasts, flashes) and animated details off: trains drawn as dots; the map at
//            1 pixel per CSS px
//   level 3  the light map (half the sharpness, fewer frames a second)
// High and Low are the player's own choice and are never changed: the level is 0 then. Only the map's own canvas gets
// coarser: the names, markers and units over it and every button and text stay at the screen's full resolution.
// The step logic (AutoQuality) is plain numbers in, a level out, so tests drive it with made-up frame times.
import { getSettings, type MapSharpness, type Quality } from '../settings/store';

export const AQ_MAX_LEVEL = 3;
export interface AutoQualityOptions {
  /** the slow check looks at this much time (ms) */
  windowMs: number;
  /** step down when the median frame time over the window is above this (ms) ... */
  slowMedianMs: number;
  /** ... or when at least this share of the frames took longer than longMs */
  slowShare: number;
  longMs: number;
  /** step up after this long (ms) without a slow frame and with the median below upMedianMs[level] (the level now) */
  upWindowMs: number;
  upMedianMs: readonly number[];
  /** a step down this soon (ms) after a step up doubles the wait for the next step up (up to maxUpWindowMs) */
  flickerMs: number;
  maxUpWindowMs: number;
  /** the checks run at most this often (ms) */
  checkEveryMs: number;
}
export const AQ_DEFAULTS: Readonly<AutoQualityOptions> = {
  windowMs: 3000,
  slowMedianMs: 33,
  slowShare: 0.3,
  longMs: 50,
  upWindowMs: 12000,
  // index = the level being left: 0 unused; 1 and 2 need a frame time of a 50+ fps machine; 3 is judged on the light
  // map's own work time per frame (it is capped to fewer frames a second on purpose), so it needs a small one
  upMedianMs: [0, 20, 20, 10],
  flickerMs: 45000,
  maxUpWindowMs: 96000,
  checkEveryMs: 250,
};

interface Sample {
  t: number;
  v: number;
}

const median = (xs: number[]): number => {
  const a = xs.slice().sort((p, q) => p - q);
  const n = a.length;
  return n ? (n % 2 ? a[(n - 1) >> 1] : (a[n / 2 - 1] + a[n / 2]) / 2) : 0;
};

export class AutoQuality {
  level = 0;
  private samples: Sample[] = [];
  private nextCheck = 0;
  private upWindow: number;
  private lastUpAt = -1e12;
  private readonly o: AutoQualityOptions;

  constructor(opts: Partial<AutoQualityOptions> = {}) {
    this.o = { ...AQ_DEFAULTS, ...opts };
    this.upWindow = this.o.upWindowMs;
  }

  /** A new game: full quality again, nothing measured yet. */
  reset(): void {
    this.level = 0;
    this.samples.length = 0;
    this.nextCheck = 0;
    this.upWindow = this.o.upWindowMs;
    this.lastUpAt = -1e12;
  }

  /**
   * One frame. `ms` is its cost (the time since the last frame, or the work done when the frame rate is capped on
   * purpose), `now` a clock in ms, `auto` whether the setting is Auto (anything else: level 0, nothing measured).
   * Returns the new level when it changed, else null.
   */
  push(ms: number, now: number, auto: boolean): number | null {
    if (!auto) {
      if (this.level === 0 && !this.samples.length) return null;
      const changed = this.level !== 0;
      this.reset();
      return changed ? 0 : null;
    }
    this.samples.push({ t: now, v: ms });
    const keep = now - Math.max(this.upWindow, this.o.windowMs) - 1000;
    let cut = 0;
    while (cut < this.samples.length && this.samples[cut].t < keep) cut++;
    if (cut > 0) this.samples.splice(0, cut);
    if (now < this.nextCheck) return null;
    this.nextCheck = now + this.o.checkEveryMs;
    return this.check(now);
  }

  private span(from: number): Sample[] {
    const out: Sample[] = [];
    for (const s of this.samples) if (s.t >= from) out.push(s);
    return out;
  }

  private check(now: number): number | null {
    const o = this.o;
    // slow: the whole window is filled and its frames are slow
    const win = this.span(now - o.windowMs);
    const filled = win.length >= 4 && win[0].t <= now - o.windowMs * 0.9;
    if (filled && this.level < AQ_MAX_LEVEL) {
      const med = median(win.map((s) => s.v));
      const long = win.filter((s) => s.v > o.longMs).length / win.length;
      if (med > o.slowMedianMs || long >= o.slowShare) {
        // stepping down soon after stepping up means the machine could not hold it: wait longer before the next try
        if (now - this.lastUpAt < o.flickerMs) this.upWindow = Math.min(o.maxUpWindowMs, this.upWindow * 2);
        return this.move(+1, now);
      }
    }
    // fast for a good while: bring one step back
    if (this.level > 0) {
      const up = this.span(now - this.upWindow);
      if (up.length >= 30 && up[0].t <= now - this.upWindow * 0.95) {
        const med = median(up.map((s) => s.v));
        const worst = Math.max(...up.map((s) => s.v));
        if (med < o.upMedianMs[this.level] && worst < o.longMs * 2) {
          this.lastUpAt = now;
          return this.move(-1, now);
        }
      }
    }
    return null;
  }

  private move(dir: 1 | -1, now: number): number {
    this.level += dir;
    // what was measured belongs to the old level: the new one is judged on its own frames
    this.samples.length = 0;
    this.nextCheck = now + this.o.checkEveryMs;
    return this.level;
  }
}

// ------------------------------------------------------------------------------------------------ the page's level

/** the monitor of the page (main.ts feeds it every drawn frame) */
export const autoQuality = new AutoQuality();

/** The Auto level now: 0 unless Graphics quality is Auto and frames have been slow. */
export function autoLevel(): number {
  return autoQuality.level;
}

/** Test and debug hook: sets the level by hand (Auto quality only; the next frames may move it again). */
export function forceAutoLevel(level: number): void {
  autoQuality.level = Math.max(0, Math.min(AQ_MAX_LEVEL, Math.floor(level)));
}

/** True when the Settings' quality is Auto. */
export function qualityIsAuto(): boolean {
  return getSettings().quality === 'auto';
}

// ------------------------------------------------------------------------------------------------ map sharpness

/** Map canvas pixels per CSS px that Auto steps down to on a high-resolution screen, by level (index = level). */
export const AQ_MAP_SCALE: readonly number[] = [Infinity, 1.5, 1, 1];

/**
 * Pixels per CSS px the map's own canvas (the WebGL terrain and borders, render/glmap.ts) is drawn at on a screen of
 * `dpr`: every screen pixel for Map sharpness Full (and Auto at level 0 or High quality), one per CSS px for Faster, and
 * on Auto quality the steps of AQ_MAP_SCALE as frames stay slow. Never above dpr; a 1x screen is never changed. The
 * light map (level 3, Low) uses half the screen resolution or this, whichever is lower (renderer.ts).
 */
export function mapBackingScale(dpr: number, sharpness: MapSharpness = getSettings().mapSharpness, quality: Quality = getSettings().quality, level = autoLevel()): number {
  const d = dpr > 0 ? dpr : 1;
  if (sharpness === 'full') return d;
  if (sharpness === 'fast') return Math.min(d, 1);
  if (quality !== 'auto') return d;
  return Math.min(d, AQ_MAP_SCALE[Math.max(0, Math.min(AQ_MAP_SCALE.length - 1, level))]);
}

/** Software rendering (no GPU): the light map (render/glmap.ts lite) is drawn at this fraction of the screen's pixels. */
export const LITE_MAP_FACTOR = 0.5;

/**
 * The map canvas size as a fraction of the overlay canvas (screen pixels) on a screen of `dpr`: mapBackingScale / dpr,
 * and on the light map the lower of that and LITE_MAP_FACTOR, so a later Auto step never draws more pixels than an
 * earlier one (a 3x screen: level 2 at 1 pixel per CSS px, the light map too, not 1.5).
 */
export function mapCanvasFactor(dpr: number, lite: boolean, backing = mapBackingScale(dpr)): number {
  const d = dpr > 0 ? dpr : 1;
  const sharp = backing / d;
  return lite ? Math.min(LITE_MAP_FACTOR, sharp) : sharp;
}
