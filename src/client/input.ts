// Mouse and keyboard handling on the map canvas.
import { blitzClick } from './blitzUi';
import { knownOwnerOf } from './fog/fogView';
import { mapInputPaused, mapPointer, mapSide, prankView } from './fx/prankView';
import { buildingsOf } from '../sim/buildings';
import { buildingPickTiles } from './buildingPick';
import { BUILDINGS, BUILDING_ORDER } from '../sim/config';
import { areAllied } from '../sim/diplomacy';
import { isWater, TROOP_TYPES } from '../sim/types';
import type { BuildingType, GameState, Player, Troops } from '../sim/types';
import type { Camera } from './camera';
import { resolveBuild } from './simx';
import { buildClickAction, effectiveCount } from './hud/buildMenu';
import { strikeAction, strikeForKey, strikeTarget, type StrikeId } from './strikes';
import { areaActive, areaKindOf, areaMaxFor } from './areaStrike';
import { areaCentre, areaStep } from './areaMark';

/** Area mode: a press this close to the marked centre (screen px, or 1.5 tiles when zoomed in) drags out the radius. */
const AREA_GRAB_PX = 28;
import { cruiseClick } from './cruise';
import { stealthAimClick, stealthClick } from './stealth';
import { antiRadarClick } from './antiRadarUi';
import type { Renderer } from './renderer';
import type { Dispatch, GetState, UiState } from './uiState';
import { pillarPickClick } from './pillars';
import {
  activeBuildings,
  boxBuildingSelection,
  boxSelection,
  nextUpgradeLevels,
  NO_BUILDING_SEL,
  fleetClickSelection,
  nearestOwnBuilding,
  sameTypeInView,
  selectAllOf,
  selectionClick,
  spawnWarshipAction,
  tankDivisionClickAction,
  toggleInSelection,
  upgradeSelectionAction,
} from './selection';
import { reconClickAction } from './hud/variantOrders';

export interface InputDeps {
  canvas: HTMLCanvasElement;
  minimap: HTMLCanvasElement;
  camera: Camera;
  renderer: Renderer;
  ui: UiState;
  getState: GetState;
  dispatch: Dispatch;
  /** HUD callbacks for keys that open panels */
  openResearch: () => void;
  toggleHelp: () => void;
  /** Closes the topmost HUD overlay (modal); returns true if something was closed. */
  closeOverlay?: () => boolean;
  /** Opens or closes a HUD drawer (U army, Y forces, P diplomacy, J events, L map key, Shift+D doctrine). */
  toggleDrawer?: (id: 'army' | 'forces' | 'diplomacy' | 'events' | 'legend' | 'doctrine') => void;
  /** A strike hotkey (Z barrage, X bombing run, K paratroopers, I rocket, O atom bomb): aim it or say why not. */
  strike?: (id: StrikeId) => void;
  /** A warning with a confirm button (an atom bomb salvo asks first). */
  confirm?: (text: string, label: string, run: () => void) => void;
}

const DRAG_THRESHOLD = 5; // px before a press becomes a pan
const LONG_PRESS_MS = 500; // touch: hold this long without moving = radial menu
const KEY_PAN_SPEED = 700; // screen px per second
const TOAST_MS = 3000;
export const SPEEDS: readonly UiState['speed'][] = [1, 2, 4];

// ------------------------------------------------------------------------------------------------ helpers

/** Troops sent by an attack/transport with the attack panel settings (share x army, composition). */
export function troopsToSend(p: Player, ui: UiState): Troops {
  const share = Math.max(0, Math.min(1, ui.attackShare));
  const have = p.troops;
  if (ui.attackMixMode === 'all') {
    return { infantry: have.infantry * share, armor: have.armor * share, artillery: have.artillery * share };
  }
  // Custom: normalised weights applied to the share of the whole army, capped by what each type has.
  const total = (have.infantry + have.armor + have.artillery) * share;
  const w = ui.customMix;
  const sum = Math.max(0, w.infantry) + Math.max(0, w.armor) + Math.max(0, w.artillery);
  const out: Troops = { infantry: 0, armor: 0, artillery: 0 };
  if (sum <= 0) return out;
  for (const k of TROOP_TYPES) out[k] = Math.min(have[k], (total * Math.max(0, w[k])) / sum);
  return out;
}

