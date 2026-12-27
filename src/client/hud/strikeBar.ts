// STRIKES: a compact icon row at the end of the command bar's build area (barrage, bombing run, paratroopers,
// rocket, atom bomb). Only strikes you can use show up; each is a picture with its state at a glance (name, hotkey
// and what it does are in the tooltip):
//   ready     full colour, brass edge (a stored count where it has one: bombers, loaded silo slots)
//   cooling   dimmed picture, a ring filling up and the seconds left
//   blocked   ready but missing gold, infantry ...: hover or click says what is missing
// Bombing run, rocket and atom bomb carry their salvo size (x3 / x5 / All, bottom left; right-click cycles it,
// hud/salvoPicker.ts).
// Fit: the bar never grows past the screen. The buttons (and the rest of the bar) shrink in two steps (data-fit 1 and 2
// on the command bar, styles.css); if the smallest size still does not fit, the last strikes move into a "More"
// button's tray (icon, the word More, a count of what is inside). The tray holds the very same buttons, opens by click
// or tap, and closes on a click outside or when a strike is picked (hud/strikeFit.ts does the arithmetic).
// Locked strikes stay out of the bar (the Forces drawer, Y, lists them with how to unlock each); the hotkeys still
// say why not. Strikes the game's modifiers switch off are hidden for good.
import type { GameState, Player } from '../../sim/types';
import { iconDataUrl } from '../icons';
import { catSpan, pixelIcon, pixelStrike } from './pixelIcons';
import { fitStrikes, sharedRowRoom, type FitLevel } from './strikeFit';
import { aimMastery, MASTERY, MASTERY_ORDER, masteryAiming, masteryStatus, type MasteryId, type MasteryStatus } from '../masteryStrikes';
import type { IconId } from '../icons';
import { aimStrike, allStrikes, salvoKindOf, salvoOf, STRIKE_ORDER, STRIKES, strikeOfMode, strikesRevealed, type StrikeId, type StrikeStatus } from '../strikes';
import { salvoLabel } from '../salvoPrefs';
import { cycleSalvo, salvoTip } from './salvoPicker';
import { addKeyLabel, el, flash, setClass, setText, setTip, setVisible, type HudCtx } from './dom';

/** How many shrink sizes the bar has (data-fit 0 = normal; styles.css). */
const FIT_LEVELS = 3;
/** A screen this short (px, a phone held sideways) has no height for a third row on the command bar. */
const SHORT_HEIGHT = 500;
/** Kept free (px) beside the quick bar: the widths are measured rounded, the row wraps on their real sum. */
const ROUNDING = 6;

interface Btn {
  root: HTMLButtonElement;
  ring: HTMLElement;
  label: HTMLElement;
  count: HTMLElement;
  /** salvo size badge (bomb, rocket, atom bomb) */
  size: HTMLElement;
  last: StrikeStatus | null;
  /** biggest cooldown seen since it last was ready (for a ring when the full reload time is not known) */
  peak: number;
}

export class StrikeBar {
  readonly el: HTMLElement;
  private btns = new Map<StrikeId, Btn>();
  private mbtns = new Map<MasteryId, Btn>();
  private revealed = false;
  private status = new Map<StrikeId, StrikeStatus>();
  /** strikes that turned ready since the last call to takeNewlyReady() */
  private fresh: StrikeId[] = [];
  /** every button in bar order (strikes, then masteries) */
  private order: Btn[] = [];
  private more!: HTMLButtonElement;
  private moreN!: HTMLElement;
  private tray!: HTMLElement;
  /** buttons currently in the tray */
  private inTray: Btn[] = [];
  private fitKey = '';
  private level = 0;
  private trayOpen = false;

