// Screen-space overlays: effect radius rings, capital stars, missile / bomber target reticles, explosions,
// floating texts, the hovered tile, the selection and target-mode previews (build ghost, strike circles, routes).
import { buildingAt } from '../../sim/buildings';
import { barrageRadius } from '../../sim/barrage';
import { ATOM_CORE_RADIUS, ATOM_RADIUS, BARRAGE_DELAY, BARRAGE_RADIUS, BUILDINGS, CRUISE, FORT_RADIUS_TECH, ROCKET_RADIUS, TICKS_PER_SECOND, UNITS } from '../../sim/config';
import { barrageRange } from '../../sim/barrage';
import { airfieldRadius, isDisabled, samRadius } from '../../sim/buildings';
import { areAllied } from '../../sim/diplomacy';
import { paradropRange } from '../../sim/units';
import { hasTech } from '../../sim/tech';
import { isTribe } from '../../sim/types';
import type { Building, BuildingType, Effect, GameState } from '../../sim/types';
import type { Camera } from '../camera';
import { drawMarker, type BuildingIconId } from '../icons';
import type { Snap } from '../placement';
import { FLOATER_MS, type UiState } from '../uiState';
import { barrageReach, fmtR, strikeOfMode, strikeTarget, type StrikeTarget } from '../strikes';
import { areaActive } from '../areaStrike';
import { bombReach, bomberRadiusOf } from '../airSim';
import { cruiseTarget, type CruiseTarget } from '../cruise';
import { shelterLine } from '../counterUi';
import { antiRadarPick, antiRadarSams } from '../antiRadarUi';
import { antiRadarReach } from '../../sim/antiRadar';
import { STEALTH } from '../../sim/config';
import { stealthTarget, type StealthTarget } from '../stealth';
import { enemyFlakLabel, knownEnemyFlak, myFlakFactor } from '../defenseView';
import { batteryRange, batterySites, flakRadius, flakSiteCut, hasTrackingRadar, isBatterySite, isFlakSite, radarRadius } from '../../sim/defense';
import { DEFENSE } from '../../sim/config';
import { isWater } from '../../sim/types';
import { stealthRadius, stealthReach } from '../../sim/units';
import { unitVisibleTo } from '../../sim/techtree';
import { cruiseReloadLeft } from '../../sim/units';
import { bulkPreviews, bulkPreviewText, effectiveCount } from '../hud/buildMenu';
import { shiftHeld } from '../hud/quickBar';
import { ACCENT_FILL_RGB, ACCENT_RGB, ACCENT_TEXT, accentStroke, clamp, css, dashedLine, haloText, MAP_LABEL_FAMILY, MAP_NUM_FAMILY, mix, pill, setTracking, type RGB } from './common';

/** The map overlay accent (render/common.ts) as 'r,g,b' for the strike discs: your launch sites, reach and aim. */
const ACC = ACCENT_RGB.join(',');
import type { UnitLayer } from './units';
/** Anti-radar aiming: a SAM site whose radar is on (the Tracking Radar green). */
const RADAR_ON = '#5dff8a';
import type { FogView } from '../fog/fogView';
import { markerSize } from './buildings';
import { displayColor, type DisplayRole } from './palette';

const RING_TYPES: readonly BuildingType[] = ['fort', 'sam', 'airfield', 'watchtower'];
const EFFECT_SECONDS = 1.5;

export function ringRadius(state: GameState, type: BuildingType, owner: number): number {
  const p = state.players[owner];
  if (type === 'fort') return p && hasTech(p, 'fortification') ? FORT_RADIUS_TECH : BUILDINGS.fort.radius;
  if (type === 'watchtower') return BUILDINGS.watchtower.radius * (p && hasTech(p, 'radar') ? 2 : 1);
  return BUILDINGS[type].radius;
}

/** Your land smaller than this on screen (px across): the capital gets a pulsing locator ring. */
const LOCATOR_PX = 40;

export class Overlays {
  /** first ETA (s) seen per missile / bomber, for the countdown ring */
  private etas = new Map<number, number>();
  private w = 1;
  /** the strike check under the cursor, refreshed when the tile, mode or a few ticks change */
  private targetKey = '';
  private target: StrikeTarget | null = null;
  /** barrage reach shading: the mask as a small canvas, rebuilt every 2 s of game time while aiming */
  private reachKey = '';
  private reachCanvas: HTMLCanvasElement | null = null;
  private reachCell = 1;
  /** muted map shade per colour and role, as 'r,g,b' (see mutedRgb) */
  private muted = new Map<string, string>();
  /** fog of war view (set by the renderer each frame; null or inactive = no fog) */
  fog: FogView | null = null;
  private get fv(): FogView | null {
    return this.fog?.active ? this.fog : null;
  }

  reset(w: number): void {
    this.etas.clear();
    this.w = w;
  }

