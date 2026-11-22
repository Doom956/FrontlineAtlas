// Build menu (Tab): a tidy grid of cards grouped Economy / Military / Defence / Special, each with the building's
// pixel picture (units: their map sprite), name, cost in words, build time and one-line effect; locked ones say why
// in place of the effect, ones you can't pay yet say how much is missing. Click a card to enter build mode (one
// click), right-click to pin / unpin it on the quick bar (hud/quickBar.ts). No hotkeys show on the cards. A count
// selector x1 / x3 / x5 (holding Shift = x5) makes one click place the building and queue it up to that many levels
// (Action buildMany: each level still takes its build time; what can't be paid is not queued). The Military group
// also sells warships, bombers, fighters and tank divisions; the Tools row points to the building selection
// (Shift+drag a box over your buildings, then Upgrade x1 / x3 / x5: client/selection.ts, hud/buildingSelection.ts).
//
// The pure helpers at the top (counts, bulk preview texts, the click's action, quick-bar picks) have no DOM and are
// what tests/buildMenu.test.ts checks.
import './buildMenu.css';
import { buildManyPreview, type BuildManyPreview, type BulkCost } from '../../sim/bulkbuild';
import { buildingCost, countBuildings } from '../../sim/buildings';
import { BUILDINGS, BUILDING_ORDER, BULK_MAX_COUNT, TECHS, UNITS } from '../../sim/config';
import { buildingAllowed, buildSeconds, mods } from '../../sim/rules';
import { hasTech } from '../../sim/tech';
import { howToGet, onOrder, techComing, techFirst } from './procure';
import { bestFactory, canBuildTankDivision, tankBuildSeconds, tankDivisionCost, tankDivisionCount, tankDivisionLimit } from '../../sim/tanks';
import type { Action, BuildingType, GameState, Player } from '../../sim/types';
import { formatCount } from '../render/common';
import { BUYABLE_UNITS, buildUnit, priceText, UNIT_TEXT, unitBuildStatus, type BuyableUnit } from '../forces';
import { enterTankDivisionBuildMode, enterWarshipSpawnMode } from '../selection';
import { maxLevel, resolveBuild } from '../simx';
import type { UiState } from '../uiState';
import { STRIKES } from '../strikes';
import { BUILD_TAB_OF, BUILD_TABS, buildingTexts, type BuildTab } from './text';
import { el, fmtSeconds, setClass, setText, setTip, setVisible, type HudCtx } from './dom';
import { iconSpan, lineIcon } from './glyph';
import { catSpan, pixelGlyph, pixelIcon } from './pixelIcons';
import { paintPortrait } from './portrait';

// ================================================================================================ pure helpers

export type BuildCount = 1 | 3 | 5;
export const BUILD_COUNTS: readonly BuildCount[] = [1, 3, 5];
/** Hotkey that opens the build menu (free in input.ts; Space is pause). */
export const BUILD_MENU_KEY = 'Tab';
/** Buttons on the quick bar. */
export const QUICK_SLOTS = 6;

/** Count a click uses: Shift held = x5, else the selector (never above the sim's BULK_MAX_COUNT). */
export function effectiveCount(ui: Pick<UiState, 'buildCount'>, shift: boolean): number {
  const n = shift ? 5 : ui.buildCount || 1;
  return Math.max(1, Math.min(BULK_MAX_COUNT, n));
}

/**
 * The action a build-mode click sends: count 1 = the classic build (snapped to the nearest valid own tile or a
 * nearby building of that type to upgrade, as before); more = Action buildMany (it snaps the same way itself).
 */
export function buildClickAction(state: GameState, pid: number, building: BuildingType, tile: number, count: number): Action {
  if (count > 1) return { type: 'buildMany', building, tile, count };
  const t = resolveBuild(state, pid, building, tile);
  return { type: 'build', building, tile: t.tile >= 0 ? t.tile : tile };
}

/** "12.4k gold + 300 iron" ('' when free). */
export function costText(c: BulkCost): string {
  const parts: string[] = [];
  if (c.gold > 0) parts.push(`${formatCount(c.gold)} gold`);
  if (c.iron > 0) parts.push(`${formatCount(c.iron)} iron`);
  return parts.join(' + ');
}