  constructor(private ctx: HudCtx) {
    this.el = el('div', 'skbar hidden');
    this.el.dataset.test = 'strikes';
    this.el.setAttribute('role', 'group');
    this.el.setAttribute('aria-label', 'Strikes');
    const row = this.el;
    for (const id of STRIKE_ORDER) {
      const info = STRIKES[id];
      const btn = makeBtn(`strike-${id}`, info.name, info.label, info.icon, info.key);
      btn.root.addEventListener('click', () => {
        // keep the keyboard on the map (Space pauses, letters aim) instead of on this button
        btn.root.blur();
        this.aim(id);
      });
      const kind = salvoKindOf(id);
      if (kind) {
        // right-click: the next salvo size (x1 -> x3 -> x5 -> All)
        btn.root.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          const n = cycleSalvo(this.ctx.ui, kind);
          this.ctx.toast(`${info.name}: ${salvoTip(kind, n)}`, 'info');
          this.ctx.refreshSoon();
        });
      }
      row.append(btn.root);
      this.order.push(btn);
      this.btns.set(id, btn);
    }
    // the mastery strikes (Air, Naval, Armor Mastery): buttons too, never only a card
    for (const id of MASTERY_ORDER) {
      const info = MASTERY[id];
      const btn = makeBtn(`strike-${id}`, info.name, info.label, info.icon, '', info.art);
      btn.root.addEventListener('click', () => {
        btn.root.blur();
        this.aimMastery(id);
      });
      row.append(btn.root);
      this.order.push(btn);
      this.mbtns.set(id, btn);
    }
    this.buildMore();
  }

  // ------------------------------------------------------------------------------------------ More tray

  private buildMore(): void {
    const more = el('button', 'sk sk-more hidden');
    more.type = 'button';
    more.dataset.test = 'strike-more';
    more.setAttribute('aria-label', 'More strikes');
    more.setAttribute('aria-haspopup', 'true');
    more.setAttribute('aria-expanded', 'false');
    const ic = el('span', 'ico sk-ic pi-c pi-strike');
    ic.innerHTML = pixelIcon('more', 22);
    this.moreN = el('span', 'sk-n');
    more.append(ic, el('span', 'sk-w', 'More'), this.moreN);
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setTray(!this.trayOpen);
    });
    this.tray = el('div', 'sk-tray hidden');
    this.tray.dataset.test = 'strikes-more';
    this.tray.setAttribute('role', 'group');
    this.tray.setAttribute('aria-label', 'More strikes');
    // picking a strike closes the tray (its own click handler already started the aiming)
    this.tray.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.sk')) this.setTray(false);
    });
    this.more = more;
    this.el.append(more, this.tray);
  }

  /** True while the More tray is open. */
  get trayShown(): boolean {
    return this.trayOpen;
  }

  /** Opens or closes the More tray; a click anywhere outside it closes it. */
  setTray(open: boolean): void {
    if (open && !this.inTray.length) open = false;
    if (open === this.trayOpen) return;
    this.trayOpen = open;
    setVisible(this.tray, open);
    this.more.setAttribute('aria-expanded', String(open));
    setClass(this.more, 'open', open);
    if (open) document.addEventListener('pointerdown', this.outside, true);
    else document.removeEventListener('pointerdown', this.outside, true);
  }

  private outside = (e: Event): void => {
    const t = e.target as Node | null;
    if (t && (this.tray.contains(t) || this.more.contains(t))) return;
    this.setTray(false);
  };

  /**
   * Fits the visible strike buttons into the bar: shrink first, then the last ones into the More tray. Measures the
   * real layout at each shrink size, so it runs only when something changed (the buttons shown, the screen, the room
   * the rest of the bar leaves). ~5 Hz from update().
   */
  fit(): void {
    const cmd = this.el.closest<HTMLElement>('.cmdbar');
    if (!cmd || !this.el.getClientRects().length) return;
    const vis = this.order.filter((b) => !b.root.classList.contains('hidden'));
    const phone = typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches;
    const host = cmd.parentElement;
    const scale = host && host.offsetWidth ? host.getBoundingClientRect().width / host.offsetWidth : 1;
    const maxW = (window.innerWidth - 24) / (scale || 1);
    // a bar in two rows above phone width: the strikes share the build row (hud/barSizes.ts)
    const rows = !phone && cmd.dataset.rows === '2';
    const mode = phone ? 'p' : rows ? 't' : 'd';
    const key = `${vis.map((b) => b.root.dataset.test).join(',')}|${mode}|${window.innerWidth}x${window.innerHeight}|${scale.toFixed(2)}|${this.level}|${this.restWidth(cmd, rows)}`;
    if (key === this.fitKey) return;

    const gap = parseFloat(getComputedStyle(this.el).columnGap) || 0;
    this.place(vis, vis.length, false); // everything on the bar, More out of the way, to measure
    const levels: FitLevel[] = [];
    const short = window.innerHeight <= SHORT_HEIGHT;
    for (let l = 0; l < FIT_LEVELS; l++) {
      cmd.dataset.fit = String(l);
      const widths = vis.map((b) => b.root.offsetWidth);
      const content = widths.reduce((a, w) => a + w, 0) + gap * Math.max(0, vis.length - 1);
      setVisible(this.more, true);
      setText(this.moreN, String(vis.length));
      const more = this.more.offsetWidth;
      setVisible(this.more, false);
      let avail: number;
      if (phone) {
        // the strikes have a row of their own: its inner width
        const cs = getComputedStyle(this.el);
        avail = this.el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      } else if (rows) {
        // a short screen has no height for a third row: the strikes stay beside the quick bar, in More if need be,
        // and only wrap when not even More fits there
        const room = this.roomInRow();
        avail = sharedRowRoom(room.beside - ROUNDING, room.row, more, short, l === FIT_LEVELS - 1);
      }
      else avail = maxW - cmd.offsetWidth + content; // what the rest of the bar leaves at this size
      levels.push({ widths, avail, more });
    }
    const r = fitStrikes(levels, gap);
    let shown = r.shown;
    cmd.dataset.fit = String(r.level);
    this.level = r.level;
    this.place(vis, shown);
    // safety net: the real bar must not pass the screen (a font or a rounding the measure missed)
    if (!phone && !rows) while (shown > 0 && cmd.offsetWidth > maxW + 0.5) this.place(vis, --shown);
    this.fitKey = `${vis.map((b) => b.root.dataset.test).join(',')}|${mode}|${window.innerWidth}x${window.innerHeight}|${scale.toFixed(2)}|${this.level}|${this.restWidth(cmd, rows)}`;
  }

  /** The room the rest of the bar takes, for the fit key: in two rows the bar's own width stays put, so the parts
   *  sharing the strikes' row are counted (a new quick bar button must refit the strikes). */
  private restWidth(cmd: HTMLElement, rows: boolean): number {
    if (!rows) return cmd.offsetWidth - this.el.offsetWidth;
    const room = this.roomInRow();
    return Math.round(room.row - room.beside);
  }

  /** Two-row bar: what the build row leaves beside the quick bar, and what a whole row holds. */
  private roomInRow(): { beside: number; row: number } {
    const row = this.el.parentElement!;
    const sides = (e: Element): number => {
      const cs = getComputedStyle(e);
      return (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    };
    const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
    const whole = row.clientWidth - sides(row);
    let used = sides(this.el);
    for (const c of row.children) {
      const w = c === this.el ? 0 : (c as HTMLElement).offsetWidth;
      if (w) used += w + gap;
    }
    return { beside: whole - used, row: whole - sides(this.el) };
  }

  /** The first `shown` buttons in the row, the rest in the tray; More (with the count) only when the tray has any. */
  private place(vis: Btn[], shown: number, settle = true): void {
    this.inTray = vis.slice(shown);
    for (const b of this.order) {
      const i = vis.indexOf(b);
      if (i >= 0 && i >= shown) {
        if (b.root.parentElement !== this.tray) this.tray.append(b.root);
      } else if (b.root.parentElement !== this.el) this.el.insertBefore(b.root, this.more);
    }
    // keep the row's order (a button that came back from the tray goes to its place)
    for (const b of this.order) if (b.root.parentElement === this.el) this.el.insertBefore(b.root, this.more);
    const n = this.inTray.length;
    setVisible(this.more, n > 0);
    setText(this.moreN, n > 0 ? String(n) : '');
    for (const b of this.inTray) this.tray.append(b.root); // tray order = bar order
    if (!n && settle) this.setTray(false);
    setTip(
      this.more,
      n ? `More strikes (${n}): ${this.inTray.map((b) => b.root.getAttribute('aria-label')).join(', ')}.\nClick to open; pick one to aim it.` : '',
    );
  }

  /** A click on a mastery button: aim when ready, else say why not (one line). */
  private aimMastery(id: MasteryId): void {
    const s = this.ctx.state();
    const me = this.ctx.me();
    if (!s || !me || s.phase !== 'playing') return;
    const why = aimMastery(s, me, this.ctx.ui, id);
    if (!why && id === 'counter') this.ctx.act({ type: 'counteroffensive' }); // no aiming (sim/counter.ts)
    if (why) {
      this.ctx.toast(`${MASTERY[id].name}: ${why}`, 'info');
      this.ctx.sound('uiError');
    }
    this.ctx.refreshSoon();
  }

  /** Status of a strike as last computed (null before the first update). */
  statusOf(id: StrikeId): StrikeStatus | null {
    return this.status.get(id) ?? null;
  }

  /** Strikes that became ready since the last call (for the advisor's first-use hints). */
  takeNewlyReady(): StrikeId[] {
    const f = this.fresh;
    this.fresh = [];
    return f;
  }

  /** A click or hotkey: aim when ready, else say why not (one line) and play the error sound. */
  aim(id: StrikeId): void {
    const s = this.ctx.state();
    const me = this.ctx.me();
    if (!s || !me || s.phase !== 'playing') return;
    const why = aimStrike(s, me, this.ctx.ui, id);
    if (why) {
      this.ctx.toast(`${STRIKES[id].name}: ${why}`, 'info');
      this.ctx.sound('uiError');
    }
    this.ctx.refreshSoon();
  }

  /** Every frame: the button of the strike being aimed is lit. */
  fast(): void {
    const cur = strikeOfMode(this.ctx.ui.mode);
    for (const [id, b] of this.btns) setClass(b.root, 'on', id === cur);
    for (const [id, b] of this.mbtns) setClass(b.root, 'on', masteryAiming(this.ctx.ui, id));
    // a strike being aimed from the tray lights the More button too, so the aiming is never hidden
    setClass(this.more, 'on', this.inTray.some((b) => b.root.classList.contains('on')));
  }

  /** ~5 Hz. */
  update(s: GameState, me: Player): void {
    const list = allStrikes(s, me);
    if (!this.revealed && strikesRevealed(s, list)) this.revealed = true;
    const cur = strikeOfMode(this.ctx.ui.mode);
    const shown = (st: StrikeStatus) => st.allowed && (st.state !== 'locked' || st.id === cur);
    const masteries = MASTERY_ORDER.map((id) => masteryStatus(s, me, id));
    setVisible(this.el, (this.revealed && list.some(shown)) || masteries.some((m) => m.show));
    for (const st of list) {
      this.status.set(st.id, st);
      const b = this.btns.get(st.id)!;
      const info = STRIKES[st.id];
      setVisible(b.root, shown(st));
      if (!st.allowed) continue;
      const was = b.last?.state;
      if (st.state === 'ready' && was && was !== 'ready') {
        flash(b.root, 'sk-flash');
        this.fresh.push(st.id);
      } else if (st.state === 'ready' && !was && this.revealed) this.fresh.push(st.id);
      b.last = st;
      for (const k of ['ready', 'cooldown', 'locked', 'blocked'] as const) setClass(b.root, k, st.state === k);
      if (st.state === 'cooldown') {
        b.peak = Math.max(b.peak, st.left);
        const total = st.total > 0 ? st.total : b.peak;
        const p = total > 0 ? Math.max(0, Math.min(1, 1 - st.left / total)) : 0;
        b.ring.style.setProperty('--p', p.toFixed(3));
        setText(b.label, `${Math.max(1, Math.ceil(st.left))} s`);
      } else {
        b.peak = 0;
        setText(b.label, '');
      }
      setText(b.count, st.count > 0 && st.state !== 'locked' ? String(st.count) : '');
      const kind = salvoKindOf(st.id);
      const size = kind ? salvoOf(this.ctx.ui, kind) : 1;
      setText(b.size, kind && size !== 1 ? salvoLabel(size) : '');
      const head = st.state === 'ready' ? 'Ready' : st.state === 'cooldown' ? 'Reloading' : st.state === 'locked' ? 'Locked' : 'Not now';
      const salvo = kind ? `\nSalvo ${salvoTip(kind, size)}. Change it at the top while you aim; with Area on, you mark a circle and the salvo spreads over the best targets in it.` : '';
      setTip(b.root, `${info.name}\n${head}: ${st.line}${salvo}\n${info.what}\n${info.counter}`);
    }
    for (const m of masteries) this.paintMastery(m);
  }

  private paintMastery(m: MasteryStatus): void {
    const b = this.mbtns.get(m.id)!;
    const info = MASTERY[m.id];
    setVisible(b.root, m.show);
    if (!m.show) return;
    for (const k of ['ready', 'cooldown', 'blocked'] as const) setClass(b.root, k, m.state === k);
    setClass(b.root, 'locked', false);
    if (m.state === 'cooldown') {
      b.peak = Math.max(b.peak, m.left);
      const total = m.total > 0 ? m.total : b.peak;
      b.ring.style.setProperty('--p', (total > 0 ? Math.max(0, Math.min(1, 1 - m.left / total)) : 0).toFixed(3));
      setText(b.label, `${Math.max(1, Math.ceil(m.left))} s`);
    } else {
      b.peak = 0;
      setText(b.label, '');
    }
    setText(b.count, m.count > 0 && m.state === 'ready' ? String(m.count) : '');
    setText(b.size, '');
    const head = m.state === 'ready' ? 'Ready' : m.state === 'cooldown' ? 'Recharging' : 'Not now';
    setTip(b.root, `${info.name}\n${head}: ${m.line}\n${info.what}\n${info.counter}`);
  }
}

