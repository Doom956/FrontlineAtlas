// What the unit selection and the unit orders draw on the map (client/selection.ts holds the logic):
//   - the Shift+drag selection box, and a thin accent outline on the buildings it selected (ui.buildingSel)
// Colours: the map overlay accent (render/common.ts ACCENT: light cobalt over a dark casing), cautions warm, refusals red.
//   - the warship placement mode: the water where a warship can appear (any sea your ports touch), shaded, and a ring
//     at the cursor, or a cross with a short reason where it can't go
//   - the tank division build mode: rings on your factories
//   - the spearhead preview: a translucent arrow along spearheadPreview's path, solid as deep as it is expected to
//     get and dashed beyond, with the expected depth and the first warning at its head, and the drive to its launch
//   - the rail move: hovering your own land with divisions selected, the route over your land and the arrival time
// Cheap: the shaded area is an offscreen canvas (one pixel per tile) rebuilt only when your ports' seas change.
import { buildingPickTiles } from '../buildingPick';
import { buildingsOf } from '../../sim/buildings';
import type { GameState } from '../../sim/types';
import type { Camera } from '../camera';
import { activeBuildings, nearestOwnBuilding, previewFor, railPreviewFor, SPEARHEAD_CONFIRM_MS, splitSelection, warshipSpawnArea, warshipSpawnHint } from '../selection';
import { arrivalText, portSeas, type RailMove } from '../reach';
import { FAR_ZOOM, markerSize } from './buildings';
import type { UiState } from '../uiState';
import { ACCENT_FILL_RGB, ACCENT_RGB, ACCENT_TEXT, accentStroke, css, MAP_NUM_FAMILY } from './common';
import { pocketPreview } from '../pillars';
import { areaActive } from '../areaStrike';

const AREA_MS = 1000;
const RED = '#ff6b5e';

export class SelectionOverlay {
  private area: HTMLCanvasElement | null = null;
  private areaBox: { x0: number; y0: number; w: number; h: number } | null = null;
  private areaAt = -Infinity;
  private areaKey = '';
  private seas: Set<number> | null = null;

  draw(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, ui: UiState, nowMs: number): void {
    const me = state.humanId;
    if (me <= 0 || state.phase !== 'playing') return;
    if (ui.mode.kind === 'spawnWarship') this.spawnArea(ctx, state, cam, ui, nowMs);
    else if (this.areaKey) {
      this.areaKey = '';
      this.seas = null;
      this.area = null; // a whole-ocean canvas is not kept around between placements
      this.areaBox = null;
    }
    if (ui.mode.kind === 'buildTankDivision') this.factories(ctx, state, cam, ui.hoverTile);
    if (ui.mode.kind === 'none' && ui.selection.length) {
      this.spearhead(ctx, state, cam, ui, nowMs);
      this.railMove(ctx, state, cam, ui, nowMs);
    }
    if (ui.mode.kind === 'adminTile' && ui.mode.brush && ui.hoverTile >= 0) this.brush(ctx, state, cam, ui.hoverTile, ui.mode.radius ?? 0);
    if (ui.buildingSel.ids.length) this.buildingOutlines(ctx, state, cam, ui);
    if (ui.area.mark.phase !== 'idle' && areaActive(ui)) this.areaCircle(ctx, state, cam, ui);
    const b = ui.selectBox;
    if (b) {
      const x = Math.min(b.x0, b.x1);
      const y = Math.min(b.y0, b.y1);
      const w = Math.abs(b.x1 - b.x0);
      const h = Math.abs(b.y1 - b.y0);
      ctx.fillStyle = css(ACCENT_FILL_RGB, 0.1);
      ctx.fillRect(x, y, w, h);
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.rect(x + 0.5, y + 0.5, w, h);
      accentStroke(ctx, 1);
      ctx.setLineDash([]);
    }
  }