/** The ghost / tooltip line for a bulk click: what it queues, what it costs and what it can't afford. */
export function bulkPreviewText(pv: BuildManyPreview, building: BuildingType): { text: string; sub: string; tone: 'ok' | 'up' | 'short' | 'no' } {
  const name = BUILDINGS[building].name;
  if (pv.error) return { text: pv.error, sub: '', tone: 'no' };
  const ups = pv.upgrade ? pv.levelsQueued : pv.levelsQueued - 1;
  const what = pv.upgrade
    ? `${name} -> level ${pv.toLevel}: ${pv.levelsQueued} upgrade${pv.levelsQueued === 1 ? '' : 's'} queued`
    : `${name} -> level ${pv.toLevel}: ${ups > 0 ? `${ups} upgrade${ups === 1 ? '' : 's'} queued` : 'build only'}`;
  const text = `${what}, ${costText(pv.cost) || 'free'}`;
  if (pv.levelsQueued < pv.requested) {
    const miss = costText(pv.shortBy);
    return { text, sub: `Can afford ${pv.levelsQueued} of ${pv.requested}${miss ? ` (short ${miss})` : ''}`, tone: 'short' };
  }
  return { text, sub: 'Each level still takes its build time', tone: pv.upgrade ? 'up' : 'ok' };
}

// ------------------------------------------------------------------------------------------------ quick-bar picks

/** Minimal storage (sessionStorage / localStorage or a stub in tests). */
export interface PickStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}
const PICKS_KEY = 'fa.quickbar.v1';
const DEFAULT_PICKS: BuildingType[] = ['city', 'farm', 'market', 'barracks', 'fort', 'port', 'mine', 'factory', 'lab'];

/**
 * Which buildings sit on the quick bar: pinned ones first (in pin order), then the most used (a use counts more the
 * more recent it is), then sensible defaults. Saved per browser (localStorage, failures ignored).
 */
export class QuickPicks {
  pinned: BuildingType[] = [];
  /** use score per building (decays a little with every use of anything) */
  score: Partial<Record<BuildingType, number>> = {};
  constructor(private store: PickStore | null = null) {
    this.load();
  }
  /** Starts from the defaults and stops saving (a tutorial: the player's own picks stay as they were). */
  startFresh(): void {
    this.pinned = [];
    this.score = {};
    this.store = null;
  }
  isPinned(b: BuildingType): boolean {
    return this.pinned.includes(b);
  }
  /** Pins or unpins; returns true when it is pinned now. */
  togglePin(b: BuildingType): boolean {
    if (this.isPinned(b)) this.pinned = this.pinned.filter((x) => x !== b);
    else {
      this.pinned.push(b);
      if (this.pinned.length > QUICK_SLOTS) this.pinned.shift();
    }
    this.save();
    return this.isPinned(b);
  }
  /** A building was picked (any way: menu, quick bar, hotkey). */
  use(b: BuildingType): void {
    for (const k of Object.keys(this.score) as BuildingType[]) this.score[k] = (this.score[k] ?? 0) * 0.92;
    this.score[b] = (this.score[b] ?? 0) + 1;
    this.save();
  }
  /** Up to n buildings for the bar; `ok` filters out what this game or this player can't use. */
  list(n: number, ok: (b: BuildingType) => boolean = () => true): BuildingType[] {
    const out: BuildingType[] = [];
    const add = (b: BuildingType) => {
      if (out.length < n && !out.includes(b) && BUILDINGS[b] && ok(b)) out.push(b);
    };
    for (const b of this.pinned) add(b);
    const used = (Object.keys(this.score) as BuildingType[])
      .filter((b) => (this.score[b] ?? 0) > 0.05)
      .sort((a, b) => (this.score[b] ?? 0) - (this.score[a] ?? 0) || BUILDING_ORDER.indexOf(a) - BUILDING_ORDER.indexOf(b));
    for (const b of used) add(b);
    for (const b of DEFAULT_PICKS) add(b);
    for (const b of BUILDING_ORDER) add(b);
    return out;
  }
  private load(): void {
    try {
      const raw = this.store?.getItem(PICKS_KEY);
      if (!raw) return;
      const v = JSON.parse(raw) as { pinned?: unknown; score?: unknown };
      if (Array.isArray(v.pinned)) this.pinned = v.pinned.filter((b): b is BuildingType => typeof b === 'string' && !!BUILDINGS[b as BuildingType]).slice(0, QUICK_SLOTS);
      if (v.score && typeof v.score === 'object') {
        for (const [k, s] of Object.entries(v.score as Record<string, unknown>)) {
          if (BUILDINGS[k as BuildingType] && typeof s === 'number' && Number.isFinite(s)) this.score[k as BuildingType] = s;
        }
      }
    } catch {
      /* no storage or bad data: defaults */
    }
  }
  private save(): void {
    try {
      this.store?.setItem(PICKS_KEY, JSON.stringify({ pinned: this.pinned, score: this.score }));
    } catch {
      /* storage blocked */
    }
  }
}