/** One bottom-bar strike button: ring, picture, plain word, cooldown seconds, stored count and salvo size. */
function makeBtn(test: string, name: string, word: string, icon: IconId, key = '', pic: string = icon): Btn {
  const root = el('button', 'sk locked');
  root.type = 'button';
  root.dataset.test = test;
  root.setAttribute('aria-label', name);
  const ring = el('span', 'sk-ring');
  // a pixel picture in the strikes colour; the painted icon only where there is no canvas to trace it
  const art = pixelStrike(pic, 26);
  let img: HTMLElement;
  if (art) img = catSpan(art, 'strike', 'sk-ic');
  else {
    const im = el('img', 'sk-ic');
    im.alt = '';
    im.width = 26;
    im.height = 26;
    im.draggable = false;
    try {
      im.src = iconDataUrl(icon, 26);
    } catch {
      /* no canvas (tests): the label still names it */
    }
    img = im;
  }
  const label = el('span', 'sk-l');
  const count = el('span', 'sk-n');
  const size = el('span', 'sk-x');
  // Pixel Clean: a plain word under the icon (the cooldown seconds show in its place while reloading)
  root.append(ring, img, el('span', 'sk-w', word), label, count, size);
  if (key) addKeyLabel(root, key);
  return { root, ring, label, count, size, last: null, peak: 0 };
}