  private ring(ctx: CanvasRenderingContext2D, cam: Camera, tile: number, radius: number, color: RGB, strong: boolean): void {
    const s = cam.tileToScreen((tile % this.w) + 0.5, ((tile / this.w) | 0) + 0.5);
    ctx.beginPath();
    ctx.arc(s.x, s.y, radius * cam.zoom, 0, Math.PI * 2);
    ctx.fillStyle = css(color, strong ? 0.1 : 0.05);
    ctx.fill();
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = (strong ? 1.5 : 1) + 1.75;
    ctx.strokeStyle = `rgba(10,18,44,${strong ? 0.4 : 0.22})`;
    ctx.stroke();
    ctx.lineWidth = strong ? 1.5 : 1;
    ctx.strokeStyle = css(color, strong ? 0.85 : 0.4);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /**
   * A flak zone (sim/defense.ts): a dark grey dotted ring with a faint smoke fill and its label on top ("Enemy flak:
   * bombs -35%"); the label only when the ring is big enough on screen.
   */
  flakRing(ctx: CanvasRenderingContext2D, cam: Camera, tile: number, radius: number, label: string, showLabel: boolean): void {
    const s = cam.tileToScreen((tile % this.w) + 0.5, ((tile / this.w) | 0) + 0.5);
    const R = radius * cam.zoom;
    if (s.x < -R || s.y < -R || s.x > cam.viewW + R || s.y > cam.viewH + R) return;
    ctx.beginPath();
    ctx.arc(s.x, s.y, R, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(40,42,46,0.10)';
    ctx.fill();
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(235,236,238,0.35)';
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(38,40,44,0.95)';
    ctx.stroke();
    ctx.setLineDash([]);
    if (showLabel && R >= 34) {
      ctx.font = `600 11px ${MAP_LABEL_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      haloText(ctx, label, s.x, s.y - R - 3, 'rgba(236,237,240,0.98)', 11, 1);
    }
  }

  /**
   * A coastal battery's reach (sim/defense.ts): a steel-blue dashed arc drawn only where it lies over water, with its
   * label at the arc's top ("Coastal battery: 30 tiles") when big enough on screen.
   */
  batteryArc(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, tile: number, radius: number, label: string, showLabel: boolean): void {
    const w = this.w;
    const cx = (tile % w) + 0.5;
    const cy = ((tile / w) | 0) + 0.5;
    const s = cam.tileToScreen(cx, cy);
    const R = radius * cam.zoom;
    if (s.x < -R || s.y < -R || s.x > cam.viewW + R || s.y > cam.viewH + R) return;
    const map = state.map;
    const n = Math.max(48, Math.min(256, Math.round(R / 3)));
    const wet = (a: number): boolean => {
      const x = Math.floor(cx + Math.cos(a) * radius);
      const y = Math.floor(cy + Math.sin(a) * radius);
      return x >= 0 && y >= 0 && x < map.width && y < map.height && isWater(map.terrain[y * w + x]);
    };
    ctx.beginPath();
    let open = false;
    let top: { x: number; y: number } | null = null;
    for (let k = 0; k <= n; k++) {
      const a = (k / n) * Math.PI * 2;
      if (!wet(a)) {
        open = false;
        continue;
      }
      const x = s.x + Math.cos(a) * R;
      const y = s.y + Math.sin(a) * R;
      if (!top || y < top.y) top = { x, y };
      if (open) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      open = true;
    }
    ctx.setLineDash([7, 4]);
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(10,18,44,0.45)';
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(120,160,205,0.95)';
    ctx.stroke();
    ctx.setLineDash([]);
    if (showLabel && top && R >= 40) {
      ctx.font = `600 11px ${MAP_LABEL_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      haloText(ctx, label, top.x, top.y - 3, 'rgba(214,228,244,0.98)', 11, 1);
    }
  }

  /** A known enemy tracking radar circle (aiming a stealth strike): a green dashed ring with its label. */
  private radarRing(ctx: CanvasRenderingContext2D, cam: Camera, tile: number, radius: number, showLabel: boolean): void {
    const s = cam.tileToScreen((tile % this.w) + 0.5, ((tile / this.w) | 0) + 0.5);
    const R = radius * cam.zoom;
    if (s.x < -R || s.y < -R || s.x > cam.viewW + R || s.y > cam.viewH + R) return;
    ctx.beginPath();
    ctx.arc(s.x, s.y, R, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(93,255,138,0.06)';
    ctx.fill();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(6,24,12,0.45)';
    ctx.stroke();
    ctx.lineWidth = 1.75;
    ctx.strokeStyle = 'rgba(93,255,138,0.9)';
    ctx.stroke();
    ctx.setLineDash([]);
    if (showLabel && R >= 34) {
      ctx.font = `600 11px ${MAP_LABEL_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      haloText(ctx, `Enemy radar: spots you after ${DEFENSE.radarLockSeconds} s inside`, s.x, s.y + R + 3, 'rgba(200,255,214,0.98)', 11, 1);
    }
  }

  /**
   * Coastal battery arcs: the selected own battery's, and the hostile ones you see or remember within 15 tiles of
   * their reach from one of your warships.
   */
  private batteryArcs(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, ui: UiState, me: number): void {
    const sel = ui.selectedTile;
    const w = this.w;
    if (sel >= 0 && sel < state.map.owner.length && ui.mode.kind === 'none') {
      const b = buildingAt(state, sel);
      if (b && b.owner === me && b.buildLeft <= 0 && isBatterySite(state, b)) this.batteryArc(ctx, state, cam, b.tile, batteryRange(b), `Your coastal battery: ${batteryRange(b)} tiles`, true);
    }
    if (me <= 0) return;
    const sites = batterySites(state);
    if (!sites.length) return;
    const ships = state.units.filter((u) => u.owner === me && u.type === 'warship' && u.hp > 0);
    if (!ships.length) return;
    const fog = this.fv;
    let labels = 0;
    for (const b of sites) {
      if (b.owner === me || areAllied(state, me, b.owner)) continue;
      if (fog && fog.buildingAt(state, b.tile)?.type !== b.type) continue; // fog of war: seen or remembered there
      const r = batteryRange(b);
      const bx = b.tile % w;
      const by = (b.tile / w) | 0;
      const near = r + 15;
      if (!ships.some((u) => (u.x - bx) ** 2 + (u.y - by) ** 2 <= near * near)) continue;
      this.batteryArc(ctx, state, cam, b.tile, r, `Enemy coastal battery: ${r} tiles`, labels++ < 4);
    }
  }

  /** Effect radius of the hovered building, or of the building being placed (plus your others of that type). */
  rings(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, ui: UiState, snap: Snap | null, me: number): void {
    const hover = ui.hoverTile;
    if (ui.mode.kind === 'build' && RING_TYPES.includes(ui.mode.building)) {
      const type = ui.mode.building;
      for (const b of state.buildings.values()) {
        if (b.owner === me && b.type === type) this.ring(ctx, cam, b.tile, ringRadius(state, type, me), [180, 220, 255], false);
      }
      const at = snap && snap.tile >= 0 ? snap.tile : hover;
      if (at >= 0) this.ring(ctx, cam, at, ringRadius(state, type, me), [255, 255, 255], true);
    }
    // a selected own Fort or City with Flak Guns: its flak zone (sim/defense.ts)
    const sel = ui.selectedTile;
    if (sel >= 0 && sel < state.map.owner.length && ui.mode.kind === 'none') {
      const b = buildingAt(state, sel);
      if (b && b.owner === me && isFlakSite(state, b)) this.flakRing(ctx, cam, b.tile, flakRadius(b), `Your flak: enemy bombs -${Math.round(flakSiteCut(b) * 100)}%`, true);
    }
    this.batteryArcs(ctx, state, cam, ui, me); // Coastal Batteries (sim/defense.ts)
    if (hover >= 0 && ui.mode.kind !== 'build') {
      // fog of war: the building you see or remember there (none where you never looked)
      const fog = this.fv;
      const b = fog ? fog.buildingAt(state, hover) : buildingAt(state, hover);
      if (b && RING_TYPES.includes(b.type)) {
        const c = state.players[b.owner]?.color ?? [255, 255, 255];
        this.ring(ctx, cam, hover, ringRadius(state, b.type, b.owner), mix(c, [255, 255, 255], 0.5), true);
      }
    }
  }

  private star(ctx: CanvasRenderingContext2D, x: number, y: number, R: number, fill: string, stroke: string): void {
    ctx.beginPath();
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5;
      const r = k % 2 === 0 ? R : R * 0.45;
      if (k === 0) ctx.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      else ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }

  /**
   * Capital stars: always in the spawn phase (with a name tag and a ring; your own spot breathes), else from
   * `minZoom` on, next to the capital's city marker.
   */
  capitals(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, colors: readonly RGB[], me: number, minZoom: number, nowMs: number): void {
    const spawn = state.phase === 'spawn';
    const pulse = 0.5 + 0.5 * Math.sin(nowMs / 260);
    if (!spawn) this.locator(ctx, state, cam, me, pulse);
    if (!spawn && cam.zoom < minZoom) return;
    const v = cam.visibleTiles(8);
    const fog = this.fv;
    for (const p of state.players) {
      if (!p || p.id === 0 || p.capital < 0 || (!p.alive && !spawn) || (spawn && !p.spawned)) continue;
      // fog of war: only capitals in view or remembered (fog/fogView.ts)
      const cap = fog ? fog.knownCapital(state, p.id) : p.capital;
      if (cap < 0) continue;
      const x = cap % this.w;
      const y = (cap / this.w) | 0;
      if (x < v.x0 || x >= v.x1 || y < v.y0 || y >= v.y1) continue;
      const tribe = isTribe(p);
      // tribes get no star once the game runs: a star on every small parcel was only noise
      if (tribe && (!spawn || cam.zoom < 1.5)) continue;
      const s = cam.tileToScreen(x + 0.5, y + 0.5);
      const hasBuilding = state.map.building[cap] !== 0;
      const R = clamp(cam.zoom * 0.6, 5, 10) * (tribe ? 0.7 : 1);
      // top-left of the capital's city marker (its level badge sits top-right)
      const off = hasBuilding ? markerSize(cam.zoom) * 0.62 : 0;
      const sx = s.x - off;
      const sy = s.y - off;
      if (spawn) {
        const own = p.id === me;
        const rr = Math.max(R * 1.8, (own ? 5 : 3.5) * cam.zoom) * (own ? 1 + 0.25 * pulse : 1);
        ctx.beginPath();
        ctx.arc(s.x, s.y, rr, 0, Math.PI * 2);
        ctx.lineWidth = own ? 1.75 : 1.25;
        ctx.strokeStyle = own ? `rgba(255,255,255,${0.55 + 0.4 * pulse})` : css(p.color, tribe ? 0.45 : 0.5 + 0.4 * pulse);
        ctx.stroke();
      }
      if (p.id === me && !spawn) {
        // your own capital: a white ring around the star, so it stands out from the others
        ctx.beginPath();
        ctx.arc(sx, sy, R * 1.45, 0, Math.PI * 2);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.stroke();
      }
      this.star(ctx, sx, sy, R, css(colors[p.id] ?? p.color), p.id === me ? '#ffffff' : '#141414');
      if (spawn && p.id !== me && (!tribe || cam.zoom >= 3)) {
        // the nation's own mixed case at 600 with a hair of tracking, as the names on the map (no spaced capitals)
        ctx.font = tribe ? `500 12px ${MAP_LABEL_FAMILY}` : `600 13px ${MAP_LABEL_FAMILY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        const track = tribe ? 0 : 0.26;
        setTracking(ctx, track);
        haloText(ctx, p.name, sx + track / 2, sy - R - 2, tribe ? 'rgba(232,234,238,0.85)' : 'rgba(255,255,255,0.94)', 12);
        setTracking(ctx, 0);
      }
    }
  }

  /**
   * "You are here": while your land is smaller than about LOCATOR_PX on screen, a pulsing white ring (and a star)
   * around your capital, so a new player finds their nation at any zoom.
   */
  private locator(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, me: number, pulse: number): void {
    const p = me > 0 ? state.players[me] : undefined;
    if (!p || !p.alive || p.capital < 0) return;
    const size = Math.sqrt(Math.max(1, p.tiles)) * cam.zoom;
    if (size >= LOCATOR_PX) return;
    const s = cam.tileToScreen((p.capital % this.w) + 0.5, ((p.capital / this.w) | 0) + 0.5);
    if (s.x < -40 || s.y < -40 || s.x > cam.viewW + 40 || s.y > cam.viewH + 40) return;
    const r = Math.max(size * 0.55, 9) + 2.5 * pulse;
    ctx.beginPath();
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.stroke();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = `rgba(255,255,255,${0.55 + 0.35 * pulse})`;
    ctx.stroke();
    ctx.font = `600 11px ${MAP_LABEL_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    setTracking(ctx, 1.2);
    haloText(ctx, 'YOU', s.x + 0.6, s.y - r - 2, 'rgba(255,255,255,0.92)', 11);
    setTracking(ctx, 0);
  }

  /** Muted map shade of a nation (the same calm colour the territory is painted with), lightened so a thin line reads over land. */
  private mutedRgb(colors: readonly RGB[], state: GameState, owner: number, me: number): string {
    const p = state.players[owner];
    const base = colors[owner] ?? p?.color ?? [200, 200, 200];
    const role: DisplayRole = owner === me ? 'own' : p && isTribe(p) ? 'tribe' : 'nation';
    const key = `${base[0]},${base[1]},${base[2]}|${role}`;
    let v = this.muted.get(key);
    if (v === undefined) {
      const m = mix(displayColor(base, { role }), [255, 255, 255], 0.3);
      v = `${m[0]},${m[1]},${m[2]}`;
      if (this.muted.size > 256) this.muted.clear();
      this.muted.set(key, v);
    }
    return v;
  }

  /**
   * A strike's blast disc at its exact map radius (`radius` tiles x zoom): a translucent fill and a crisp thin edge,
   * plus a small centre mark so the target is found even when the disc is only a few pixels wide.
   */
  private blastDisc(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, z: number, rgb: string, fillA: number, lineA: number, lineW = 1.25): number {
    const R = radius * z;
    if (R >= 1.5) {
      ctx.beginPath();
      ctx.arc(x, y, R, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${rgb},${fillA})`;
      ctx.fill();
      // a faint dark under-stroke keeps the thin edge crisp over light and dark land
      ctx.lineWidth = lineW + 1.5;
      ctx.strokeStyle = `rgba(8,10,16,${(0.3 * lineA).toFixed(3)})`;
      ctx.stroke();
      ctx.lineWidth = lineW;
      ctx.strokeStyle = `rgba(${rgb},${lineA})`;
      ctx.stroke();
    }
    return R;
  }

  private centreMark(ctx: CanvasRenderingContext2D, x: number, y: number, rgb: string, a: number): void {
    ctx.beginPath();
    ctx.moveTo(x - 4, y);
    ctx.lineTo(x + 4, y);
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y + 4);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = `rgba(${rgb},${a})`;
    ctx.stroke();
  }

  /** Thin countdown arc just outside the disc: full at launch, empty at impact. */
  private countdownArc(ctx: CanvasRenderingContext2D, x: number, y: number, R: number, left: number, rgb: string, a: number, w: number): void {
    if (left <= 0.001) return;
    ctx.beginPath();
    ctx.arc(x, y, R + 3, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left);
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgba(${rgb},${a})`;
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  /**
   * Missiles, atom bombs and bombing runs in flight: the blast disc at the target (exact radius) with a thin
   * countdown arc. Red when it is your land, your own colour (muted) for your strikes, the attacker's muted colour
   * for strikes between other nations (lighter, so the map stays calm). Cargo planes keep a small drop mark.
   */
  telegraphs(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, units: UnitLayer, frac: number, me: number, nowMs: number, colors: readonly RGB[] = []): void {
    if (me <= 0 || state.units.length === 0) return;
    const z = cam.zoom;
    const pulse = 0.5 + 0.5 * Math.sin(nowMs / 160);
    const live = new Set<number>();
    for (const u of state.units) {
      const kind = u.type;
      const strike = kind === 'rocket' || kind === 'atomBomb' || kind === 'cruiseMissile' || ((kind === 'bomber' || kind === 'stealthBomber') && u.state === 0);
      const drop = kind === 'transportPlane' && u.state === 0;
      if (!strike && !drop) continue;
      const own = u.owner === me;
      const atMe = !own && state.map.owner[u.target] === me;
      if (drop && !own && !atMe) continue;
      // fog of war: others' strikes only while the plane or missile is seen (launches at you also come as an alert)
      if (!own && this.fv && !this.fv.unitShown(state, u)) continue;
      // a stealth bomber: others see its strike only once it is shown to them (stealthSight.ts), fog or not
      if (kind === 'stealthBomber' && !own && !unitVisibleTo(state, me, u)) continue;
      live.add(u.id);
      const tx = (u.target % this.w) + 0.5;
      const ty = ((u.target / this.w) | 0) + 0.5;
      const p = units.pos(u, frac);
      const dist = Math.hypot(tx - (p.x + 0.5), ty - (p.y + 0.5));
      const eta = dist / Math.max(0.1, UNITS[kind].speed);
      let eta0 = this.etas.get(u.id);
      if (eta0 === undefined || eta0 < eta) {
        eta0 = Math.max(eta, 0.1);
        this.etas.set(u.id, eta0);
      }
      const s = cam.tileToScreen(tx, ty);
      const outer = kind === 'atomBomb' ? ATOM_RADIUS : kind === 'rocket' ? ROCKET_RADIUS : kind === 'cruiseMissile' ? CRUISE.radius : kind === 'stealthBomber' ? stealthRadius(state, u.owner) : kind === 'transportPlane' ? 2.5 : bomberRadiusOf(state, u.owner);
      const R = outer * z;
      if (s.x < -R - 20 || s.y < -R - 20 || s.x > cam.viewW + R + 20 || s.y > cam.viewH + R + 20) continue;
      // strikes between others stay faint and vanish when they would only be specks
      if (!own && !atMe && R < 4) continue;
      const rgb = atMe ? '236,74,58' : this.mutedRgb(colors, state, u.owner, me);
      const k = atMe ? 1 : own ? 0.75 : 0.55;
      const calm = atMe ? 0.1 + 0.06 * pulse : 0.07 * k;
      const edge = atMe ? 0.7 + 0.25 * pulse : 0.7 * k;
      if (kind === 'atomBomb') {
        this.blastDisc(ctx, s.x, s.y, ATOM_RADIUS, z, rgb, calm * 0.7, edge * 0.8);
        this.blastDisc(ctx, s.x, s.y, ATOM_CORE_RADIUS, z, rgb, calm * 1.3, edge);
      } else {
        this.blastDisc(ctx, s.x, s.y, outer, z, rgb, calm, edge);
      }
      this.centreMark(ctx, s.x, s.y, rgb, Math.min(1, edge + 0.2));
      const left = clamp(eta / eta0, 0, 1);
      this.countdownArc(ctx, s.x, s.y, Math.max(R, 5), left, rgb, atMe ? 0.95 : 0.7 * k + 0.15, atMe ? 1.75 : 1.25);
      if (atMe || (own && z >= 1.5)) {
        const label = `${eta < 9.95 ? eta.toFixed(1) : Math.round(eta)}s`;
        ctx.font = `500 11px ${MAP_NUM_FAMILY}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        haloText(ctx, label, s.x, s.y - Math.max(R, 5) - 6, atMe ? '#ffb3aa' : '#ffffff', 11);
      }
    }
    for (const id of this.etas.keys()) if (!live.has(id)) this.etas.delete(id);
  }