/**
 * Keeps buttons from jumping under the cursor: items still wanted stay in their slots, new ones fill the free slots
 * in `next` order (pinned and most-used first).
 */
export function stableSlots<T>(prev: readonly (T | null)[], next: readonly T[], n: number): (T | null)[] {
  const out: (T | null)[] = [];
  for (let k = 0; k < n; k++) out.push(prev[k] !== undefined && prev[k] !== null && next.includes(prev[k] as T) ? (prev[k] as T) : null);
  const rest = next.filter((x) => !out.includes(x));
  for (let k = 0; k < n && rest.length; k++) if (out[k] === null) out[k] = rest.shift()!;
  return out;
}

/** The browser's localStorage when it works, else null. */
export function browserStore(): PickStore | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------ building texts

/** A tech is "close" when it is researched, being researched or on order, or all its prerequisites are done. */
function techClose(p: Player, t: keyof typeof TECHS | null): boolean {
  if (!t) return true;
  return techComing(p, t) || TECHS[t].requires.every((r) => hasTech(p, r));
}

/** Why a building can't be built now ('' = it can). */
export function lockReason(state: GameState, me: Player, type: BuildingType): string {
  const info = BUILDINGS[type];
  if (!buildingAllowed(state, type)) return 'Off in this game';
  if (info.tech && !hasTech(me, info.tech)) return onOrder(me, info.tech) ? `${TECHS[info.tech].name} is on order (Arsenal)` : techFirst(info.tech);
  const c = buildingCost(state, me.id, type);
  if (me.gold < c.gold) return `Needs ${formatCount(c.gold)} gold`;
  if (me.iron < c.iron) return `Needs ${formatCount(c.iron)} iron: build a Mine`;
  return '';
}

/** Tooltip of a building button (menu card and quick bar). */
export function buildingTip(state: GameState, me: Player, type: BuildingType): string {
  const info = BUILDINGS[type];
  const c = buildingCost(state, me.id, type);
  const tx = buildingTexts(mods(state).noNukes, type, info.description);
  const owned = countBuildings(state, me.id, type, true);
  const lv = maxLevel(type);
  const why = lockReason(state, me, type);
  return (
    `${info.name}  ${formatCount(c.gold)} gold${c.iron ? ` + ${formatCount(c.iron)} iron` : ''}\n${tx.description}` +
    `\nBuilds in ${fmtSeconds(buildSeconds(state, info.buildTime))}` +
    (owned ? `. You have ${owned}` : '') +
    (lv > 1 ? `. Up to level ${lv}: Levels x3 / x5 queue that many in one click` : '') +
    (why ? `\n${why}` : '')
  );
}

/** Military entries that are units, not buildings. */
export type MenuUnit = BuyableUnit | 'tankDivision';

// ------------------------------------------------------------------------------------------------ military entries

