// The Area mode bar in the aiming chip (second row): says what to do while marking the circle, then shows the plan
// ("6 strikes, 1,200 gold, 90 oil") with Confirm and Cancel. Confirm sends one bomb / launchMissile action per target
// tile (areaStrike.areaActions); a salvo of atom bombs asks first. Also keeps the plan fresh and drops the circle when
// the aim ends.
import { areaActions, areaActive, areaCostText, areaKindOf, areaMaxFor, buildAreaPlan, type AreaPlan } from '../areaStrike';
import { areaClampTo, areaShown } from '../areaMark';
import { fmtR } from '../strikes';
import { ATOM_RADIUS } from '../../sim/config';
import type { Action, GameState, Player } from '../../sim/types';
import { el, setClass, setText, setVisible, type HudCtx } from './dom';
import { iconSpan, lineIcon } from './glyph';

const REPLAN_TICKS = 8;
/** Online the server takes 10 actions per member per 100 ms turn and 40 in a burst: Area sends 8 per 120 ms, at most 30. */
export const AREA_ONLINE_MAX = 30;
const SEND_BATCH = 8;
const SEND_GAP_MS = 120;

export class AreaBar {
  readonly el: HTMLElement;
  private text: HTMLElement;
  private note: HTMLElement;
  private confirmBtn: HTMLButtonElement;
  private key = '';
  /** actions still to send (Confirm hands them over in batches the server accepts) */
  private queue: Action[] = [];
  private sent = 0;
  private total = 0;
  private why = '';
  private nextAt = 0;
  /** the circle the camera was last moved for (phones) */
  private panned = '';