export function troopSum(t: Troops): number {
  return t.infantry + t.armor + t.artillery;
}

/** True if `tile` is land the player may attack (not own, not allied, owner alive). */
export function isAttackable(state: GameState, playerId: number, tile: number): boolean {
  const map = state.map;
  if (tile < 0 || tile >= map.owner.length || isWater(map.terrain[tile])) return false;
  // fog of war: decide with the owner you know (unexplored land counts as land you may attack); the sim still
  // resolves whoever holds it now
  const o = knownOwnerOf(state, tile);
  if (o === playerId) return false;
  return o === 0 || (state.players[o].alive && !areAllied(state, playerId, o));
}

/**
 * Own launch tile for a transport to `to`: the nearest finished Port, else the nearest own coastal tile.
 * One map scan (only on click). -1 if the player has no coast.
 */
export function autoTransportFrom(state: GameState, playerId: number, to: number): number {
  const map = state.map;
  const w = map.width;
  const tx = to % w;
  const ty = (to / w) | 0;
  let best = -1;
  let bestD = Infinity;
  for (const b of buildingsOf(state, playerId, 'port')) {
    if (b.buildLeft > 0) continue;
    const dx = (b.tile % w) - tx;
    const dy = ((b.tile / w) | 0) - ty;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = b.tile;
    }
  }
  if (best >= 0) return best;
  const owner = map.owner;
  const coastal = map.coastal;
  for (let i = 0; i < owner.length; i++) {
    if (owner[i] !== playerId || !coastal[i]) continue;
    const dx = (i % w) - tx;
    const dy = ((i / w) | 0) - ty;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Sends a transport to `to` from `from` (-1 = choose automatically) with the attack panel's troops. */
export function sendTransport(state: GameState, ui: UiState, dispatch: Dispatch, from: number, to: number): boolean {
  const h = state.humanId;
  const src = from >= 0 ? from : autoTransportFrom(state, h, to);
  if (src < 0) {
    ui.toast = { text: 'You have no coast to launch from', until: performance.now() + TOAST_MS };
    return false;
  }
  return dispatch({ type: 'transport', from: src, to, troops: troopsToSend(state.players[h], ui) }).ok;
}

/** Hotkey -> building, from BUILDINGS[].hotkey (upper-case letters and digits). */
const HOTKEYS = new Map<string, BuildingType>(BUILDING_ORDER.map((b) => [BUILDINGS[b].hotkey.toUpperCase(), b]));

/** Top bar drawer -> its hotkey (the key labels on the buttons read this; T opens Research through deps.openResearch). */
export const DRAWER_KEYS: Readonly<Record<string, string>> = { army: 'U', forces: 'Y', research: 'T', diplomacy: 'P', events: 'J', legend: 'L' };
type ToggledDrawer = Parameters<NonNullable<InputDeps['toggleDrawer']>>[0];
/** key -> drawer for the toggle below (Research is left out: T opens it earlier, through deps.openResearch) */
const DRAWER_BY_KEY = new Map<string, ToggledDrawer>(
  Object.entries(DRAWER_KEYS)
    .filter(([d]) => d !== 'research')
    .map(([d, k]) => [k, d as ToggledDrawer]),
);
/** Key labels for Pause, Help and the Build menu: the keys the handlers in this file and the quick bar listen for. */
export const PAUSE_KEY_LABEL = 'Space';
export const HELP_KEY_LABEL = '?';
export const BUILD_MENU_KEY_LABEL = 'Tab';

function isTextInput(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable) return true;
  return t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox' && t.type !== 'button';
}

/** Owner console brush: at most one paint per this many ms while dragging. */
const BRUSH_MS = 120;

const PAN_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

// ------------------------------------------------------------------------------------------------ setup