/** Can the player order a tank division now (at its best factory)? */
export function tankDivisionStatus(state: GameState, me: Player): { allowed: boolean; ok: boolean; locked: boolean; line: string; factory: number } {
  const allowed = buildingAllowed(state, 'factory');
  if (!allowed) return { allowed, ok: false, locked: true, line: 'Tank divisions are off in this game', factory: -1 };
  if (!hasTech(me, 'mechanization')) return { allowed, ok: false, locked: true, line: onOrder(me, 'mechanization') ? `${TECHS.mechanization.name} is on order (Arsenal)` : howToGet(state, me, 'mechanization'), factory: -1 };
  const f = bestFactory(state, me.id);
  if (f < 0) return { allowed, ok: false, locked: true, line: 'Build a Factory first', factory: -1 };
  const r = canBuildTankDivision(state, me.id, f);
  const lim = tankDivisionLimit(state, me.id);
  const have = tankDivisionCount(state, me.id);
  if (!r.ok) return { allowed, ok: false, locked: false, line: r.reason ?? 'Not possible now', factory: f };
  return { allowed, ok: true, locked: false, line: `${have} of ${lim} divisions. Click a Factory of yours (builds in ${fmtSeconds(tankBuildSeconds(state))})`, factory: f };
}

/** "1.8k gold + 150 iron + 80 oil" for a division. */
export function tankPriceText(state: GameState, pid: number): string {
  const c = tankDivisionCost(state, pid);
  return `${formatCount(c.gold)} gold + ${formatCount(c.iron)} iron + ${formatCount(c.oil)} oil, ${formatCount(c.armor + c.infantry + c.artillery)} troops`;
}

/** Small top-down tank line glyph (no icon id for it yet). */
export function tankGlyph(px = 24): string {
  return `<svg viewBox="0 0 24 24" width="${px}" height="${px}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="12" width="18" height="6" rx="3"/><path d="M7 12V9h8v3M15 10.5h6"/><circle cx="7" cy="15" r="1"/><circle cx="12" cy="15" r="1"/><circle cx="17" cy="15" r="1"/></svg>`;
}

/** A card line without hotkey mentions: "buy Flight in the Arsenal (T)" reads "buy Flight in the Arsenal". */
export function withoutKeys(line: string): string {
  return line.replace(/ \((?:[A-Z0-9]|Shift\+[A-Z]|Tab|Esc)\)/g, '');
}

/** "Short by 300 gold" when the player can't pay a building yet ('' when they can). */
export function shortText(me: Pick<Player, 'gold' | 'iron'>, cost: { gold: number; iron: number }): string {
  if (me.gold < cost.gold) return `Short by ${formatCount(cost.gold - me.gold)} gold`;
  if (me.iron < cost.iron) return `Short by ${formatCount(cost.iron - me.iron)} iron`;
  return '';
}

// ================================================================================================ the menu

const GROUP_LABEL: Record<BuildTab, string> = { economy: 'Economy', military: 'Military', defence: 'Defence', special: 'Special' };

interface Card {
  btn: HTMLButtonElement;
  update: (s: GameState, me: Player) => void;
}

export interface BuildMenuHooks {
  picks: QuickPicks;
  /** a building was picked (quick bar refreshes, the pick counts as a use) */
  picked: (b: BuildingType) => void;
}

/** The count selector x1 / x3 / x5 (one per place it shows; all read and write ui.buildCount). */
export function countSelector(ctx: HudCtx, cls = ''): { el: HTMLElement; sync: () => void } {
  const box = el('div', `bm-count ${cls}`);
  box.setAttribute('role', 'radiogroup');
  box.setAttribute('aria-label', 'Levels per click');
  const bs = BUILD_COUNTS.map((n) => {
    const b = el('button', 'bm-cnt', `x${n}`);
    b.type = 'button';
    b.dataset.test = `count-${n}`;
    b.setAttribute('role', 'radio');
    b.dataset.tip =
      n === 1 ? 'x1: one click builds one level' : `x${n}: one click places the building and queues it up to ${n} levels (or adds ${n} levels to one of yours). Each level still takes its build time; only what you can pay is queued.`;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      ctx.ui.buildCount = n;
      sync();
      ctx.refreshSoon();
    });
    box.append(b);
    return { n, b };
  });
  const sync = () => {
    for (const { n, b } of bs) {
      setClass(b, 'on', ctx.ui.buildCount === n);
      b.setAttribute('aria-checked', String(ctx.ui.buildCount === n));
    }
  };
  sync();
  return { el: box, sync };
}