  /**
   * Artillery barrages in flight: the BARRAGE_RADIUS disc where the shells will land with a thin countdown arc (red
   * when it is your land, else the shooter's muted colour) and shells arcing in over the last second.
   */
  barrages(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, frac: number, me: number, nowMs: number, colors: readonly RGB[] = []): void {
    const list = state.barrages;
    if (!list || list.length === 0) return;
    const z = cam.zoom;
    const now = state.tick + frac;
    const pulse = 0.5 + 0.5 * Math.sin(nowMs / 160);
    for (const b of list) {
      const s = cam.tileToScreen((b.tile % this.w) + 0.5, ((b.tile / this.w) | 0) + 0.5);
      const radius = b.radius ?? BARRAGE_RADIUS;
      const R = radius * z;
      if (s.x < -R - 40 || s.y < -R - 40 || s.x > cam.viewW + R + 40 || s.y > cam.viewH + R + 40) continue;
      const atMe = me > 0 && b.owner !== me && b.target === me;
      const mine = b.owner === me;
      if (!atMe && !mine && R < 4) continue;
      if (!atMe && !mine && this.fv && !this.fv.visible(b.tile)) continue; // fog of war: others' barrages only in view
      const rgb = atMe ? '236,74,58' : this.mutedRgb(colors, state, b.owner, me);
      const k = atMe ? 1 : mine ? 0.75 : 0.55;
      const left = clamp((b.hitTick - now) / (BARRAGE_DELAY * TICKS_PER_SECOND), 0, 1);
      this.blastDisc(ctx, s.x, s.y, radius, z, rgb, atMe ? 0.1 + 0.06 * pulse : 0.07 * k, atMe ? 0.7 + 0.25 * pulse : 0.7 * k);
      this.centreMark(ctx, s.x, s.y, rgb, Math.min(1, 0.7 * k + 0.2));
      this.countdownArc(ctx, s.x, s.y, Math.max(R, 5), left, rgb, atMe ? 0.95 : 0.7 * k + 0.15, atMe ? 1.75 : 1.25);
      if (!atMe && !mine) continue;
      // shells: thin streaks coming down from the upper left onto points of the disc
      const p = 1 - left;
      const span = Math.max(R, 12);
      for (let n = 0; n < 5; n++) {
        const a = (n * 2.4 + b.id) % (Math.PI * 2);
        const rr = span * (0.2 + 0.7 * (((n * 53 + b.id) % 10) / 10));
        const tx = s.x + Math.cos(a) * rr;
        const ty = s.y + Math.sin(a) * rr;
        const q = clamp(p * 1.25 - n * 0.06, 0, 1);
        if (q <= 0) continue;
        const sx = tx - (1 - q) * (60 + span);
        const sy = ty - (1 - q) * (90 + span) + (1 - q) * (1 - q) * 30;
        // a pixel shell with a short fading smoke tracer behind it (fx/pixelFx.ts style)
        const g = z < 11 ? 1 : 2;
        ctx.fillStyle = 'rgba(196,196,190,0.35)';
        ctx.fillRect(Math.round(sx - 6), Math.round(sy - 9), g * 2, g * 2);
        ctx.fillStyle = 'rgba(214,214,208,0.6)';
        ctx.fillRect(Math.round(sx - 3), Math.round(sy - 4.5), g * 2, g * 2);
        ctx.fillStyle = '#ffd84a';
        ctx.fillRect(Math.round(sx) - g, Math.round(sy) - g, g * 2, g * 2);
        ctx.fillStyle = '#fffbe8';
        ctx.fillRect(Math.round(sx) - g, Math.round(sy) - g, g, g);
      }
    }
  }

