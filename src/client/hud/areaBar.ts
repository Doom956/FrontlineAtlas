// The Area mode bar in the aiming chip (second row): says what to do while marking the circle, then shows the plan
// ("6 strikes, 1,200 gold, 90 oil") with Confirm and Cancel. Confirm sends one bomb / launchMissile action per target
// tile (areaStrike.areaActions); a salvo of atom bombs asks first. Also keeps the plan fresh and drops the circle when
// the aim ends.
import { areaActions, areaActive, areaCostText, areaKindOf, buildAreaPlan, type AreaPlan } from '../areaStrike';
import { areaShown } from '../areaMark';
import { fmtR } from '../strikes';
import { ATOM_RADIUS } from '../../sim/config';
import type { GameState, Player } from '../../sim/types';
import { el, setClass, setText, setVisible, type HudCtx } from './dom';
import { iconSpan, lineIcon } from './glyph';

const REPLAN_TICKS = 8;

export class AreaBar {
  readonly el: HTMLElement;
  private text: HTMLElement;
  private note: HTMLElement;
  private confirmBtn: HTMLButtonElement;
  private key = '';

  constructor(private ctx: HudCtx) {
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
      let sent = 0;
      let why = '';
      for (const a of acts) {
        const r = this.ctx.dispatch(a);
        if (r.ok) sent++;
        else if (!why) why = r.reason ?? '';
      }
      ui.area = { mark: { phase: 'idle' }, plan: null };
      ui.mode = { kind: 'none' };
      if (sent === 0) this.ctx.toast(why || 'Nothing could be sent', 'bad');
      else if (sent < acts.length) this.ctx.toast(`${sent} of ${acts.length} strikes sent${why ? `: ${why}` : ''}`, 'info');
      this.ctx.refreshSoon();
    };
    if (plan.kind === 'atomBomb' && plan.count > 1) {
      this.ctx.confirm(`Fire ${plan.count} atom bombs at once? Each wipes out everything within ${ATOM_RADIUS} tiles, your own land too, and every nation turns on you.`, `Fire ${plan.count}`, run);
    } else run();
  }

  /** Every frame (cheap): shows while Area aims, re-plans the finished circle now and then. */
  update(s: GameState, me: Player): void {
    const ui = this.ctx.ui;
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
    const mark = ui.area.mark;
    const kind = areaKindOf(ui.mode);
    const word = kind === 'bomb' ? 'bomb' : kind === 'atomBomb' ? 'atom bomb' : 'rocket';
    let text = '';
    let note = '';
    let plan: AreaPlan | null = null;
    if (mark.phase === 'preview') {
      const key = `${mark.cx},${mark.cy},${mark.r.toFixed(2)}|${JSON.stringify(ui.mode)}|${ui.salvo.bomb}${ui.salvo.rocket}${ui.salvo.atomBomb}|${s.tick / REPLAN_TICKS | 0}`;
      if (key !== this.key || !ui.area.plan) {
        this.key = key;
        ui.area.plan = buildAreaPlan(s, me, ui, mark);
      }
      plan = ui.area.plan;
      text = plan.count > 0 ? areaCostText(plan) : plan.reason;
      const bits: string[] = [];
      if (plan.count > 0 && plan.note) bits.push(plan.note);
      if (plan.covered > 0) bits.push(`${plan.covered} under SAM or flak cover: some may be shot down`);
      if (mark.clamped) bits.push(`Radius limited to ${fmtR(mark.r)} tiles (the most for a ${word})`);
      if (plan.count > 0) bits.push('Tap the map to mark again');
      note = bits.join('. ');
    } else {
      this.key = '';
      ui.area.plan = null;
      const rr = mark.phase === 'idle' ? 0 : mark.r;
      const r = `${Math.round(rr)} tile${Math.round(rr) === 1 ? '' : 's'}`;
      if (mark.phase === 'idle') text = `Drag from the centre outward, or tap the centre, then the edge.`;
      else if (mark.phase === 'edge') text = `Now tap the edge of the circle. Radius ${r}${mark.clamped ? ' (the most)' : ''}.`;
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