export class BuildMenu {
  readonly el: HTMLElement;
  private cards: Card[] = [];
  private count: { el: HTMLElement; sync: () => void };
  private isOpen = false;
  private ac = new AbortController();

  constructor(
    private ctx: HudCtx,
    private hooks: BuildMenuHooks,
  ) {
    this.el = el('div', 'bm hidden');
    this.el.dataset.test = 'build-menu';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Build menu');
    const head = el('div', 'bm-head');
    const title = el('div', 'bm-title');
    title.append(iconSpan(pixelIcon('build', 16), 'bm-t-ic'), el('span', 'bm-t', 'Build'));
    this.count = countSelector(ctx);
    const countWrap = el('div', 'bm-count-wrap');
    countWrap.append(el('span', 'bm-count-l', 'Levels per click'), this.count.el);
    const close = el('button', 'sq bm-x');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.append(iconSpan(lineIcon('close', 16)));
    close.addEventListener('click', () => this.close());
    head.append(title, countWrap, close);
    const body = el('div', 'bm-body');
    // three columns: Economy | Military (two cards wide) + Tools | Defence + Special
    const colA = el('div', 'bm-col');
    const colB = el('div', 'bm-col wide');
    const colC = el('div', 'bm-col');
    body.append(colA, colB, colC);
    const colOf: Record<BuildTab, HTMLElement> = { economy: colA, military: colB, defence: colC, special: colC };
    for (const g of BUILD_TABS) {
      const sec = el('section', `bm-group bm-${g.id}`);
      sec.append(el('div', 'bm-gh', GROUP_LABEL[g.id]));
      const grid = el('div', 'bm-grid');
      for (const type of BUILDING_ORDER) if (BUILD_TAB_OF[type] === g.id) grid.append(this.buildingCard(type));
      if (g.id === 'military') {
        for (const u of BUYABLE_UNITS) grid.append(this.unitCard(u));
        grid.append(this.unitCard('tankDivision'));
      }
      sec.append(grid);
      colOf[g.id].append(sec);
    }
    // tools: how to upgrade many buildings at once
    const tools = el('section', 'bm-group bm-tools');
    tools.append(el('div', 'bm-gh', 'Tools'));
    const tg = el('div', 'bm-grid');
    tg.append(this.areaCard());
    tools.append(tg);
    colB.append(tools);
    // how the menu works, and what Pin on a card does
    const foot = el('div', 'bm-foot');
    foot.append(
      el('span', '', 'Click a card, then click your land to place it. x3 and x5 queue more levels with one click. Pin keeps a building on the quick bar.'),
    );
    this.el.append(head, body, foot);

    // keyboard: Esc closes, arrows move between cards; capture phase so the map's keys don't also fire
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.isOpen) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.close();
          return;
        }
        if (!this.el.contains(document.activeElement)) return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.moveFocus(e.key);
        }
      },
      { capture: true, signal: this.ac.signal },
    );
    window.addEventListener('resize', () => this.isOpen && this.fitHeight(), { signal: this.ac.signal });
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
  }

  get open(): boolean {
    return this.isOpen;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.show();
  }

  show(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    setVisible(this.el, true);
    this.el.classList.remove('slide');
    void this.el.offsetWidth;
    this.el.classList.add('slide');
    this.fitHeight();
    this.count.sync();
    const s = this.ctx.state();
    const me = this.ctx.me();
    if (s && me) this.update(s, me);
    // focus the first card you can use, so the keyboard works at once
    const first = this.cards.find((c) => !c.btn.classList.contains('locked') && !c.btn.classList.contains('hidden')) ?? this.cards[0];
    first?.btn.focus({ preventScroll: true });
  }

  /**
   * The room above the command bar, so the menu's header never leaves the screen (phones: the bar is three rows
   * tall). In the bar's own scale (the HUD scales with --ui); the stylesheet caps it as before on a big screen.
   */
  private fitHeight(): void {
    const host = this.el.parentElement;
    if (!host) return;
    const r = host.getBoundingClientRect();
    const k = host.offsetHeight > 0 && r.height > 0 ? r.height / host.offsetHeight : 1;
    this.el.style.setProperty('--bm-room', `${Math.max(200, Math.round((r.top - 20) / k))}px`);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    setVisible(this.el, false);
    (document.activeElement as HTMLElement | null)?.blur?.();
  }

  destroy(): void {
    this.ac.abort();
  }

  update(s: GameState, me: Player): void {
    if (!this.isOpen) return;
    for (const c of this.cards) c.update(s, me);
    this.count.sync();
  }

  private moveFocus(key: string): void {
    const vis = this.cards.map((c) => c.btn).filter((b) => !b.classList.contains('hidden'));
    const cur = vis.indexOf(document.activeElement as HTMLButtonElement);
    if (cur < 0) return;
    const a = vis[cur].getBoundingClientRect();
    let best: HTMLButtonElement | null = null;
    let bestD = Infinity;
    for (const b of vis) {
      if (b === vis[cur]) continue;
      const r = b.getBoundingClientRect();
      const dx = r.left + r.width / 2 - (a.left + a.width / 2);
      const dy = r.top + r.height / 2 - (a.top + a.height / 2);
      const fwd = key === 'ArrowRight' ? dx : key === 'ArrowLeft' ? -dx : key === 'ArrowDown' ? dy : -dy;
      const side = key === 'ArrowRight' || key === 'ArrowLeft' ? Math.abs(dy) : Math.abs(dx);
      if (fwd <= 4) continue;
      const d = fwd + side * 2.5;
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    best?.focus();
  }

  /**
   * One card: picture | name and its state tag (short of gold, pinned), the price in words with the build time at
   * the end, and one line (what it does, or why it can't be built yet).
   */
  private shell(test: string, icon: HTMLElement, name: string): { b: HTMLButtonElement; cost: HTMLElement; time: HTMLElement; line: HTMLElement; tag: HTMLElement } {
    const b = el('button', 'bm-card');
    b.type = 'button';
    b.dataset.test = test;
    const top = el('span', 'bm-c-top');
    const nm = el('span', 'bm-c-n', name);
    const tag = el('span', 'bm-c-tag');
    top.append(nm, tag);
    const price = el('span', 'bm-c-cost');
    const cost = el('span', 'bm-c-price');
    const time = el('span', 'bm-c-time');
    price.append(cost, time);
    const line = el('span', 'bm-c-l');
    const txt = el('span', 'bm-c-txt');
    txt.append(top, price, line);
    b.append(icon, txt);
    return { b, cost, time, line, tag };
  }

  /** The build time with the research panel's clock ("20 s"), or nothing. */
  private static setTime(e: HTMLElement, text: string): void {
    if (e.dataset.v === text) return;
    e.dataset.v = text;
    e.innerHTML = text ? `${lineIcon('clock', 12, 2)}<span>${text}</span>` : '';
  }

  private buildingCard(type: BuildingType): HTMLElement {
    const info = BUILDINGS[type];
    const { b, cost, time, line, tag } = this.shell(`bm-${type}`, catSpan(pixelGlyph(type, 28), 'econ', 'bm-c-ic'), info.name);
    b.addEventListener('click', () => {
      this.ctx.ui.contextMenu = null;
      this.ctx.ui.mode = { kind: 'build', building: type };
      this.hooks.picked(type);
      this.close();
    });
    // Pin / Unpin: a visible control on the card (right-click on the card does the same)
    const pin = el('button', 'bm-pin');
    pin.type = 'button';
    pin.dataset.test = `bm-pin-${type}`;
    const pinWord = el('span', 'bm-pin-l', 'Pin');
    pin.append(catSpan(pixelIcon('pin-s', 12), null, 'bm-pin-ic'), pinWord);
    const togglePin = (): void => {
      const on = this.hooks.picks.togglePin(type);
      this.ctx.toast(on ? `${info.name} pinned to the quick bar` : `${info.name} unpinned`, 'info');
      this.hooks.picked(type);
      setClass(b, 'pinned', on);
      showPin(on);
    };
    const showPin = (on: boolean): void => {
      setText(pinWord, on ? 'Unpin' : 'Pin');
      setClass(pin, 'on', on);
      pin.setAttribute('aria-pressed', String(on));
      pin.setAttribute('aria-label', on ? `Unpin ${info.name} from the quick bar` : `Pin ${info.name} to the quick bar`);
      setTip(pin, on ? 'On the quick bar for good: click to unpin' : 'Keep it on the quick bar next to Build');
    };
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePin();
    });
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      togglePin();
    });
    const wrap = el('div', 'bm-cardw');
    wrap.append(b, pin);
    this.cards.push({
      btn: b,
      update: (s, me) => {
        const allowed = buildingAllowed(s, type);
        setVisible(b, allowed);
        setVisible(wrap, allowed);
        if (!allowed) return;
        const c = buildingCost(s, me.id, type);
        setText(cost, `${formatCount(c.gold)} gold${c.iron ? ` + ${formatCount(c.iron)} iron` : ''}`);
        BuildMenu.setTime(time, fmtSeconds(buildSeconds(s, info.buildTime)));
        const why = lockReason(s, me, type);
        const tx = buildingTexts(mods(s).noNukes, type, info.description);
        // a building whose tech is far away is "locked"; one that is only unaffordable is still pickable (to aim)
        const locked = !!info.tech && !hasTech(me, info.tech);
        const short = !locked && why !== '';
        const pinned = this.hooks.picks.isPinned(type);
        setClass(b, 'locked', locked);
        setClass(b, 'short', short);
        setText(line, locked ? withoutKeys(why) : tx.short);
        setClass(line, 'why', locked);
        setClass(cost, 'bad', short);
        setClass(b, 'pinned', pinned);
        showPin(pinned);
        // the tag says what is missing (Pin / Unpin beside the card says whether it is on the quick bar)
        setText(tag, short ? shortText(me, c) || withoutKeys(why) : '');
        setClass(tag, 'bad', short);
        setClass(b, 'far', locked && !techClose(me, info.tech));
        setTip(b, buildingTip(s, me, type));
        b.setAttribute('aria-label', `${info.name}, ${formatCount(c.gold)} gold${c.iron ? ` and ${formatCount(c.iron)} iron` : ''}. ${locked ? why : short ? `${shortText(me, c)}. ${tx.short}` : tx.short}`);
      },
    });
    return wrap;
  }

  private unitCard(kind: MenuUnit): HTMLElement {
    const name = kind === 'tankDivision' ? 'Tank division' : UNITS[kind].name;
    // the unit's own map sprite in your colour (as on the unit card and in the Forces list); the line glyph where
    // there is no canvas
    const icon = el('span', `bm-c-ic unit pi-c pi-${kind === 'warship' ? 'navy' : kind === 'tankDivision' ? 'armor' : 'air'}`);
    const pic = el('canvas', 'bm-c-pic');
    pic.setAttribute('aria-hidden', 'true');
    icon.append(pic);
    let picKey = '';
    const paint = (me: Player) => {
      const k = me.color.join(',');
      if (k === picKey) return;
      picKey = k;
      const ok = paintPortrait(pic, kind, undefined, me.color, 48, 32);
      if (!ok) icon.innerHTML = kind === 'tankDivision' ? tankGlyph(26) : lineIcon(kind === 'warship' ? 'warship' : 'plane', 24);
    };
    const { b, cost, time, line, tag } = this.shell(`bm-${kind}`, icon, name);
    b.addEventListener('click', () => {
      const s = this.ctx.state();
      const me = this.ctx.me();
      if (!s || !me) return;
      if (kind === 'warship') {
        // UI-1's click mode (selection.ts): the next click picks the water tile, the valid area is shaded
        const why = enterWarshipSpawnMode(this.ctx.ui, s, me);
        if (why) return this.refuse(name, why);
        this.close();
        return;
      }
      if (kind === 'tankDivision') {
        const why = enterTankDivisionBuildMode(this.ctx.ui, s, me);
        if (why) return this.refuse(name, why);
        this.close();
        return;
      }
      const why = buildUnit(s, me, (a) => this.ctx.dispatch(a), kind, { x: this.ctx.camera.x, y: this.ctx.camera.y });
      if (why) return this.refuse(name, why);
      this.ctx.toast(`${name} ready at your Airfield. ${kind === 'bomber' ? `Click ${STRIKES.bomb.label} in the bottom bar to send it on a bombing run.` : 'It guards the sky around the Airfield.'}`, 'good');
      this.ctx.refreshSoon();
    });
    this.cards.push({
      btn: b,
      update: (s, me) => {
        paint(me);
        setText(tag, '');
        if (kind === 'tankDivision') {
          const st = tankDivisionStatus(s, me);
          setVisible(b, st.allowed);
          setText(cost, tankPriceText(s, me.id));
          BuildMenu.setTime(time, fmtSeconds(tankBuildSeconds(s)));
          setClass(b, 'locked', st.locked);
          setClass(b, 'short', !st.locked && !st.ok);
          setText(line, st.ok ? 'Breakthroughs on land; click a Factory' : withoutKeys(st.line));
          setClass(line, 'why', !st.ok);
          setTip(b, `Tank division  ${tankPriceText(s, me.id)}\nA commandable armored division: click your land to drive there fast (rail moves), or enemy land near your border to launch a fast spearhead.\n${st.line}`);
          return;
        }
        const st = unitBuildStatus(s, me, kind, { x: this.ctx.camera.x, y: this.ctx.camera.y });
        setVisible(b, st.allowed);
        setText(cost, priceText(kind, s, me.id).replace(/, /g, ' + '));
        BuildMenu.setTime(time, '');
        setClass(b, 'locked', st.locked);
        setClass(b, 'short', !st.locked && !st.ok);
        const t = UNIT_TEXT[kind];
        setText(line, st.ok ? (kind === 'warship' ? 'Click the water where it appears' : t.what.split('.')[0]) : withoutKeys(st.line));
        setClass(line, 'why', !st.ok);
        setTip(b, `${t.name}  ${priceText(kind, s, me.id)}\n${t.what}\nCounter: ${t.counter}\n${st.line}`);
      },
    });
    return b;
  }

  private areaCard(): HTMLElement {
    const { b, cost, line } = this.shell('bm-upgrade-sel', catSpan(pixelIcon('upgrade', 16), 'econ', 'bm-c-ic tool'), 'Upgrade many');
    setText(cost, 'Click, then drag a box on the map');
    setText(line, 'Selects your buildings in it; then Upgrade x1, x3 or x5 for all of them');
    b.addEventListener('click', () => {
      // the next drag on the map draws the box (mouse or finger); the chip at the top says so and has Cancel
      this.close();
      this.ctx.ui.selection = [];
      this.ctx.ui.mode = { kind: 'boxSelect' };
    });
    setTip(b, 'Upgrade many buildings: click this, then drag a box on the map. Your buildings inside are selected (filter them by type); the bar then orders Upgrade x1 / x3 / x5 for all of them, cheapest first, as far as your gold and iron go. Each level still takes its build time.');
    this.cards.push({ btn: b, update: () => {} });
    return b;
  }

  private refuse(name: string, why: string): void {
    this.ctx.toast(`${name}: ${why}`, 'info');
    this.ctx.sound('uiError');
  }
}

// ------------------------------------------------------------------------------------------------ previews (cached)

/** Per-viewer caches so the previews don't recompute every frame. */
export class BulkPreviewCache {
  private bk = '';
  private bv: BuildManyPreview | null = null;
  build(s: GameState, pid: number, b: BuildingType, tile: number, n: number): BuildManyPreview {
    const k = `${b}|${tile}|${n}|${Math.floor(s.tick / 3)}|${s.buildingsVersion}`;
    if (k !== this.bk || !this.bv) {
      this.bk = k;
      this.bv = buildManyPreview(s, pid, b, tile, n);
    }
    return this.bv;
  }
}
/** Shared by the tooltip and the overlay. */
export const bulkPreviews = new BulkPreviewCache();
