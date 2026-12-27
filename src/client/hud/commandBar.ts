// Bottom command bar: the only control surface on the default screen, kept slim.
//   TROOPS  one big readout (home troops / cap, growth trend) over a thin bar with the growth-peak marker
//   ATTACK  the share of troops each attack sends: -/+ steppers around a big value, a thin slider ([ and ])
//   GOLD    gold and its rate; iron, oil and science sit behind one small resources chip that opens on hover
//   GOLD    also a small "Spend" button: mercenaries, funding an ally, war bonds (hud/spendPanel.ts)
//   BUILD   a "Build" button (Tab) opening the build menu, a quick bar of six buildings (pinned / most used) and the
//           x1 / x3 / x5 count (hud/quickBar.ts, hud/buildMenu.ts); warships, aircraft and tank divisions are in the
//           menu's Military group
//   STRIKES a compact icon row next to the build buttons, only while a strike is ready, reloading or aimed
//           (hud/strikeBar.ts; locked ones live in the Forces drawer with how to unlock them)
import { researchRule } from '../../sim/rules';
import { buildingCost, countBuildings } from '../../sim/buildings';
import { BUILDINGS, TECHS } from '../../sim/config';
import { armyTotal, growthPeak } from '../../sim/economy';
import { hasTech } from '../../sim/tech';
import { onOrder, techComing, techFirst } from './procure';
import { depositCount } from '../../sim/territory';
import type { BuildingType, GameState, Player, TechId } from '../../sim/types';
import { formatCount } from '../render/common';
import { troopsToSend, troopSum } from '../input';
import { addKeyLabel, el, flash, fmtRate, setClass, setText, setTip, setVisible, slider, syncSlider, type HudCtx } from './dom';
import { iconSpan, lineIcon } from './glyph';
import { catSpan, pixelIcon } from './pixelIcons';
import { fitBarRows } from './barSizes';
import { StrikeBar } from './strikeBar';
import { QuickBar } from './quickBar';
import { SpendPanel } from './spendPanel';

/** A tech is "close" when it is researched, being researched or on order, or all its prerequisites are done. */
export function techNear(p: Player, t: TechId | null): boolean {
  if (!t) return true;
  return techComing(p, t) || TECHS[t].requires.every((r) => hasTech(p, r));
}

export function buildReason(state: GameState, me: Player, type: BuildingType): string {
  const info = BUILDINGS[type];
  if (info.tech && !hasTech(me, info.tech)) return onOrder(me, info.tech) ? `${TECHS[info.tech].name} is on order (Arsenal)` : techFirst(info.tech);
  const c = buildingCost(state, me.id, type);
  if (me.gold < c.gold) return `Needs ${formatCount(c.gold)} gold (you have ${formatCount(me.gold)})`;
  if (me.iron < c.iron) return `Needs ${formatCount(c.iron)} iron: build a Mine on iron`;
  if (type === 'mine' && depositCount(state, me.id, 1) === 0) return 'Take land with iron first (grey rocks on the map)';
  if (type === 'oilWell' && depositCount(state, me.id, 2) === 0) return 'Take land with oil first (black drops on the map)';
  return '';
}

export class CommandBar {
  readonly el: HTMLElement;
  /** BUILD: the Build button, the quick bar, the count selector; owns the build menu and the building selection bar */
  readonly quick: QuickBar;
  /** GOLD: the Spend button and its panel */
  readonly spend: SpendPanel;
  private upd: ((s: GameState, me: Player) => void)[] = [];
  private lastTroops = -1;
  private lastGold = -1;
  private revealed = { iron: false, oil: false, science: false };
  /** STRIKES: barrage, bombing run, paratroopers, rocket, atom bomb (only the ones ready, reloading or aimed) */
  readonly strikes: StrikeBar;

  constructor(private ctx: HudCtx) {
    this.el = el('div', 'cmdbar');
    this.el.dataset.test = 'command-bar';
    this.strikes = new StrikeBar(ctx);
    this.quick = new QuickBar(ctx);
    this.spend = new SpendPanel(ctx);
    const build = this.quick.el;
    build.append(this.strikes.el);
    this.el.append(this.troops(), this.attack(), this.gold(), build, this.quick.menu.el, this.quick.sel.el, this.spend.el);
  }

  /** ~5 Hz refresh. */
  update(s: GameState, me: Player): void {
    for (const f of this.upd) f(s, me);
    this.strikes.update(s, me);
    this.quick.update(s, me);
    this.spend.update(s, me);
    fitBarRows(this.el, this.strikes.el);
    this.strikes.fit();
  }

  /** Every frame: selection highlight follows the build mode. */
  fast(): void {
    this.strikes.fast();
    this.quick.fast();
  }

