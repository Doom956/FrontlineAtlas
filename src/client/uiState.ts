// UI state shared by input, HUD and renderer (client only, never read by the sim).
import type { Action, ActionResult, BuildingType, GameState, NavalVariant } from '../sim/types';
import type { AreaMark } from './areaMark';
import type { AreaPlan } from './areaStrike';
import { loadArea, loadSalvo, type AreaPrefs, type SalvoPrefs } from './salvoPrefs';
import type { UnitGroups } from './unitGroups';

export type TargetMode =
  | { kind: 'none' }
  | { kind: 'build'; building: BuildingType }
  | { kind: 'transport'; from: number } // next click = landing tile (from = chosen own coast tile, -1 = auto)
  | { kind: 'bomb'; airfield: number }
  | { kind: 'missile'; silo: number; missile: 'rocket' | 'atomBomb' }
  | { kind: 'moveWarship'; unitId: number }
  /** next click = land a cruise missile hits (cruise.ts): fired from the nearest loaded one of these own ships in reach */
  | { kind: 'cruise'; ships: number[] }
  /**
   * next click = the target of the stealth strike (client/stealth.ts) from this own airfield; `aims` (multi-target,
   * after "Add target" in the mode chip): the clicks add aim points (up to STEALTH.multiMax) and "Launch" sends them
   */
  | { kind: 'stealth'; airfield: number; aims?: number[] }
  /** next click = the enemy SAM site an anti-radar missile flies at from this own airfield (client/antiRadarUi.ts) */
  | { kind: 'antiRadar'; airfield: number }
  /** next click = drop zone for paratroopers (airfield: a chosen one, -1 = the nearest ready one) */
  | { kind: 'paradrop'; airfield: number }
  /** next click = centre of an artillery barrage */
  | { kind: 'barrage' }
  /** next click = the water tile where an ordered warship appears (selection.ts; shaded area = valid); variant = the
   *  Arsenal ship picked at the Port (absent = the path's default) */
  | { kind: 'spawnWarship'; variant?: NavalVariant }
  /** next click = where a recon plane flies from `airfield` (tile; -1 = the nearest ready one; hud/variantOrders.ts) */
  | { kind: 'recon'; airfield: number }
  /** next click = one of your factories: build a tank division there (selection.ts) */
  | { kind: 'buildTankDivision' }
  /** a tank division's blitz (client/blitzUi.ts): the next click is where it surges */
  | { kind: 'blitz'; unitId: number }
  /** the next drag on the map draws the selection box (Upgrade many in the build menu; mouse or finger, no key) */
  | { kind: 'boxSelect' }
  /** owner console: clicks go to `pick` (sticky until Esc); brush = dragging paints too (adminConsole.ts) */
  | { kind: 'adminTile'; label: string; pick: (tile: number) => void; brush?: boolean; radius?: number }
  /** next click aims a stance / mode / air mission (pillars.ts): ships, divisions or an airfield tile (-1 = all) */
  | { kind: 'pillarPick'; pick: 'bombard' | 'blockade' | 'front' | 'airSupport' | 'airStrategic' | 'airSuperiority'; unitIds: number[]; airfield: number; label: string };