export function setupInput(deps: InputDeps): () => void {
  const { canvas, minimap, camera, renderer, ui, getState, dispatch } = deps;
  const ac = new AbortController();
  const opts = { signal: ac.signal };

  // ---- pointer on the map ----
  // box: Shift+drag selects own units (selection.ts); brush: the owner console's paint tool paints while dragging
  let press: { id: number; button: number; x0: number; y0: number; x: number; y: number; dragging: boolean; done: boolean; box?: boolean; brush?: boolean; area?: boolean; turns: number; side: string } | null = null;
  let brushTile = -1;
  let brushAt = 0;
  const paint = (tile: number, force: boolean): void => {
    const m = ui.mode;
    if (m.kind !== 'adminTile' || tile < 0) return;
    const now = performance.now();
    if (!force && (tile === brushTile || now - brushAt < BRUSH_MS)) return;
    brushTile = tile;
    brushAt = now;
    m.pick(tile);
  };
  let longTimer = 0;
  const openMenuAt = (clientX: number, clientY: number, tile: number) => {
    const s = getState();
    if (s && s.humanId && s.phase === 'playing' && tile >= 0) ui.contextMenu = { x: clientX, y: clientY, tile };
  };

  // (a screen prank may show the map turned or mirrored for a few seconds: the pointer is mapped back through that
  // warp, so a click lands on the tile under it; while the map turns, input on the map waits: fx/prankView.ts)
  const local = (e: { clientX: number; clientY: number }) => mapPointer(canvas, e.clientX, e.clientY);
  /** the last press on the map was a finger (bigger click areas around buildings) */
  let lastTouch = false;
  const pickTiles = (): number => buildingPickTiles(camera.zoom, lastTouch);
  const tileAt = (sx: number, sy: number): number => {
    const s = getState();
    if (!s) return -1;
    const t = camera.screenToTile(sx, sy);
    const x = Math.floor(t.x);
    const y = Math.floor(t.y);
    if (x < 0 || y < 0 || x >= s.map.width || y >= s.map.height) return -1;
    return y * s.map.width + x;
  };

  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (press || mapInputPaused()) return;
      // A left click that closes the radial menu only closes it (no attack on release).
      const closing = ui.contextMenu !== null && e.button === 0;
      ui.contextMenu = null;
      const p = local(e);
      // Middle button pans right away; left and right become a pan only after moving DRAG_THRESHOLD px.
      press = { id: e.pointerId, button: e.button, x0: p.x, y0: p.y, x: p.x, y: p.y, dragging: e.button === 1, done: closing, turns: prankView.turns, side: mapSide() };
      lastTouch = e.pointerType === 'touch';
      // the box: Shift+drag with a mouse, or any drag (finger too) after Upgrade many in the build menu
      if (e.button === 0 && !closing && ((e.shiftKey && ui.mode.kind === 'none' && e.pointerType !== 'touch') || ui.mode.kind === 'boxSelect')) press.box = true;
      // Area mode (a salvo marked as a circle): a tap marks the centre and a drag pans the map as usual; once the centre
      // is down, a press on it that drags out sets the radius (a press anywhere else still pans)
      if (e.button === 0 && !closing && !press.box && areaActive(ui) && ui.area.mark.phase === 'edge') {
        const c = camera.tileToScreen(ui.area.mark.cx + 0.5, ui.area.mark.cy + 0.5);
        if (Math.hypot(p.x - c.x, p.y - c.y) <= Math.max(AREA_GRAB_PX, camera.zoom * 1.5)) press.area = true;
      }
      if (e.button === 0 && !closing && ui.mode.kind === 'adminTile' && ui.mode.brush) {
        press.brush = true;
        press.done = true;
        paint(tileAt(p.x, p.y), true);
      }
      if (e.pointerType === 'touch' && e.button === 0 && !press.box && !press.area) {
        clearTimeout(longTimer);
        const cx = e.clientX;
        const cy = e.clientY;
        const id = e.pointerId;
        longTimer = window.setTimeout(() => {
          if (!press || press.id !== id || press.dragging) return;
          press.done = true;
          openMenuAt(cx, cy, tileAt(press.x0, press.y0));
        }, LONG_PRESS_MS);
      }
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      if (e.button === 1) e.preventDefault();
    },
    opts,
  );
  // A flip that turns while a press is held lets the press go: mid-turn the pointer maps through a scale near zero
  // (a 1 px move would pan thousands of px) and after it the map is drawn the other way round.
  const letGoOnTurn = (): boolean => {
    if (!press || (!mapInputPaused() && press.turns === prankView.turns && press.side === mapSide())) return false;
    press = null;
    clearTimeout(longTimer);
    canvas.classList.remove('dragging');
    ui.selectBox = null;
    return true;
  };
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (mapInputPaused()) {
        ui.hoverTile = -1;
        letGoOnTurn();
        return;
      }
      const p = local(e);
      ui.hoverTile = tileAt(p.x, p.y);
      ui.hoverPx = { x: p.x, y: p.y };
      if (letGoOnTurn()) return;
      if (!press) areaHover(ui.hoverTile);
      if (!press || press.id !== e.pointerId) return;
      if (!press.dragging && Math.hypot(p.x - press.x0, p.y - press.y0) > DRAG_THRESHOLD) press.dragging = true;
      if (press.area && press.dragging) {
        const c = areaCtx();
        if (c) areaDrag(areaCentre(ui.area.mark, c.w), ui.hoverTile);
      }
      else if (press.brush) paint(ui.hoverTile, false);
      else if (press.box && press.dragging) ui.selectBox = { x0: press.x0, y0: press.y0, x1: p.x, y1: p.y };
      else if (press.dragging) {
        camera.pan(p.x - press.x, p.y - press.y);
        canvas.classList.add('dragging');
      }
      press.x = p.x;
      press.y = p.y;
    },
    opts,
  );
  const endPress = (e: PointerEvent, cancelled: boolean) => {
    if (!press || press.id !== e.pointerId) return;
    const pr = press;
    press = null;
    if (mapInputPaused() || pr.turns !== prankView.turns || pr.side !== mapSide()) cancelled = true;
    clearTimeout(longTimer);
    canvas.classList.remove('dragging');
    if (pr.box && pr.dragging) {
      // Shift+drag: the box selects your warships and tank divisions inside it, and your buildings (selection.ts;
      // the building bar then offers Upgrade x1 / x3 / x5)
      ui.selectBox = null;
      const s = getState();
      if (!cancelled && s && s.humanId) {
        const p = local(e);
        ui.selection = boxSelection(s, s.humanId, ui.selection, renderer.ownUnitsIn(pr.x0, pr.y0, p.x, p.y), false);
        ui.pendingSpearhead = null;
        const a = camera.screenToTile(pr.x0, pr.y0);
        const b = camera.screenToTile(p.x, p.y);
        ui.buildingSel = s.phase === 'playing' ? boxBuildingSelection(s, s.humanId, ui.buildingSel, a.x, a.y, b.x, b.y) : { ...NO_BUILDING_SEL, levels: ui.buildingSel.levels };
      }
      if (ui.mode.kind === 'boxSelect') ui.mode = { kind: 'none' };
      return;
    }
    // Area mode: the end of a drag marking the circle (a tap goes on to leftClick below)
    if (pr.area && pr.dragging) {
      if (!cancelled && areaActive(ui)) areaUp(tileAt(local(e).x, local(e).y), true);
      else if (ui.area.mark.phase === 'drag') ui.area.mark = { ...ui.area.mark, phase: 'edge' };
      return;
    }
    // box mode waits for a drag: a tap does nothing (Cancel on the chip leaves it)
    if (pr.box && ui.mode.kind === 'boxSelect') return;
    if (cancelled || pr.dragging || pr.done) return;
    const p = local(e);
    const tile = tileAt(p.x, p.y);
    // Clicking one of your warships or tank divisions selects it (Shift+click adds or removes it); the next click
    // gives the selection its order (selection.ts).
    const fleet = pr.button === 0 && ui.mode.kind === 'none' ? renderer.ownFleetAt(p.x, p.y) : null;
    const unit = pr.button === 0 && ui.mode.kind === 'none' && !fleet ? renderer.ownWarshipAt(p.x, p.y) : -1;
    const st = fleet ? getState() : null;
    if (fleet && st) {
      // zoomed out: a fleet marker selects the whole fleet (render/fleets.ts)
      ui.selection = fleetClickSelection(st, st.humanId, ui.selection, fleet, e.shiftKey);
      ui.pendingSpearhead = null;
    } else if (unit >= 0) {
      ui.selection = e.shiftKey ? toggleInSelection(ui.selection, unit) : [unit];
      ui.pendingSpearhead = null;
    } else if (pr.button === 0) leftClick(tile, e.shiftKey);
    // a right-click while aiming or placing cancels it (like Esc); otherwise it opens the radial menu
    else if (pr.button === 2 && ui.mode.kind !== 'none') ui.mode = { kind: 'none' };
    else if (pr.button === 2) openMenuAt(e.clientX, e.clientY, tile);
  };
  canvas.addEventListener('pointerup', (e) => endPress(e, false), opts);
  // Double-click on one of your warships or tank divisions: all of that type on screen (the first click already
  // selected it; selection.ts)
  canvas.addEventListener(
    'dblclick',
    (e) => {
      const s = getState();
      if (!s || !s.humanId || ui.mode.kind !== 'none' || e.shiftKey || mapInputPaused()) return;
      const p = local(e);
      const unit = renderer.ownFleetAt(p.x, p.y)?.[0] ?? renderer.ownWarshipAt(p.x, p.y);
      if (unit < 0) return;
      ui.selection = sameTypeInView(s, s.humanId, unit, renderer.ownUnitsIn(0, 0, camera.viewW, camera.viewH));
      ui.pendingSpearhead = null;
    },
    opts,
  );
  canvas.addEventListener('pointercancel', (e) => endPress(e, true), opts);
  canvas.addEventListener(
    'pointerleave',
    () => {
      if (!press) {
        ui.hoverTile = -1;
        ui.hoverPx = null;
      }
    },
    opts,
  );
  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), opts);
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (mapInputPaused()) return;
      const p = local(e);
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY; // deltaMode 1 = lines
      camera.zoomAt(p.x, p.y, Math.exp(-Math.max(-300, Math.min(300, dy)) * 0.0015));
    },
    { signal: ac.signal, passive: false },
  );

  // ---- Area mode marking (areaMark.ts): the map width and radius clamp come from the live state
  const areaCtx = (): { w: number; maxR: number } | null => {
    const s = getState();
    const kind = areaKindOf(ui.mode);
    if (!s || !s.humanId || !kind || s.phase !== 'playing') return null;
    return { w: s.map.width, maxR: areaMaxFor(s, s.humanId, kind) };
  };
  const areaHover = (tile: number): void => {
    if (ui.area?.mark.phase !== 'edge' || !areaActive(ui)) return;
    const c = areaCtx();
    if (c) ui.area.mark = areaStep(ui.area.mark, { t: 'hover', tile }, c.w, c.maxR);
  };
  const areaDrag = (from: number, to: number): void => {
    const c = areaCtx();
    if (c) ui.area.mark = areaStep(ui.area.mark, { t: 'drag', from, to }, c.w, c.maxR);
  };
  const areaUp = (tile: number, dragged: boolean): void => {
    const c = areaCtx();
    if (c) ui.area.mark = areaStep(ui.area.mark, { t: 'up', tile, dragged }, c.w, c.maxR);
  };

  function leftClick(tile: number, shift: boolean): void {
    const s = getState();
    // the owner console's map picks also work while watching (no nation of one's own)
    if (s && tile >= 0 && ui.mode.kind === 'adminTile') {
      ui.mode.pick(tile);
      return;
    }
    if (!s || tile < 0 || !s.humanId) return;
    const h = s.humanId;
    if (s.phase === 'spawn') {
      dispatch({ type: 'spawn', tile });
      return;
    }
    if (s.phase !== 'playing') return;
    const me = s.players[h];
    const mode = ui.mode;
    // Target modes: the click is the target; stay in the mode while Shift is held.
    let ok: boolean | null = null;
    switch (mode.kind) {
      case 'build': {
        // Forgiving placement: the nearest valid own tile near the click, or a nearby building of that type to upgrade.
        // x3 / x5 (or Shift = x5): Action buildMany queues that many levels (hud/buildMenu.ts).
        const n = effectiveCount(ui, shift);
        if (n > 1) {
          ok = dispatch(buildClickAction(s, h, mode.building, tile, n)).ok;
          break;
        }
        const t = resolveBuild(s, h, mode.building, tile);
        ok = dispatch({ type: 'build', building: mode.building, tile: t.tile >= 0 ? t.tile : tile }).ok;
        break;
      }
      case 'paradrop':
      case 'barrage':
      case 'bomb':
      case 'missile': {
        // Area mode: the tap marks the circle's centre or edge (Confirm sends the salvo, hud/areaBar.ts)
        if (areaActive(ui)) {
          areaUp(tile, false);
          return;
        }
        // checked first (the same check the cursor preview shows); the launch site is picked here when not chosen
        const t = strikeTarget(s, me, ui, mode, tile);
        const a = strikeAction(mode, tile, t);
        if (a && a.type === 'launchMissile' && a.kind === 'atomBomb' && t.count > 1 && deps.confirm) {
          // more than one atom bomb at once: asks first (the salvo goes when confirmed)
          const n = t.count;
          deps.confirm(`Fire ${n} atom bombs at once? Each wipes out everything within ${t.radius} tiles, your own land too, and every nation turns on you.`, `Fire ${n}`, () => dispatch(a));
          ok = true;
        } else if (a) ok = dispatch(a).ok;
        else {
          ui.toast = { text: t.reason || 'Not possible here', until: performance.now() + TOAST_MS };
          ok = false;
        }
        break;
      }
      case 'transport':
        ok = sendTransport(s, ui, dispatch, mode.from, tile);
        break;
      case 'moveWarship':
        ok = dispatch({ type: 'moveWarship', unitId: mode.unitId, tile }).ok;
        break;
      case 'cruise': {
        // a cruise missile from the nearest loaded ship of the selection in reach (cruise.ts)
        const a = cruiseClick(s, me, mode.ships, tile);
        if (typeof a === 'string') {
          ui.toast = { text: a, until: performance.now() + TOAST_MS };
          ok = false;
        } else ok = dispatch(a).ok;
        break;
      }
      case 'stealth': {
        if (mode.aims) {
          // multi-target (mode chip "Add target"): the click adds an aim point; "Launch" sends them (hud/stealthAims.ts)
          const next = stealthAimClick(s, me, mode.airfield, mode.aims, tile);
          if (typeof next === 'string') ui.toast = { text: next, until: performance.now() + TOAST_MS };
          else ui.mode = { ...mode, aims: next };
          return;
        }
        // the stealth strike from the chosen airfield (stealth.ts)
        const a = stealthClick(s, me, mode.airfield, tile);
        if (typeof a === 'string') {
          ui.toast = { text: a, until: performance.now() + TOAST_MS };
          ok = false;
        } else ok = dispatch(a).ok;
        break;
      }
      case 'antiRadar': {
        // an anti-radar missile at the enemy SAM site clicked (antiRadarUi.ts): only while its radar is on
        const a = antiRadarClick(s, me, mode.airfield, tile);
        if (typeof a === 'string') {
          ui.toast = { text: a, until: performance.now() + TOAST_MS };
          ok = false;
        } else ok = dispatch(a).ok;
        break;
      }
      case 'blitz': {
        // a tank division's blitz (blitzUi.ts): the click is where it surges
        const r = blitzClick(s, ui, dispatch, tile);
        if (!r.ok && r.reason) ui.toast = { text: r.reason, until: performance.now() + TOAST_MS };
        ok = r.ok;
        break;
      }
      case 'recon': {
        // a recon plane from the chosen airfield (hud/variantOrders.ts)
        const a = reconClickAction(s, h, mode.airfield, tile);
        if (typeof a === 'string') {
          ui.toast = { text: a, until: performance.now() + TOAST_MS };
          ok = false;
        } else ok = dispatch(a).ok;
        break;
      }
      case 'spawnWarship':
      case 'buildTankDivision': {
        // warship: the water tile where it appears; tank division: the factory that builds it (selection.ts)
        const a = mode.kind === 'spawnWarship' ? spawnWarshipAction(s, h, tile, mode.variant) : tankDivisionClickAction(s, h, tile, pickTiles());
        if (typeof a === 'string') {
          ui.toast = { text: a, until: performance.now() + TOAST_MS };
          ok = false;
        } else ok = dispatch(a).ok;
        break;
      }
      case 'adminTile':
        // the owner console's pick: it stays on for more clicks until Esc
        mode.pick(tile);
        return;
      case 'pillarPick': {
        // aims a warship stance, a division's front or an air mission (pillars.ts)
        const r = pillarPickClick(s, ui, dispatch, tile);
        if (!r.ok && r.reason) ui.toast = { text: r.reason, until: performance.now() + TOAST_MS };
        ok = r.ok;
        break;
      }
      case 'none':
        // own units selected: the click is their order (water / own land / spearhead), see selection.ts
        if (ui.selection.length && selectionClick(s, ui, dispatch, tile, (text) => (ui.toast = { text, until: performance.now() + TOAST_MS }))) return;
        break;
    }
    if (ok !== null) {
      if (ok && !shift) ui.mode = { kind: 'none' };
      return;
    }
    if (isWater(s.map.terrain[tile])) return;
    if (s.map.owner[tile] === h) {
      // a click on your land near one of your buildings selects the nearest one (its marker is bigger than its tile)
      const near = nearestOwnBuilding(s, h, tile, pickTiles());
      const pick = near >= 0 ? near : tile;
      ui.selectedTile = ui.selectedTile === pick ? -1 : pick;
      return;
    }
    dispatch({ type: 'attack', tile, troops: troopsToSend(me, ui) });
  }

  // ---- minimap: click or drag centres the camera ----
  let mmDown = false;
  const mmCentre = (e: PointerEvent) => {
    const r = minimap.getBoundingClientRect();
    const t = renderer.minimapToTile(e.clientX - r.left, e.clientY - r.top);
    if (t) camera.centerOn(t.x, t.y);
  };
  minimap.addEventListener(
    'pointerdown',
    (e) => {
      mmDown = true;
      ui.contextMenu = null;
      try {
        minimap.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      mmCentre(e);
    },
    opts,
  );
  minimap.addEventListener('pointermove', (e) => mmDown && mmCentre(e), opts);
  minimap.addEventListener('pointerup', () => (mmDown = false), opts);
  minimap.addEventListener('pointercancel', () => (mmDown = false), opts);
  minimap.addEventListener('contextmenu', (e) => e.preventDefault(), opts);

  // ---- keyboard ----
  const held = new Set<string>();
  window.addEventListener(
    'keydown',
    (e) => {
      if (isTextInput(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const s = getState();
      if (!s || !s.humanId) return;
      const k = e.key;
      const code = e.code;
      // Shift+D: the doctrine picker (every single letter is taken; plain D pans)
      if (e.shiftKey && code === 'KeyD') {
        e.preventDefault();
        if (!e.repeat) deps.toggleDrawer?.('doctrine');
        return;
      }
      // Shift+W: every warship, Shift+A: every tank division (selection.ts); plain W / A pan
      if (e.shiftKey && (code === 'KeyW' || code === 'KeyA') && s.phase === 'playing') {
        e.preventDefault();
        if (!e.repeat) {
          ui.selection = selectAllOf(s, s.humanId, code === 'KeyW' ? 'warship' : 'tankDivision');
          ui.pendingSpearhead = null;
          if (!ui.selection.length) ui.toast = { text: code === 'KeyW' ? 'You have no warships' : 'You have no tank divisions', until: performance.now() + TOAST_MS };
        }
        return;
      }
      // Panning keys are tracked by physical position so they work on any keyboard layout.
      if (PAN_CODES.has(code)) {
        held.add(code);
        e.preventDefault();
        return;
      }
      if (e.repeat && k !== '[' && k !== ']') return;
      if (k === 'Escape') {
        if (ui.contextMenu) ui.contextMenu = null;
        else if (deps.closeOverlay?.()) return;
        else if (ui.mode.kind !== 'none') ui.mode = { kind: 'none' };
        else if (ui.pendingSpearhead) ui.pendingSpearhead = null;
        else if (ui.selection.length || ui.buildingSel.ids.length) {
          ui.selection = [];
          ui.buildingSel = { ...NO_BUILDING_SEL, levels: ui.buildingSel.levels };
        }
        else ui.selectedTile = -1;
        return;
      }
      if (k === ' ') {
        e.preventDefault();
        ui.paused = !ui.paused;
        (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      if (k === '+' || k === '=') {
        ui.speed = SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(ui.speed) + 1)];
        return;
      }
      if (k === '-' || k === '_') {
        ui.speed = SPEEDS[Math.max(0, SPEEDS.indexOf(ui.speed) - 1)];
        return;
      }
      if (k === '[' || k === ']') {
        const v = Math.round((ui.attackShare + (k === '[' ? -0.1 : 0.1)) * 20) / 20;
        ui.attackShare = Math.max(0.05, Math.min(1, v));
        return;
      }
      if (k === '?' || code === 'F1') {
        e.preventDefault();
        deps.toggleHelp();
        return;
      }
      const up = k.length === 1 ? k.toUpperCase() : '';
      if (up === 'T') return deps.openResearch();
      // With buildings selected (Shift+drag box): U upgrades them, Shift+U cycles x1 / x3 / x5 (selection.ts)
      if (up === 'U' && s.phase === 'playing' && activeBuildings(s, s.humanId, ui.buildingSel).length) {
        if (e.shiftKey) ui.buildingSel = { ...ui.buildingSel, levels: nextUpgradeLevels(ui.buildingSel.levels) };
        else {
          const a = upgradeSelectionAction(s, s.humanId, ui.buildingSel);
          if (a) dispatch(a);
        }
        return;
      }
      const drawer = DRAWER_BY_KEY.get(up);
      if (drawer) {
        deps.toggleDrawer?.(drawer);
        return;
      }
      if (up === 'M') {
        ui.showMinimap = !ui.showMinimap;
        return;
      }
      if (up === 'V') {
        ui.showResources = !ui.showResources;
        return;
      }
      if (up === 'B') {
        ui.showSupply = !ui.showSupply;
        return;
      }
      if (up === 'C') {
        const me = s.players[s.humanId];
        if (me && me.capital >= 0) camera.centerOn((me.capital % s.map.width) + 0.5, ((me.capital / s.map.width) | 0) + 0.5);
        return;
      }
      const strike = up ? strikeForKey(up) : null;
      if (strike && s.phase === 'playing') {
        deps.strike?.(strike);
        return;
      }
      // Digits by physical key, so Shift+1 still means the City hotkey.
      const digit = /^(?:Digit|Numpad)(\d)$/.exec(code);
      const b = HOTKEYS.get(digit ? digit[1] : up);
      if (b && s.phase === 'playing') {
        ui.contextMenu = null;
        ui.mode = ui.mode.kind === 'build' && ui.mode.building === b ? { kind: 'none' } : { kind: 'build', building: b };
      }
    },
    opts,
  );
  window.addEventListener('keyup', (e) => held.delete(e.code), opts);
  window.addEventListener('blur', () => held.clear(), opts);

  // Range sliders keep focus after a drag; drop it so arrow keys pan instead of nudging the slider.
  document.addEventListener(
    'change',
    (e) => {
      const t = e.target;
      if (t instanceof HTMLInputElement && t.type === 'range') t.blur();
    },
    opts,
  );

  // Smooth key panning.
  let raf = 0;
  let last = performance.now();
  const loop = (now: number) => {
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    if (held.size) {
      let dx = 0;
      let dy = 0;
      if (held.has('KeyA') || held.has('ArrowLeft')) dx += 1;
      if (held.has('KeyD') || held.has('ArrowRight')) dx -= 1;
      if (held.has('KeyW') || held.has('ArrowUp')) dy += 1;
      if (held.has('KeyS') || held.has('ArrowDown')) dy -= 1;
      if (dx || dy) camera.pan(dx * KEY_PAN_SPEED * dt, dy * KEY_PAN_SPEED * dt);
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  return () => {
    ac.abort();
    clearTimeout(longTimer);
    cancelAnimationFrame(raf);
    held.clear();
  };
}