  /** Closes the build menu or the spend panel; true if one was open (Esc). */
  closePopups(): boolean {
    if (this.strikes.trayShown) {
      this.strikes.setTray(false);
      return true;
    }
    if (this.quick.menu.open) {
      this.quick.menu.close();
      return true;
    }
    if (this.spend.open) {
      this.spend.close();
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------------------------------ troops

  private troops(): HTMLElement {
    const box = el('section', 'cb-sec cb-troops');
    box.dataset.test = 'troops';
    const head = el('div', 'cb-head');
    const trend = el('span', 'cb-trend');
    head.append(el('span', 'cb-lab', 'Troops'), trend);
    const read = el('div', 'cb-read');
    const big = el('span', 'cb-big');
    const cap = el('span', 'cb-cap');
    read.append(big, cap);
    const bar = el('div', 'tbar');
    const home = el('span', 'tbar-home');
    const away = el('span', 'tbar-away');
    const peak = el('span', 'tbar-peak');
    bar.append(home, away, peak);
    box.append(head, read, bar);
    box.addEventListener('click', () => this.ctx.openDrawer('army', true));
    box.classList.add('clickable');
    this.upd.push((s, me) => {
      const t = armyTotal(me.troops);
      let out = 0;
      for (const a of s.attacks) if (a.attacker === me.id) out += armyTotal(a.troops);
      const capv = Math.max(1, me.maxPop);
      setText(big, formatCount(t));
      setText(cap, `/ ${formatCount(me.maxPop)}`);
      const g = me.income.pop;
      trend.replaceChildren(iconSpan(lineIcon(g >= 0 ? 'up' : 'down', 11, 2.2), 'ico'), el('span', '', `${fmtRate(g)}/s`));
      trend.className = 'cb-trend ' + (g > 0.5 ? 'good' : g < -0.5 ? 'bad' : 'flat');
      const f = Math.min(1, t / capv);
      home.style.width = `${(f * 100).toFixed(1)}%`;
      away.style.left = `${(f * 100).toFixed(1)}%`;
      away.style.width = `${(Math.min(1 - f, out / capv) * 100).toFixed(1)}%`;
      const pk = growthPeak(capv) / capv;
      peak.style.left = `${(pk * 100).toFixed(1)}%`;
      // the bar says when to spend: near the peak = good, a full bar = wasted growth
      bar.className = 'tbar ' + (f > 0.85 ? 'full' : f > pk + 0.15 ? 'high' : f < 0.12 ? 'low' : 'ok');
      setTip(
        box,
        `Troops at home ${formatCount(t)} of ${formatCount(me.maxPop)}` +
          (out > 0 ? `, ${formatCount(out)} attacking` : '') +
          `.\nThey regrow fastest at the marker (about ${Math.round(pk * 100)}% of the cap); a full bar barely grows, so keep spending.` +
          `\nMore land, Cities and Farms raise the cap. Click for your army.`,
      );
      if (this.lastTroops >= 0 && Math.abs(t - this.lastTroops) > Math.max(400, this.lastTroops * 0.1)) flash(big, t > this.lastTroops ? 'flash-up' : 'flash-down');
      this.lastTroops = t;
    });
    return box;
  }

  // ------------------------------------------------------------------------------------------ attack share

  private attack(): HTMLElement {
    const ui = this.ctx.ui;
    const box = el('section', 'cb-sec cb-attack');
    const head = el('div', 'cb-head');
    const sub = el('span', 'cb-sub');
    head.append(el('span', 'cb-lab', 'Attack'), sub);
    const row = el('div', 'cb-step');
    const set = (v: number) => {
      ui.attackShare = Math.max(0.05, Math.min(1, Math.round(v * 20) / 20));
      this.ctx.refreshSoon();
    };
    const minus = el('button', 'stepper');
    minus.type = 'button';
    minus.append(iconSpan(lineIcon('minus', 14, 2.2)));
    minus.setAttribute('aria-label', 'Send less ([)');
    addKeyLabel(minus, '[');
    minus.addEventListener('click', () => set(ui.attackShare - 0.05));
    const plus = el('button', 'stepper');
    plus.type = 'button';
    plus.append(iconSpan(lineIcon('plus', 14, 2.2)));
    plus.setAttribute('aria-label', 'Send more (])');
    addKeyLabel(plus, ']');
    plus.addEventListener('click', () => set(ui.attackShare + 0.05));
    const val = el('span', 'cb-big cb-share');
    val.dataset.test = 'attack-value';
    row.append(minus, val, plus);
    const range = slider(5, 100, 5, 'wr-range cb-slider');
    range.dataset.test = 'attack-share';
    range.setAttribute('aria-label', 'Share of troops sent per attack');
    range.addEventListener('input', () => {
      ui.attackShare = Number(range.value) / 100;
      setText(val, `${range.value}%`);
    });
    box.append(head, row, range);
    setTip(box, 'Attack: the share of your troops each click sends. Drag the bar or press minus and plus.\nSending more than the defender has at home loses fewer troops per tile.');
    let last = -1;
    this.upd.push((_s, me) => {
      const v = Math.round(ui.attackShare * 100);
      syncSlider(range, v);
      setText(val, `${v}%`);
      if (last >= 0 && v !== last) flash(val, 'flash-key');
      last = v;
      setText(sub, `${formatCount(troopSum(troopsToSend(me, ui)))} troops`);
    });
    return box;
  }

  // ------------------------------------------------------------------------------------------ gold + resources chip

  private gold(): HTMLElement {
    const box = el('section', 'cb-sec cb-gold');
    const head = el('div', 'cb-head');
    const rate = el('span', 'cb-rate');
    head.append(el('span', 'cb-lab', 'Gold'), rate);
    const read = el('div', 'cb-read');
    const big = el('span', 'cb-big gold');
    read.append(big);
    // iron / oil / science: each icon with its amount in sight (Pixel Clean: nothing only on hover); the chip still
    // opens the little list with what each one is for on hover or focus
    const res = el('button', 'res hidden');
    res.type = 'button';
    res.dataset.test = 'resources';
    res.setAttribute('aria-label', 'Iron, oil and science');
    const icons = el('span', 'res-ics');
    const pop = el('span', 'res-pop');
    pop.setAttribute('role', 'tooltip');
    res.append(icons, pop);
    res.addEventListener('click', (e) => {
      e.stopPropagation();
      this.ctx.openDrawer('research', true);
    });
    const chip = (name: 'iron' | 'oil' | 'science', tip: string) => {
      const ic = el('span', `res-i r-${name}`);
      const n = el('span', 'res-n');
      // pixel icon in its colour family: iron and oil are economy, science is research
      const cat = name === 'science' ? 'science' : 'econ';
      ic.append(catSpan(pixelIcon(name, 12), cat), n);
      icons.append(ic);
      const c = el('span', 'chip');
      c.dataset.test = `chip-${name}`;
      const v = el('span', 'chip-v');
      const t = el('span', 'chip-t', tip);
      c.append(catSpan(pixelIcon(name, 12), cat), v, t);
      pop.append(c);
      return { ic, c, v, n };
    };
    const iron = chip('iron', 'iron: armor, artillery, military buildings');
    const oil = chip('oil', 'oil: armor and aircraft');
    const sci = chip('science', 'science: research (click)');
    read.append(res, this.spend.button);
    box.append(head, read);
    setTip(big, 'Gold: a base income plus land and cities; Markets add more. Buildings and research cost gold.');
    this.upd.push((s, me) => {
      const g = Math.floor(me.gold);
      setText(big, formatCount(g));
      setText(rate, `${fmtRate(me.income.gold)}/s`);
      if (this.lastGold >= 0 && g - this.lastGold > Math.max(150, this.lastGold * 0.2)) flash(big, 'flash-up');
      this.lastGold = g;
      // iron / oil appear once you can get some; science once research matters (a minute in, or a lab)
      if (!this.revealed.iron && (me.iron > 0 || me.income.iron > 0 || depositCount(s, me.id, 1) > 0)) this.revealed.iron = true;
      if (!this.revealed.oil && (me.oil > 0 || me.income.oil > 0 || depositCount(s, me.id, 2) > 0)) this.revealed.oil = true;
      if (!this.revealed.science && (me.researching || me.techs.length > 0 || countBuildings(s, me.id, 'lab', true) > 0 || me.science >= 60)) this.revealed.science = true;
      const showSci = this.revealed.science && researchRule(s) === null;
      setVisible(iron.ic, this.revealed.iron);
      setVisible(iron.c, this.revealed.iron);
      setVisible(oil.ic, this.revealed.oil);
      setVisible(oil.c, this.revealed.oil);
      setVisible(sci.ic, showSci);
      setVisible(sci.c, showSci);
      setVisible(res, this.revealed.iron || this.revealed.oil || showSci);
      setText(iron.v, formatCount(me.iron));
      setText(oil.v, formatCount(me.oil));
      setText(sci.v, me.researching ? `${Math.round((me.researchProgress / TECHS[me.researching].science) * 100)}%` : formatCount(me.science));
      setText(iron.n, formatCount(me.iron));
      setText(oil.n, formatCount(me.oil));
      setText(sci.n, formatCount(me.science));
      // a resource that runs dry gets a red icon even while the list is closed
      setClass(oil.ic, 'low', this.revealed.oil && me.oil < 1 && me.troops.armor > 0);
    });
    return box;
  }
}