  /** Area mode: the marked circle (dashed, with its radius in tiles) and one dot per target of the plan (areaStrike.ts). */
  private areaCircle(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, ui: UiState): void {
    const m = ui.area.mark;
    if (m.phase === 'idle') return;
    const w = state.map.width;
    const c = cam.tileToScreen(m.cx + 0.5, m.cy + 0.5);
    const r = m.r * cam.zoom;
    ctx.save();
    if (r > 0) {
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.fillStyle = css(ACCENT_FILL_RGB, m.phase === 'preview' ? 0.08 : 0.13);
      ctx.fill();
      ctx.setLineDash(m.phase === 'preview' ? [] : [7, 5]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      accentStroke(ctx, 1.75);
      ctx.setLineDash([]);
    }
    // the centre: a small cross
    ctx.beginPath();
    ctx.moveTo(c.x - 6, c.y);
    ctx.lineTo(c.x + 6, c.y);
    ctx.moveTo(c.x, c.y - 6);
    ctx.lineTo(c.x, c.y + 6);
    accentStroke(ctx, 1.5);
    // the radius in tiles, on a line from the centre to the east edge
    if (r > 0) {
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(c.x + r, c.y);
      ctx.setLineDash([3, 3]);
      accentStroke(ctx, 1, 0.8);
      ctx.setLineDash([]);
      const text = `${Math.round(m.r)} tiles${m.clamped ? ' (most)' : ''}`;
      ctx.font = `600 12px ${MAP_NUM_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const tx = c.x + r / 2;
      const ty = c.y - 5;
      ctx.lineJoin = 'round';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(8,12,20,0.85)';
      ctx.strokeText(text, tx, ty);
      ctx.fillStyle = ACCENT_TEXT;
      ctx.fillText(text, tx, ty);
    }
    const plan = ui.area.plan;
    if (m.phase === 'preview' && plan) {
      const dot = Math.max(4, Math.min(8, cam.zoom * 0.9));
      plan.targets.forEach((t, i) => {
        const p = cam.tileToScreen((t % w) + 0.5, ((t / w) | 0) + 0.5);
        ctx.beginPath();
        ctx.arc(p.x, p.y, dot + 2, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(8,12,20,0.8)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, dot, 0, Math.PI * 2);
        ctx.fillStyle = i === 0 ? '#ffd24a' : '#ff6b5e';
        ctx.fill();
      });
    }
    ctx.restore();
  }

  /** Selected buildings (the Shift+drag box): a thin rounded outline just outside each marker's plate. */
  private buildingOutlines(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, ui: UiState): void {
    const list = activeBuildings(state, state.humanId, ui.buildingSel);
    if (!list.length) return;
    const w = state.map.width;
    const z = cam.zoom;
    const far = z < FAR_ZOOM;
    const base = far ? Math.max(5, z * 2.2) : markerSize(z);
    ctx.save();
    ctx.beginPath();
    for (const b of list) {
      const c = cam.tileToScreen((b.tile % w) + 0.5, ((b.tile / w) | 0) + 0.5);
      const size = !far && b.type === 'city' ? base * 1.18 : base;
      const r = far ? size / 2 + 1 : size / 2 + Math.min(3, Math.max(1.5, size * 0.09)) + 3;
      if (c.x < -r || c.y < -r || c.x > cam.viewW + r || c.y > cam.viewH + r) continue;
      ctx.roundRect(c.x - r, c.y - r, r * 2, r * 2, far ? 1 : r * 0.45);
    }
    // the light line reads on the sea, its dark casing on your own (often light or blue) land
    accentStroke(ctx, far ? 1 : 1.5, 0.95, 0.75);
    ctx.restore();
  }

  /** Brush outline of the owner console's paint tool. */
  private brush(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, tile: number, r: number): void {
    const w = state.map.width;
    const c = cam.tileToScreen((tile % w) + 0.5, ((tile / w) | 0) + 0.5);
    ctx.beginPath();
    ctx.arc(c.x, c.y, Math.max(4, (r + 0.5) * cam.zoom), 0, Math.PI * 2);
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private spawnArea(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, ui: UiState, nowMs: number): void {
    const me = state.humanId;
    if (nowMs - this.areaAt > AREA_MS || !this.seas) {
      this.areaAt = nowMs;
      this.seas = portSeas(state, me);
      const key = `${me}:${state.map.width}:${[...this.seas].sort((a, b) => a - b).join(',')}`;
      if (key !== this.areaKey) {
        this.areaKey = key;
        this.buildArea(state, me, this.seas);
      }
    }
    const z = cam.zoom;
    if (this.area && this.areaBox) {
      const o = cam.tileToScreen(this.areaBox.x0, this.areaBox.y0);
      const prev = ctx.imageSmoothingEnabled;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.area, o.x, o.y, this.areaBox.w * z, this.areaBox.h * z);
      ctx.imageSmoothingEnabled = prev;
    }
    const t = ui.hoverTile;
    if (t < 0 || t >= state.map.owner.length) return;
    const w = state.map.width;
    const c = cam.tileToScreen((t % w) + 0.5, ((t / w) | 0) + 0.5);
    const why = warshipSpawnHint(state, me, this.seas, t);
    const r = Math.max(7, z * 1.2);
    ctx.beginPath();
    if (!why) {
      // a warship can appear here: an accent ring
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      accentStroke(ctx, 1.5);
      return;
    }
    ctx.moveTo(c.x - r * 0.6, c.y - r * 0.6);
    ctx.lineTo(c.x + r * 0.6, c.y + r * 0.6);
    ctx.moveTo(c.x + r * 0.6, c.y - r * 0.6);
    ctx.lineTo(c.x - r * 0.6, c.y + r * 0.6);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = RED;
    ctx.stroke();
    tag(ctx, cam, c.x + r + 6, c.y, [why], '#f0b07a');
  }

  private buildArea(state: GameState, me: number, seas: ReadonlySet<number>): void {
    const a = warshipSpawnArea(state, me, seas);
    if (!a || typeof document === 'undefined') {
      this.area = null;
      this.areaBox = null;
      return;
    }
    const cv = this.area ?? document.createElement('canvas');
    cv.width = a.w;
    cv.height = a.h;
    const c2 = cv.getContext('2d');
    if (!c2) return;
    const img = c2.createImageData(a.w, a.h);
    const d = img.data;
    for (let k = 0; k < a.mask.length; k++) {
      if (!a.mask[k]) continue;
      d[k * 4] = 120;
      d[k * 4 + 1] = 190;
      d[k * 4 + 2] = 255;
      d[k * 4 + 3] = 46; // soft: a whole ocean can be lit
    }
    c2.putImageData(img, 0, 0);
    this.area = cv;
    this.areaBox = { x0: a.x0, y0: a.y0, w: a.w, h: a.h };
  }

  /** Divisions selected, hovering your own land: the route they would drive and when the lead one arrives. */
  private railMove(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, ui: UiState, nowMs: number): void {
    const me = state.humanId;
    if (ui.pendingSpearhead && nowMs - ui.pendingSpearhead.at < SPEARHEAD_CONFIRM_MS) return;
    if (!splitSelection(state, me, ui.selection).tanks.length) return;
    const m = railPreviewFor(state, me, ui.selection, ui.hoverTile, nowMs);
    if (!m || m.path.length < 2) return;
    const end = this.route(ctx, state, cam, m, 0.75);
    tag(ctx, cam, end.x + 10, end.y, [`by rail: ${arrivalText(m.seconds)}`], ACCENT_TEXT);
  }

  /** Dotted accent route over your land (a division's drive); returns the screen point of its end. */
  private route(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, m: RailMove, alpha: number): { x: number; y: number } {
    const w = state.map.width;
    const pts = m.path.map((t) => cam.tileToScreen((t % w) + 0.5, ((t / w) | 0) + 0.5));
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    // long routes: every few points is enough on screen
    const step = Math.max(1, Math.floor(pts.length / 400));
    for (let k = step; k < pts.length; k += step) ctx.lineTo(pts[k].x, pts[k].y);
    const e = pts[pts.length - 1];
    ctx.lineTo(e.x, e.y);
    ctx.setLineDash([2, 5]);
    accentStroke(ctx, 1.5, alpha, 0.75);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(e.x, e.y, Math.max(3, Math.min(6, cam.zoom)), 0, Math.PI * 2);
    ctx.fillStyle = css(ACCENT_RGB, alpha);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = `rgba(10,18,44,${alpha * 0.75})`;
    ctx.stroke();
    ctx.restore();
    return e;
  }

  private factories(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, hover: number): void {
    const w = state.map.width;
    const r = Math.max(9, cam.zoom * 1.6);
    // the factory a click here would pick (input.ts: the nearest one within its click area) gets a solid ring
    const pick = hover >= 0 ? nearestOwnBuilding(state, state.humanId, hover, buildingPickTiles(cam.zoom, false), 'factory') : -1;
    if (pick >= 0) {
      const c = cam.tileToScreen((pick % w) + 0.5, ((pick / w) | 0) + 0.5);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r + 3, 0, Math.PI * 2);
      accentStroke(ctx, 3);
    }
    ctx.beginPath();
    for (const b of buildingsOf(state, state.humanId, 'factory')) {
      if (b.buildLeft > 0) continue;
      const c = cam.tileToScreen((b.tile % w) + 0.5, ((b.tile / w) | 0) + 0.5);
      if (c.x < -r || c.y < -r || c.x > cam.viewW + r || c.y > cam.viewH + r) continue;
      ctx.moveTo(c.x + r, c.y);
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    }
    ctx.setLineDash([4, 3]);
    accentStroke(ctx, 1.5);
    ctx.setLineDash([]);
  }

  /** The spearhead arrow: for the waiting (clicked once) target, else the hovered foreign tile. */
  private spearhead(ctx: CanvasRenderingContext2D, state: GameState, cam: Camera, ui: UiState, nowMs: number): void {
    const me = state.humanId;
    if (!splitSelection(state, me, ui.selection).tanks.length) return;
    const pend = ui.pendingSpearhead && nowMs - ui.pendingSpearhead.at < SPEARHEAD_CONFIRM_MS ? ui.pendingSpearhead.tile : -1;
    const tile = pend >= 0 ? pend : ui.hoverTile;
    const p = tile >= 0 ? previewFor(state, me, ui.selection, tile) : null;
    if (!p || p.reason || p.launch < 0) return;
    const w = state.map.width;
    const at = (t: number) => cam.tileToScreen((t % w) + 0.5, ((t / w) | 0) + 0.5);
    const pts = [at(p.launch), ...p.path.map(at)];
    if (pts.length < 2) return;
    const deep = Math.min(pts.length - 1, Math.max(1, p.expectedDepth));
    const alpha = pend >= 0 ? 0.62 : 0.4;
    // the drive to the launch tile first (spearheads start up to TANK_LAUNCH_REACH tiles past your border)
    const drive = railPreviewFor(state, me, ui.selection, p.launch, nowMs);
    if (drive && drive.path.length > 1) this.route(ctx, state, cam, drive, alpha + 0.15);
    // encirclement: the pocket the line would cut off, shaded in cobalt (pillars.pocketPreview)
    const pocket = pocketPreview(state, me, p);
    if (pocket) {
      const z = cam.zoom;
      ctx.fillStyle = css(ACCENT_FILL_RGB, pend >= 0 ? 0.3 : 0.2);
      for (const t of pocket.tiles) {
        const q = cam.tileToScreen(t % w, (t / w) | 0);
        if (q.x < -z || q.y < -z || q.x > cam.viewW || q.y > cam.viewH) continue;
        ctx.fillRect(q.x, q.y, z + 0.5, z + 0.5);
      }
    }
    const width = Math.max(5, Math.min(16, cam.zoom * 2.2));
    // solid part: as deep as it is expected to get
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let k = 1; k <= deep; k++) ctx.lineTo(pts[k].x, pts[k].y);
    ctx.lineWidth = width + 2;
    ctx.strokeStyle = `rgba(10,18,44,${alpha * 0.5})`;
    ctx.stroke();
    ctx.lineWidth = width;
    ctx.strokeStyle = css(ACCENT_RGB, alpha);
    ctx.stroke();
    // dashed rest of the line
    if (deep < pts.length - 1) {
      ctx.beginPath();
      ctx.moveTo(pts[deep].x, pts[deep].y);
      for (let k = deep + 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
      ctx.setLineDash([4, 5]);
      accentStroke(ctx, 1.5, alpha + 0.15, 0.9);
      ctx.setLineDash([]);
    }
    // arrow head at the expected depth
    const a = pts[Math.max(0, deep - 1)];
    const b = pts[deep];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const hs = width * 1.3;
    ctx.beginPath();
    ctx.moveTo(b.x + Math.cos(ang) * hs, b.y + Math.sin(ang) * hs);
    ctx.lineTo(b.x + Math.cos(ang + 2.4) * hs, b.y + Math.sin(ang + 2.4) * hs);
    ctx.lineTo(b.x + Math.cos(ang - 2.4) * hs, b.y + Math.sin(ang - 2.4) * hs);
    ctx.closePath();
    ctx.fillStyle = css(ACCENT_RGB, Math.min(0.9, alpha + 0.25));
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(10,18,44,0.6)';
    ctx.stroke();
    // label at the head
    const label = `~${p.expectedDepth} tiles`;
    const warn = p.warnings[0] ?? '';
    ctx.font = `600 11px ${MAP_NUM_FAMILY}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const lines = [label];
    if (pocket) lines.push(`encircles ~${pocket.tiles.length} tiles`);
    if (drive && drive.seconds >= 1) lines.push(`starts in ${arrivalText(drive.seconds).replace('about ', '~')}`);
    if (warn) lines.push(warn);
    const tw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 10;
    const th = lines.length * 14 + 4;
    // keep the label on screen: flip it to the left of the head near the right edge, nudge it down / up at the top / bottom
    let lx = b.x + hs + 6;
    if (lx - 5 + tw > cam.viewW - 4) lx = Math.max(9, b.x - hs - 6 - tw + 5);
    const ly = Math.max(th / 2 + 100, Math.min(cam.viewH - th / 2 - 80, b.y)); // below the top cluster and its toasts, above the command bar
    ctx.fillStyle = 'rgba(10,13,21,0.82)';
    ctx.fillRect(lx - 5, ly - th / 2, tw, th);
    lines.forEach((l, k) => {
      ctx.fillStyle = k === 0 || (pocket && k === 1) || l.startsWith('starts in') ? ACCENT_TEXT : '#f0b07a';
      ctx.fillText(l, lx, ly - th / 2 + 9 + k * 14);
    });
  }
}

/** A small dark label left-centred at (x, y), kept on screen (flips left near the right edge). */
function tag(ctx: CanvasRenderingContext2D, cam: Camera, x: number, y: number, lines: readonly string[], color: string): void {
  ctx.save();
  ctx.font = `600 11px ${MAP_NUM_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const tw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 10;
  const th = lines.length * 14 + 4;
  let lx = x;
  if (lx - 5 + tw > cam.viewW - 4) lx = Math.max(9, x - 32 - tw); // to the other side of the point
  const ly = Math.max(th / 2 + 100, Math.min(cam.viewH - th / 2 - 80, y));
  ctx.fillStyle = 'rgba(10,13,21,0.82)';
  ctx.fillRect(lx - 5, ly - th / 2, tw, th);
  ctx.fillStyle = color;
  lines.forEach((l, k) => ctx.fillText(l, lx, ly - th / 2 + 9 + k * 14));
  ctx.restore();
}