  effects(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, frac: number): void {
    const z = cam.zoom;
    const fog = this.fv;
    const w = state.map.width;
    for (const e of state.effects) {
      // fog of war: explosions and shots only where you see
      if (fog && !fog.visible(Math.max(0, Math.min(state.map.height - 1, Math.floor(e.y))) * w + Math.max(0, Math.min(w - 1, Math.floor(e.x))))) continue;
      const age = (state.tick - e.tick + frac) / TICKS_PER_SECOND;
      const t = age / EFFECT_SECONDS;
      if (t < 0 || t >= 1) continue;
      const s = cam.tileToScreen(e.x, e.y);
      const reach = Math.max(e.radius, 1) * z * 2 + 40;
      if (e.kind !== 'shot' && (s.x < -reach || s.y < -reach || s.x > cam.viewW + reach || s.y > cam.viewH + reach)) continue;
      this.effect(ctx, e, s.x, s.y, t, cam);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * A sim effect's map marks. The explosions themselves, shells, tracers and craters are pixel art in fx/pixelFx.ts;
   * here only the exact blast area of a rocket, bomb run, barrage or atom bomb (a thin outline that fades) and the
   * small burst of a tile capture.
   */
  private effect(ctx: CanvasRenderingContext2D, e: Effect, x: number, y: number, t: number, cam: Camera): void {
    const z = cam.zoom;
    if (e.radius >= 4 && e.kind !== 'shot' && e.kind !== 'capture') {
      const f = t < 0.12 ? 1 : Math.max(0, 1 - (t - 0.12) / 0.88);
      const rgb = e.kind === 'nuke' ? '255,214,140' : '255,196,110';
      // the atom bomb's own shockwave is the ring to watch: its blast area stays a faint outline under it
      const k = e.kind === 'nuke' ? 0.25 : 1;
      this.blastDisc(ctx, x, y, e.radius, z, rgb, 0.06 * f * f * k, 0.8 * f * k, 1.25);
    }
    if (e.kind === 'capture') {
      const r = Math.max(3, z * 0.8) * (0.5 + t);
      ctx.globalAlpha = 1 - t;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(255,255,220,1)';
      ctx.beginPath();
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2 + t * 2;
        ctx.moveTo(x + Math.cos(a) * r * 0.3, y + Math.sin(a) * r * 0.3);
        ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  /** "+120 gold" texts rising from a map position; expired ones are removed here. */
  floaters(ctx: CanvasRenderingContext2D, ui: UiState, cam: Camera, nowMs: number): void {
    const list = ui.floaters;
    if (list.length === 0) return;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `500 13px ${MAP_NUM_FAMILY}`;
    let keep = 0;
    for (let k = 0; k < list.length; k++) {
      const f = list[k];
      const t = (nowMs - f.born) / FLOATER_MS;
      if (t >= 1 || t < -0.5) continue;
      list[keep++] = f;
      if (t < 0) continue;
      const s = cam.tileToScreen(f.x, f.y);
      if (s.x < -80 || s.y < -40 || s.x > cam.viewW + 80 || s.y > cam.viewH + 40) continue;
      const y = s.y - 8 - 30 * t;
      ctx.globalAlpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
      haloText(ctx, f.text, s.x, y, f.color, 13);
    }
    list.length = keep;
    ctx.globalAlpha = 1;
  }

  private tileRect(cam: Camera, tile: number, minPx: number): { x: number; y: number; s: number } {
    const c = cam.tileToScreen((tile % this.w) + 0.5, ((tile / this.w) | 0) + 0.5);
    const s = Math.max(minPx, cam.zoom);
    return { x: c.x - s / 2, y: c.y - s / 2, s };
  }

  private cruiseKey = '';
  private cruiseT: CruiseTarget | null = null;
  /** The cruise missile check for the hovered tile (cached per tile, ships and 4 ticks). */
  private cruiseCheck(state: GameState, ui: UiState, ships: readonly number[], tile: number): CruiseTarget | null {
    const me = state.players[state.humanId];
    if (!me) return null;
    const key = `${tile}|${ships.join(',')}|${state.tick >> 2}`;
    if (key !== this.cruiseKey || !this.cruiseT) {
      this.cruiseKey = key;
      this.cruiseT = cruiseTarget(state, me, ships, tile);
    }
    void ui;
    return this.cruiseT;
  }

  private stealthKey = '';
  private stealthT: StealthTarget | null = null;
  /** The stealth strike check for the hovered tile (cached per tile, airfield and 4 ticks). */
  private stealthCheck(state: GameState, airfield: number, tile: number): StealthTarget | null {
    const me = state.players[state.humanId];
    if (!me) return null;
    const key = `${tile}|${airfield}|${state.tick >> 2}`;
    if (key !== this.stealthKey || !this.stealthT) {
      this.stealthKey = key;
      this.stealthT = stealthTarget(state, me, airfield, tile);
    }
    return this.stealthT;
  }

  /** The strike check for the hovered tile (cached per tile, mode and 4 ticks). */
  private check(state: GameState, ui: UiState, tile: number): StrikeTarget | null {
    const me = state.players[state.humanId];
    if (!me || !strikeOfMode(ui.mode) || areaActive(ui)) return null; // Area mode shows the circle, not one hovered tile
    const m = ui.mode;
    const key = `${tile}|${m.kind}|${m.kind === 'missile' ? m.missile + m.silo : m.kind === 'bomb' || m.kind === 'paradrop' ? m.airfield : ''}|${state.tick >> 2}|${ui.attackShare}|${ui.salvo?.bomb}${ui.salvo?.rocket}${ui.salvo?.atomBomb}`;
    if (key !== this.targetKey || !this.target) {
      this.targetKey = key;
      this.target = strikeTarget(state, me, ui, m, tile);
    }
    return this.target;
  }

  /**
   * While aiming a strike: where it can go and what stands in the way. Barrage: the land out of the guns' reach is
   * shaded. Planes and missiles: hostile SAM sites (and, for planes, fighter airfields) show their cover as red
   * dashed rings, and your launch sites are marked.
   */
  strikeZones(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, ui: UiState): void {
    const id = strikeOfMode(ui.mode);
    const me = state.players[state.humanId];
    const cruise = ui.mode.kind === 'cruise';
    // the stealth strike: the SAM sites it slips past show grey (they cannot see it), fighter cover as for bombs
    const stealth = ui.mode.kind === 'stealth';
    if ((!id && !cruise && !stealth) || !me || state.phase !== 'playing') return;
    if (id === 'barrage') {
      this.drawReach(ctx, state, cam, me.id, barrageRange(me));
      return;
    }
    const planes = id === 'bomb' || id === 'paradrop' || stealth;
    const own = id === 'rocket' || id === 'atomBomb' ? 'silo' : cruise ? '' : 'airfield';
    const samRgb: RGB = stealth ? [150, 156, 162] : [226, 72, 52];
    const fog = this.fv;
    for (const b of state.buildings.values()) {
      if (b.buildLeft > 0) continue;
      if (b.owner === me.id) {
        if (b.type === own && id !== 'paradrop') this.ring(ctx, cam, b.tile, 2.5, ACCENT_RGB, true);
        continue;
      }
      if (b.owner <= 0 || areAllied(state, me.id, b.owner)) continue;
      if (fog && !fog.visible(b.tile)) continue; // fog of war: hostile sites you see (remembered ones below)
      if (b.type === 'sam' && !isDisabled(state, b)) this.ring(ctx, cam, b.tile, samRadius(b), samRgb, false);
      else if (planes && b.type === 'airfield' && b.fighters > 0) this.ring(ctx, cam, b.tile, airfieldRadius(b), [226, 120, 52], false);
    }
    // enemy flak zones (sim/defense.ts) for bombs, paratroopers and the stealth strike: labels nearest the cursor first
    if (planes) {
      const kind = id === 'paradrop' ? 'paradrop' : stealth ? 'stealth' : 'bomb';
      const f = myFlakFactor(state, me.id, kind);
      const zones = knownEnemyFlak(state, me.id);
      const hv = ui.hoverTile;
      const w = state.map.width;
      const d2 = (t: number): number => (hv < 0 ? t : ((t % w) - (hv % w)) ** 2 + (((t / w) | 0) - ((hv / w) | 0)) ** 2);
      zones.sort((a, b) => d2(a.tile) - d2(b.tile) || a.tile - b.tile);
      zones.forEach((z, k) => this.flakRing(ctx, cam, z.tile, z.r, enemyFlakLabel(z, f).replace('bombs', kind === 'paradrop' ? 'drop' : 'bombs'), k < 8));
    }
    // the stealth strike: enemy tracking radar circles you have seen (sim/defense.ts), where a 3 s stay gets it spotted
    if (stealth) {
      let n = 0;
      for (const b of state.buildings.values()) {
        if (b.type !== 'sam' || b.buildLeft > 0 || b.owner <= 0 || b.owner === me.id || areAllied(state, me.id, b.owner) || isDisabled(state, b)) continue;
        if (!hasTrackingRadar(state, b.owner)) continue;
        if (fog && fog.buildingAt(state, b.tile)?.type !== 'sam') continue; // seen or remembered there
        this.radarRing(ctx, cam, b.tile, radarRadius(state, b), n++ < 6);
      }
    }
    if (!fog) return;
    // remembered hostile SAM sites and airfields (last seen; their fighters are unknown)
    for (const [tile, r] of fog.buildings) {
      if (fog.visible(tile) || r.owner <= 0 || areAllied(state, me.id, r.owner)) continue;
      if (r.type === 'sam') this.ring(ctx, cam, tile, samRadius(r as Building), samRgb, false);
      else if (planes && r.type === 'airfield') this.ring(ctx, cam, tile, airfieldRadius(r as Building), [226, 120, 52], false);
    }
  }

  private drawReach(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, me: number, range: number): void {
    const key = `${me}|${range}|${Math.floor(state.tick / (2 * TICKS_PER_SECOND))}|${state.map.width}`;
    if (key !== this.reachKey || !this.reachCanvas) {
      this.reachKey = key;
      const mask = barrageReach(state, me, range);
      const c = this.reachCanvas ?? document.createElement('canvas');
      c.width = mask.cw;
      c.height = mask.ch;
      const g = c.getContext('2d');
      if (!g) return;
      const img = g.createImageData(mask.cw, mask.ch);
      const px = img.data;
      for (let i = 0; i < mask.inside.length; i++) {
        const o = i * 4;
        if (mask.inside[i]) {
          // in the guns' reach: a light cobalt wash (the map accent's fill)
          px[o] = ACCENT_FILL_RGB[0];
          px[o + 1] = ACCENT_FILL_RGB[1];
          px[o + 2] = ACCENT_FILL_RGB[2];
          px[o + 3] = 26;
        } else {
          px[o] = 6;
          px[o + 1] = 8;
          px[o + 2] = 10;
          px[o + 3] = 120;
        }
      }
      g.putImageData(img, 0, 0);
      this.reachCanvas = c;
      this.reachCell = mask.cell;
    }
    const c = this.reachCanvas;
    if (!c) return;
    const o = cam.tileToScreen(0, 0);
    const z = cam.zoom;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(c, o.x, o.y, c.width * this.reachCell * z, c.height * this.reachCell * z);
    ctx.restore();
  }

  /**
   * The aiming disc of a strike at the pointer: translucent fill and a crisp thin edge at the exact blast radius in
   * map scale (so it grows and shrinks with the zoom), a small label with the radius, red when the strike is not
   * valid here. An atom bomb passes two rings: the outer blast and the core that turns neutral (a deeper fill).
   */
  private aimDisc(ctx: CanvasRenderingContext2D, cam: Camera, x: number, y: number, ok: boolean, rings: { radius: number; core?: boolean }[], label: string): void {
    const z = cam.zoom;
    let top = 0;
    for (const r of rings) {
      // the atom bomb's core stays warm: a caution inside the accent disc (it hits your own land too)
      const rgb = !ok ? '226,72,52' : r.core ? '240,110,60' : ACC;
      const fill = !ok ? (r.core ? 0.2 : 0.11) : r.core ? 0.2 : rings.length > 1 ? 0.1 : 0.2;
      this.blastDisc(ctx, x, y, r.radius, z, rgb, fill, ok ? 0.95 : 0.9, 1.5);
      top = Math.max(top, r.radius * z);
    }
    this.centreMark(ctx, x, y, ok ? '220,230,254' : '255,170,160', 0.9);
    ctx.font = `600 12px ${MAP_LABEL_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    setTracking(ctx, 0.6);
    const tw = ctx.measureText(label).width;
    const half = tw / 2 + 8;
    const lx = clamp(x, half, Math.max(half, cam.viewW - half));
    const ly = clamp(y - Math.max(top, 8) - 7, 20, Math.max(20, cam.viewH - 8));
    ctx.beginPath();
    ctx.roundRect(lx - tw / 2 - 6, ly - 16, tw + 12, 19, 6);
    ctx.fillStyle = 'rgba(10,13,21,0.62)';
    ctx.fill();
    haloText(ctx, label, lx, ly, ok ? ACCENT_TEXT : '#ffb8ae', 12, 1.2);
    setTracking(ctx, 0);
  }

  private shelterKey = '';
  private shelterT: { line: string; mask: number[] } = { line: '', mask: [] };
  /** The Hardened shelters under an atom bomb aimed at `tile` (cached per tile and 8 ticks). */
  private shelterCheck(state: GameState, tile: number): { line: string; mask: number[] } {
    const key = `${tile}|${state.tick >> 3}`;
    if (key !== this.shelterKey) {
      this.shelterKey = key;
      this.shelterT = shelterLine(state, tile, ATOM_RADIUS);
    }
    return this.shelterT;
  }

  /** Four corner brackets round (x, y): a locked target. */
  private brackets(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
    const k = r * 0.45;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.moveTo(x + sx * r, y + sy * (r - k));
      ctx.lineTo(x + sx * r, y + sy * r);
      ctx.lineTo(x + sx * (r - k), y + sy * r);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** A short note on a dark pill centred at (x, y). */
  private noteBelow(ctx: CanvasRenderingContext2D, cam: Camera, x: number, y: number, text: string, color: string): void {
    ctx.font = `600 12px ${MAP_LABEL_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const tw = ctx.measureText(text).width;
    const half = tw / 2 + 8;
    const lx = clamp(x, half, Math.max(half, cam.viewW - half));
    const ly = clamp(y, 20, Math.max(20, cam.viewH - 8));
    ctx.beginPath();
    ctx.roundRect(lx - tw / 2 - 6, ly - 16, tw + 12, 19, 6);
    ctx.fillStyle = 'rgba(10,13,21,0.7)';
    ctx.fill();
    haloText(ctx, text, lx, ly, color, 12, 1.2);
  }

  /** Selection, hovered tile and the preview of the current target mode. */
  hoverAndPreview(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, ui: UiState, snap: Snap | null, units: UnitLayer, frac: number, dpr: number): void {
    const n = state.map.width * state.map.height;
    const z = cam.zoom;
    if (ui.selectedTile >= 0 && ui.selectedTile < n) {
      const r = this.tileRect(cam, ui.selectedTile, 7);
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.s, r.s);
      accentStroke(ctx, 2);
    }
    const hover = ui.hoverTile;
    if (hover < 0 || hover >= n) return;
    const hs = cam.tileToScreen((hover % this.w) + 0.5, ((hover / this.w) | 0) + 0.5);
    const mode = ui.mode;
    const circle = (radius: number, color: string, fill: string): void => {
      ctx.beginPath();
      ctx.arc(hs.x, hs.y, Math.max(radius * z, 4), 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    const lineFrom = (tile: number, color: string): void => {
      if (tile < 0 || tile >= n) return;
      const a = cam.tileToScreen((tile % this.w) + 0.5, ((tile / this.w) | 0) + 0.5);
      dashedLine(ctx, a.x, a.y, hs.x, hs.y, color);
    };
    switch (mode.kind) {
      case 'build': {
        // exactly what the click will do: build here (green), upgrade that building (blue) or why not (red)
        const at = snap && snap.tile >= 0 ? snap.tile : hover;
        const ok = !!snap && snap.tile >= 0 && snap.ok;
        const up = !!snap && snap.upgrade;
        const tone = ok ? (up ? '#4d7fb3' : '#5c8a3a') : '#b8463a';
        const line = ok ? (up ? 'rgba(130,175,225,0.9)' : 'rgba(150,200,110,0.85)') : 'rgba(230,110,90,0.8)';
        const gs = cam.tileToScreen((at % this.w) + 0.5, ((at / this.w) | 0) + 0.5);
        if (at !== hover) dashedLine(ctx, hs.x, hs.y, gs.x, gs.y, line);
        const size = Math.max(26, clamp(6 + z * 2.3, 14, 40));
        if (up) {
          // highlight the building that will be upgraded
          ctx.beginPath();
          ctx.arc(gs.x, gs.y, size * 0.85, 0, Math.PI * 2);
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = ok ? 'rgba(130,175,225,0.95)' : 'rgba(230,110,90,0.9)';
          ctx.stroke();
        } else {
          const r = this.tileRect(cam, at, 6);
          ctx.fillStyle = ok ? 'rgba(120,180,80,0.45)' : 'rgba(200,70,55,0.45)';
          ctx.fillRect(r.x, r.y, r.s, r.s);
          drawMarker(ctx, mode.building as BuildingIconId, gs.x, gs.y, size, { plate: tone, dpr, alpha: 0.9 });
        }
        let text = ok ? (up ? `Upgrade to level ${snap?.level ?? ''}` : 'Build here') : snap?.error || 'Cannot build here';
        // x3 / x5 (Shift = x5): what the bulk click queues and what it can't afford (hud/buildMenu.ts)
        const bulk = effectiveCount(ui, shiftHeld());
        if (bulk > 1 && state.humanId > 0) {
          const t = bulkPreviewText(bulkPreviews.build(state, state.humanId, mode.building, hover, bulk), mode.building);
          text = t.tone === 'short' ? `${t.text} · ${t.sub}` : t.text;
        }
        pill(ctx, gs.x, gs.y - size / 2 - (up ? size * 0.4 : 0) - 14, text, ok ? (up ? '#82afe1' : '#9cc86e') : '#e6705a', up && ok ? 'up' : 'none');
        break;
      }
      case 'bomb': {
        const t = this.check(state, ui, hover);
        // the reach of each airfield with bombers (dim: none ready there)
        for (const b of state.buildings.values()) {
          if (b.owner !== state.humanId || b.type !== 'airfield' || b.buildLeft > 0) continue;
          if (mode.airfield >= 0 && b.tile !== mode.airfield) continue;
          const c = cam.tileToScreen((b.tile % this.w) + 0.5, ((b.tile / this.w) | 0) + 0.5);
          ctx.beginPath();
          ctx.arc(c.x, c.y, bombReach(state, b) * z, 0, Math.PI * 2);
          ctx.setLineDash([6, 5]);
          if (b.bombers > 0) accentStroke(ctx, 1.5, 0.75);
          else {
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = 'rgba(200,200,200,0.35)';
            ctx.stroke();
          }
          ctx.setLineDash([]);
        }
        // a front strike aims ahead of the push: the disc sits where the bombs will fall, a dashed line from the cursor
        const aim = t && t.ok && t.aim >= 0 && t.aim < n ? t.aim : hover;
        const as = aim === hover ? hs : cam.tileToScreen((aim % this.w) + 0.5, ((aim / this.w) | 0) + 0.5);
        for (const f of t?.siteTiles.length ? t.siteTiles : t ? [t.from] : []) {
          if (f < 0 || f >= n) continue;
          const a = cam.tileToScreen((f % this.w) + 0.5, ((f / this.w) | 0) + 0.5);
          dashedLine(ctx, a.x, a.y, as.x, as.y, 'rgba(255,255,255,0.6)');
        }
        if (aim !== hover) dashedLine(ctx, hs.x, hs.y, as.x, as.y, css(ACCENT_RGB, 0.9));
        const r = t?.radius || bomberRadiusOf(state, state.humanId);
        const ok = !!t?.ok;
        const what = ok && t && t.count > 1 ? `${t.count} bombers` : 'Bombing run';
        const role = !ok ? '' : t?.role === 'support' ? ' · front strike' : t?.role === 'raid' ? ' · raid' : '';
        if (!areaActive(ui)) this.aimDisc(ctx, cam, as.x, as.y, ok, [{ radius: r }], `${what}${role} · radius ${fmtR(r)} tiles`);
        break;
      }
      case 'missile': {
        const t = this.check(state, ui, hover);
        for (const f of t?.siteTiles.length ? t.siteTiles : t ? [t.from] : []) lineFrom(f, 'rgba(255,255,255,0.6)');
        const ok = !!t?.ok;
        const many = ok && t && t.count > 1 ? ` x${t.count}` : '';
        if (mode.missile === 'atomBomb') {
          this.aimDisc(ctx, cam, hs.x, hs.y, ok, [{ radius: ATOM_RADIUS }, { radius: ATOM_CORE_RADIUS, core: true }], `Atom bomb${many} · core ${ATOM_CORE_RADIUS} · blast ${ATOM_RADIUS} tiles`);
          // Hardened shelters (Defense Mastery, sim/counter.ts): land a Fort of its owner covers takes half damage
          const sh = this.shelterCheck(state, hover);
          if (sh.mask.length) {
            ctx.save();
            ctx.fillStyle = 'rgba(80,165,255,0.5)';
            for (const t of sh.mask) {
              const rr = this.tileRect(cam, t, 1);
              ctx.fillRect(rr.x, rr.y, rr.s, rr.s);
            }
            ctx.restore();
            this.noteBelow(ctx, cam, hs.x, hs.y - ATOM_RADIUS * z - 30, `Hardened shelters: ${sh.mask.length} tiles (blue) take half damage`, '#bfe0ff');
          }
        } else {
          if (!areaActive(ui)) this.aimDisc(ctx, cam, hs.x, hs.y, ok, [{ radius: ROCKET_RADIUS }], `Rocket${many} · radius ${ROCKET_RADIUS} tiles`);
        }
        break;
      }
      case 'cruise': {
        // the reach of each selected ship (dim while it reloads), the route from the ship that fires and the blast
        const t = this.cruiseCheck(state, ui, mode.ships, hover);
        for (const id of mode.ships) {
          const u = state.units.find((q) => q.id === id && q.hp > 0);
          if (!u) continue;
          const p = units.pos(u, frac);
          const c = cam.tileToScreen(p.x + 0.5, p.y + 0.5);
          ctx.beginPath();
          ctx.arc(c.x, c.y, CRUISE.reach * z, 0, Math.PI * 2);
          ctx.setLineDash([6, 5]);
          if (cruiseReloadLeft(state, u) <= 0) accentStroke(ctx, 1.5, 0.85);
          else {
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = 'rgba(200,200,200,0.4)';
            ctx.stroke();
          }
          ctx.setLineDash([]);
          if (t?.ship && t.ship.id === u.id) dashedLine(ctx, c.x, c.y, hs.x, hs.y, t.ok ? 'rgba(255,255,255,0.7)' : 'rgba(230,110,90,0.7)');
        }
        const ok = !!t?.ok;
        if (t?.target) {
          // anti-ship: brackets on the ship it homes on, the route to it
          const p = units.pos(t.target, frac);
          const c = cam.tileToScreen(p.x + 0.5, p.y + 0.5);
          if (t.ship) {
            const sp = units.pos(t.ship, frac);
            const a = cam.tileToScreen(sp.x + 0.5, sp.y + 0.5);
            dashedLine(ctx, a.x, a.y, c.x, c.y, ok ? 'rgba(255,255,255,0.75)' : 'rgba(230,110,90,0.7)');
          }
          this.brackets(ctx, c.x, c.y, Math.max(12, z * 2.2), ok ? '#ffd166' : '#ff8a7a');
          const what = t.target.type === 'transport' ? 'sinks the transport' : `-${CRUISE.shipDamage} hp`;
          this.aimDisc(ctx, cam, c.x, c.y, ok, [{ radius: 1 }], `Anti-ship cruise missile · ${what}`);
          break;
        }
        this.aimDisc(ctx, cam, hs.x, hs.y, ok, [{ radius: CRUISE.radius }], `Cruise missile · radius ${CRUISE.radius} tiles`);
        break;
      }
      case 'stealth': {
        // the stealth bomber's reach from its airfield, the route and the blast
        const t = this.stealthCheck(state, mode.airfield, hover);
        // airfield -1 (the bottom bar's button): every finished airfield of yours shows its reach, the nearest in reach flies
        for (const b of state.buildings.values()) {
          if (b.owner !== state.humanId || b.type !== 'airfield' || b.buildLeft > 0) continue;
          if (mode.airfield >= 0 && b.tile !== mode.airfield) continue;
          const c = cam.tileToScreen((b.tile % this.w) + 0.5, ((b.tile / this.w) | 0) + 0.5);
          ctx.beginPath();
          ctx.arc(c.x, c.y, stealthReach(state, b) * z, 0, Math.PI * 2);
          ctx.setLineDash([6, 5]);
          accentStroke(ctx, 1.5, 0.85);
          ctx.setLineDash([]);
          if (t && t.airfield === b.tile) dashedLine(ctx, c.x, c.y, hs.x, hs.y, t.ok ? 'rgba(255,255,255,0.7)' : 'rgba(230,110,90,0.7)');
        }
        if (mode.aims) {
          // multi-target: the route from the airfield through every aim point, a smaller blast at each, the next one
          const rm = stealthRadius(state, state.humanId, true);
          const af = mode.airfield >= 0 ? mode.airfield : t?.airfield ?? -1;
          const pts = [...mode.aims.map((a) => cam.tileToScreen((a % this.w) + 0.5, ((a / this.w) | 0) + 0.5))];
          if (af >= 0) {
            const a0 = cam.tileToScreen((af % this.w) + 0.5, ((af / this.w) | 0) + 0.5);
            let prev = a0;
            for (const q of pts) {
              dashedLine(ctx, prev.x, prev.y, q.x, q.y, 'rgba(255,255,255,0.8)');
              prev = q;
            }
            if (pts.length) dashedLine(ctx, prev.x, prev.y, a0.x, a0.y, 'rgba(255,255,255,0.35)');
          }
          pts.forEach((q, k) => this.aimDisc(ctx, cam, q.x, q.y, true, [{ radius: rm }], `Target ${k + 1} · ${fmtR(rm)} tiles`));
          if (mode.aims.length < STEALTH.multiMax) {
            const spreadOk = mode.aims.every((a) => {
              const dx = (a % this.w) - (hover % this.w);
              const dy = ((a / this.w) | 0) - ((hover / this.w) | 0);
              return dx * dx + dy * dy <= STEALTH.multiSpread * STEALTH.multiSpread;
            });
            const okNext = !!t?.ok && spreadOk;
            this.aimDisc(ctx, cam, hs.x, hs.y, okNext, [{ radius: rm }], okNext ? `Add target ${mode.aims.length + 1}` : spreadOk ? t?.reason || 'Not here' : `Within ${STEALTH.multiSpread} tiles of the others`);
          }
          break;
        }
        const r = t?.radius ?? 6;
        this.aimDisc(ctx, cam, hs.x, hs.y, !!t?.ok, [{ radius: r }], `Stealth strike · radius ${fmtR(r)} tiles`);
        break;
      }
      case 'antiRadar': {
        // the airfield's reach, every seen enemy SAM site in it: green ring = radar on (seconds left), grey = off
        const me = state.players[state.humanId];
        const af = buildingAt(state, mode.airfield);
        if (!me || !af) break;
        const c0 = cam.tileToScreen((af.tile % this.w) + 0.5, ((af.tile / this.w) | 0) + 0.5);
        ctx.beginPath();
        ctx.arc(c0.x, c0.y, antiRadarReach(state, af) * z, 0, Math.PI * 2);
        ctx.setLineDash([6, 5]);
        accentStroke(ctx, 1.5, 0.85);
        ctx.setLineDash([]);
        const pick = antiRadarPick(state, me, af.tile, hover);
        for (const x of antiRadarSams(state, me, af.tile)) {
          const c = cam.tileToScreen((x.b.tile % this.w) + 0.5, ((x.b.tile / this.w) | 0) + 0.5);
          const on = x.on > 0;
          ctx.beginPath();
          ctx.arc(c.x, c.y, Math.max(9, z * 1.6), 0, Math.PI * 2);
          ctx.lineWidth = pick?.b === x.b ? 3 : 2;
          ctx.strokeStyle = on ? RADAR_ON : 'rgba(170,176,186,0.85)';
          ctx.stroke();
          haloText(ctx, on ? `Radar on ${Math.ceil(x.on)} s` : 'Radar off', c.x, c.y + Math.max(22, z * 1.6 + 16), on ? RADAR_ON : '#c8ccd4', 11, 1);
        }
        if (pick) {
          const c = cam.tileToScreen((pick.b.tile % this.w) + 0.5, ((pick.b.tile / this.w) | 0) + 0.5);
          const ok = pick.on > 0;
          dashedLine(ctx, c0.x, c0.y, c.x, c.y, ok ? 'rgba(255,255,255,0.8)' : 'rgba(230,110,90,0.7)');
          this.brackets(ctx, c.x, c.y, Math.max(12, z * 2), ok ? RADAR_ON : '#ff8a7a');
          this.aimDisc(ctx, cam, c.x, c.y, ok, [{ radius: 1 }], ok ? 'Anti-radar strike · lock on' : 'SAM radar is off: wait until it fires');
        }
        break;
      }
      case 'paradrop': {
        // the reach of each of your airfields, the drop disc and the route from the airfield that would fly
        let best = -1;
        let bestD = Infinity;
        for (const b of state.buildings.values()) {
          if (b.owner !== state.humanId || b.type !== 'airfield' || b.buildLeft > 0) continue;
          if (mode.airfield >= 0 && b.tile !== mode.airfield) continue;
          const range = paradropRange(b, state);
          const c = cam.tileToScreen((b.tile % this.w) + 0.5, ((b.tile / this.w) | 0) + 0.5);
          ctx.beginPath();
          ctx.arc(c.x, c.y, range * z, 0, Math.PI * 2);
          ctx.setLineDash([6, 5]);
          if (b.dropCooldown <= 0) accentStroke(ctx, 1.5, 0.85);
          else {
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = 'rgba(200,200,200,0.45)';
            ctx.stroke();
          }
          ctx.setLineDash([]);
          const dx = (b.tile % this.w) - (hover % this.w);
          const dy = ((b.tile / this.w) | 0) - ((hover / this.w) | 0);
          const d = dx * dx + dy * dy;
          if (d <= range * range && b.dropCooldown <= 0 && d < bestD) {
            bestD = d;
            best = b.tile;
          }
        }
        if (best >= 0) lineFrom(best, css(ACCENT_RGB, 0.9));
        circle(2.5, best >= 0 ? css(ACCENT_RGB, 0.95) : 'rgba(226,72,52,0.95)', best >= 0 ? css(ACCENT_FILL_RGB, 0.22) : 'rgba(226,72,52,0.15)');
        break;
      }
      case 'barrage': {
        const ok = !!this.check(state, ui, hover)?.ok;
        this.aimDisc(ctx, cam, hs.x, hs.y, ok, [{ radius: barrageRadius(state, state.humanId) }], `Artillery barrage · radius ${barrageRadius(state, state.humanId)} tiles`);
        break;
      }
      case 'transport':
        lineFrom(mode.from, 'rgba(160,220,255,0.9)');
        circle(0.8, 'rgba(160,220,255,0.95)', 'rgba(160,220,255,0.25)');
        break;
      case 'moveWarship': {
        const u = state.units.find((q) => q.id === mode.unitId);
        if (u) {
          const p = units.pos(u, frac);
          const a = cam.tileToScreen(p.x + 0.5, p.y + 0.5);
          dashedLine(ctx, a.x, a.y, hs.x, hs.y, 'rgba(160,220,255,0.9)');
        }
        circle(0.8, 'rgba(160,220,255,0.95)', 'rgba(160,220,255,0.25)');
        break;
      }
      case 'none':
        break;
    }
    const r = this.tileRect(cam, hover, 6);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeRect(r.x, r.y, r.s, r.s);
  }
}