export interface UiState {
  mode: TargetMode;
  /** share of the army sent per attack/transport, 0.01..1 */
  attackShare: number;
  /** composition of sent troops: 'all' = proportional to the army; 'custom' uses customMix weights */
  attackMixMode: 'all' | 'custom';
  customMix: { infantry: number; armor: number; artillery: number }; // weights 0..1
  hoverTile: number; // -1 none
  /** pointer position over the map in CSS px (null when it is off the map): picks the hovered warship */
  hoverPx: { x: number; y: number } | null;
  selectedTile: number; // -1 none
  paused: boolean;
  /** x8 / x16 only from the owner console (single player) */
  speed: 1 | 2 | 4 | 8 | 16;
  /** real play time in ms (single player): counts real seconds while playing and not paused, so the top-right clock is
   * steady whatever the x1/x2/x4 speed is. Client only (not sim state). Seeded from game time when a game starts or loads. */
  playRealMs: number;
  showResources: boolean; // overlay toggle (V)
  showSupply: boolean; // overlay toggle (B)
  showMinimap: boolean; // minimap toggle (M), off by default: the map itself is the overview
  /** faint glow along your heartland (set by the HUD while the Army drawer or the map key is open) */
  showHeartland: boolean;
  contextMenu: { x: number; y: number; tile: number } | null;
  /** last action failure (or notice) to show as a toast: red unless `kind` says otherwise; one `key` replaces in place */
  toast: { text: string; until: number; kind?: 'info' | 'good' | 'bad' | 'warn'; key?: string } | null;
  /** floating texts on the map ("+120 gold"), added by the HUD, drawn and expired by the renderer */
  floaters: Floater[];
  /** selected own warships and tank divisions (unit ids; selection.ts) */
  selection: number[];
  /** Shift+drag selection box in canvas CSS px while dragging, else null */
  selectBox: { x0: number; y0: number; x1: number; y1: number } | null;
  /** own buildings picked by the Shift+drag box (selection.ts): ids, building types switched off by the filter
   *  chips, and the levels U orders (Shift+U cycles x1 / x3 / x5) */
  buildingSel: { ids: number[]; off: BuildingType[]; levels: 1 | 3 | 5 };
  /** tank divisions selected and enemy land clicked once: the spearhead waiting for a second click to confirm */
  pendingSpearhead: { tile: number; at: number } | null;
  /** owner console debug overlay (fps, ms per tick, AI attacks) */
  debugOverlay: boolean;
  /** build menu / quick bar count x1 / x3 / x5: a click places the building and queues it up to that many levels
   *  (Action buildMany; holding Shift = x5) */
  buildCount: 1 | 3 | 5;
  /** salvo size per strike (x1 / x3 / x5 / All = 0): how many bombers / missiles one click sends (salvoPrefs.ts;
   *  bombs and rockets are remembered, atom bombs start at x1) */
  salvo: SalvoPrefs;
  /** Area mode per strike (salvoPrefs.ts; bombs and rockets are remembered): a salvo bigger than x1 is aimed by marking a
   *  circle instead of one tile (areaStrike.ts) */
  areaOn: AreaPrefs;
  /** the circle being marked and the plan shown for it (areaMark.ts, areaStrike.ts; never read by the sim) */
  area: { mark: AreaMark; plan: AreaPlan | null };
  /** the player's named unit groups for this game (unitGroups.ts; plain JSON, a saved game can store it) */
  groups: UnitGroups;
}

/** A short-lived text rising from a map position. */
export interface Floater {
  x: number; // tile coords (float)
  y: number;
  text: string;
  color: string;
  /** performance.now() when added */
  born: number;
}
export const FLOATER_MS = 1600;
export const MAX_FLOATERS = 40;

/** Adds a floater, dropping the oldest when there are too many. */
export function addFloater(ui: UiState, f: Floater): void {
  ui.floaters.push(f);
  if (ui.floaters.length > MAX_FLOATERS) ui.floaters.splice(0, ui.floaters.length - MAX_FLOATERS);
}

export function defaultUiState(): UiState {
  return {
    mode: { kind: 'none' },
    attackShare: 0.3,
    attackMixMode: 'all',
    customMix: { infantry: 1, armor: 1, artillery: 1 },
    hoverTile: -1,
    hoverPx: null,
    selectedTile: -1,
    paused: false,
    speed: 1,
    playRealMs: 0,
    showResources: false,
    showSupply: false,
    showMinimap: false,
    showHeartland: false,
    contextMenu: null,
    toast: null,
    floaters: [],
    selection: [],
    selectBox: null,
    pendingSpearhead: null,
    buildingSel: { ids: [], off: [], levels: 1 },
    debugOverlay: false,
    buildCount: 1,
    salvo: loadSalvo(),
    areaOn: loadArea(),
    area: { mark: { phase: 'idle' }, plan: null },
    groups: { next: 1, groups: [], removed: null },
  };
}

/** Sends an action for the human player; returns the result (the HUD toasts failures). */
export type Dispatch = (action: Action) => ActionResult;
export type GetState = () => GameState | null;