  constructor(private ctx: HudCtx, private online = false) {
    this.el = el('div', 'areabar hidden');
    this.el.dataset.test = 'area-bar';
    this.text = el('span', 'ab-t');
    this.text.dataset.test = 'area-text';
    this.note = el('span', 'ab-note');
    this.note.dataset.test = 'area-note';
    this.confirmBtn = el('button', 'ab-btn ab-go');
    this.confirmBtn.type = 'button';
    this.confirmBtn.dataset.test = 'area-confirm';
    this.confirmBtn.append(iconSpan(lineIcon('accept', 14, 2)), el('span', 'ab-l', 'Confirm'));
    this.confirmBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.confirm();
    });
    const cancel = el('button', 'ab-btn ab-no');
    cancel.type = 'button';
    cancel.dataset.test = 'area-cancel';
    cancel.append(iconSpan(lineIcon('close', 14, 2)), el('span', 'ab-l', 'Cancel'));
    cancel.addEventListener('click', (e) => {
      e.stopPropagation();
      this.ctx.ui.mode = { kind: 'none' };
    });
    const msg = el('span', 'ab-msg');
    msg.append(this.text, this.note);
    this.el.append(msg, this.confirmBtn, cancel);
  }

  private confirm(): void {
    const ui = this.ctx.ui;
    const plan = ui.area.plan;
    const m = ui.mode;
    if (!plan || plan.count < 1 || ui.area.mark.phase !== 'preview') return;
    const acts = areaActions(m, plan);
    const run = (): void => {
      // the atom bomb's own-land check is client side only: re-plan now and stop if the targets moved while the dialog was open
      const st = this.ctx.state();
      const me = this.ctx.me();
      if (plan.kind === 'atomBomb' && st && me && ui.area.mark.phase === 'preview') {
        const now = buildAreaPlan(st, me, ui, ui.area.mark, this.online ? AREA_ONLINE_MAX : undefined);
        if (now.targets.length !== plan.targets.length || now.targets.some((t, i) => t !== plan.targets[i])) {
          ui.area.plan = now;
          this.ctx.toast('The targets changed while you were deciding. Check the new plan and Confirm again.', 'bad');
          return;
        }
      }
      this.queue = acts;
      this.sent = 0;
      this.total = acts.length;
      this.why = '';
      this.nextAt = 0;
      ui.area = { mark: { phase: 'idle' }, plan: null };
      ui.mode = { kind: 'none' };
      this.drain();
    };
    if (plan.kind === 'atomBomb' && plan.count > 1) {
      this.ctx.confirm(`Fire ${plan.count} atom bombs at once? Each wipes out everything within ${ATOM_RADIUS} tiles, your own land too, and every nation turns on you.`, `Fire ${plan.count}`, run);
    } else run();
  }

  /** Sends the next batch of queued actions (all at once offline); reports when the queue is empty. */
  private drain(): void {
    if (!this.queue.length) return;
    const now = performance.now();
    if (now < this.nextAt) return;
    const n = this.online ? SEND_BATCH : this.queue.length;
    for (const a of this.queue.splice(0, n)) {
      const r = this.ctx.dispatch(a);
      if (r.ok) this.sent++;
      else if (!this.why) this.why = r.reason ?? '';
    }
    this.nextAt = now + SEND_GAP_MS;
    if (this.queue.length) return;
    if (this.sent === 0) this.ctx.toast(this.why || 'Nothing could be sent', 'bad');
    else if (this.sent < this.total) this.ctx.toast(`${this.sent} of ${this.total} strikes sent${this.why ? `: ${this.why}` : ''}`, 'info');
    this.ctx.refreshSoon();
  }

  /** Phones: once per circle, slides the map so the circle sits in the strip below the chip and bar (the bottom panel is hidden). */
  private panIntoView(mark: { cx: number; cy: number; r: number }): void {
    const id = `${mark.cx},${mark.cy},${mark.r.toFixed(1)}`;
    if (id === this.panned || typeof window === 'undefined' || window.innerWidth > 700) return;
    this.panned = id;
    const cam = this.ctx.camera;
    const top = this.el.parentElement?.getBoundingClientRect().bottom ?? 0;
    const bottom = cam.viewH;
    if (bottom - top < 80) return;
    const sy = cam.tileToScreen(mark.cx, mark.cy).y;
    const r = mark.r * cam.zoom;
    if (sy - r >= top && sy + r <= bottom) return; // the whole circle is already in the strip
    const want = (top + bottom) / 2;
    cam.flyTo(cam.x, mark.cy - (want - cam.viewH / 2) / cam.zoom, cam.zoom, 300);
  }

  /** Every frame (cheap): shows while Area aims, re-plans the finished circle now and then. */
  update(s: GameState, me: Player): void {
    const ui = this.ctx.ui;
    this.drain();
    const on = s.phase === 'playing' && areaActive(ui);
    if (!on) {
      if (ui.area.mark.phase !== 'idle' || ui.area.plan) ui.area = { mark: { phase: 'idle' }, plan: null };
      this.key = '';
      setVisible(this.el, false);
      this.el.parentElement?.classList.remove('area-on');
      return;
    }
    setVisible(this.el, true);
    this.el.parentElement?.classList.add('area-on'); // the bar says what the chip's line and Cancel do (styles.css)
    const kind = areaKindOf(ui.mode);
    if (kind && areaShown(ui.area.mark)) {
      const lim = areaClampTo(ui.area.mark, areaMaxFor(s, me.id, kind)); // the aimed strike may have changed: keep the circle within its limit
      if (lim !== ui.area.mark) ui.area.mark = lim;
    }
    const mark = ui.area.mark;
    const word = kind === 'bomb' ? 'bomb' : kind === 'atomBomb' ? 'atom bomb' : 'rocket';
    let text = '';
    let note = '';
    let plan: AreaPlan | null = null;
    if (mark.phase === 'preview') {
      const key = `${mark.cx},${mark.cy},${mark.r.toFixed(2)}|${JSON.stringify(ui.mode)}|${ui.salvo.bomb}${ui.salvo.rocket}${ui.salvo.atomBomb}|${s.tick / REPLAN_TICKS | 0}`;
      if (key !== this.key || !ui.area.plan) {
        this.key = key;
        ui.area.plan = buildAreaPlan(s, me, ui, mark, this.online ? AREA_ONLINE_MAX : undefined);
      }
      plan = ui.area.plan;
      this.panIntoView(mark);
      text = plan.count > 0 ? areaCostText(plan) : plan.reason;
      const bits: string[] = [];
      if (plan.count > 0 && plan.note) bits.push(plan.note);
      if (plan.covered > 0) bits.push(`${plan.covered} under SAM or flak cover: some may be shot down`);
      if (mark.clamped) bits.push(`Radius limited to ${fmtR(mark.r)} tiles (the most for a ${word})`);
      if (this.online && plan.want >= AREA_ONLINE_MAX) bits.push(`Online, at most ${AREA_ONLINE_MAX} strikes go out at once`);
      if (plan.count > 0) bits.push('Gold dot = best target. Click or tap the map to mark a new circle');
      note = bits.join('. ');
    } else {
      this.key = '';
      this.panned = '';
      ui.area.plan = null;
      const rr = mark.phase === 'idle' ? 0 : mark.r;
      const r = `${Math.round(rr)} tile${Math.round(rr) === 1 ? '' : 's'}`;
      if (mark.phase === 'idle') text = `Tap the centre of the circle. Drag to move the map.`;
      else if (mark.phase === 'edge') text = `Now tap the edge, or drag out from the centre. Radius ${r}${mark.clamped ? ' (the most)' : ''}.`;
      else text = `Radius ${r}${mark.clamped ? ' (the most for a ' + word + ')' : ''}. Release at the edge.`;
    }
    setText(this.text, text);
    setText(this.note, note);
    setVisible(this.note, note !== '');
    const can = !!plan && plan.count > 0;
    setVisible(this.confirmBtn, mark.phase === 'preview');
    this.confirmBtn.disabled = !can;
    setClass(this.confirmBtn, 'off', !can);
    if (plan) this.confirmBtn.dataset.tip = can ? `Send ${plan.count} ${plan.count === 1 ? 'strike' : 'strikes'} to the marked targets` : plan.reason;
    if (areaShown(mark) && mark.phase !== 'preview') this.confirmBtn.removeAttribute('data-tip');
  }
}
