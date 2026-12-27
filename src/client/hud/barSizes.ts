// The top and bottom bars change height and width as the game goes on (more buttons, wrapped rows), so nothing is
// placed from a fixed pixel offset: their sizes are measured and published on the HUD as CSS variables (styles.css,
// with the usual desktop numbers as the fallback).
//   --top-h     height of the top-right cluster
//   --bottom-h  height of the bottom column (command bar, advisor line, orders bar)
//   data-top-stack  set when the cluster reaches the standings column, which then moves below it (above phone width;
//                   phones always have it below)
// fitBarRows decides whether the command bar needs two rows (data-rows="2").

/** Up to this width (px) the phone rules of styles.css apply: the bar always wraps there. */
const PHONE_WIDTH = 640;
/** Room kept for the More button when strikes are on the bar (they can all move into it). */
const MORE_W = 48;

/** Extra room (px) the top bar must leave before the standings move back up beside it. */
const STACK_SLACK = 40;

export interface BarParts {
  hud: HTMLElement;
  cluster: HTMLElement;
  bottom: HTMLElement;
  left: HTMLElement;
}

/** Publishes the measured sizes now and whenever a bar changes size, until the signal aborts (the HUD ends). */
export function watchBarSizes(p: BarParts, signal: AbortSignal): void {
  const measure = (): void => {
    // not laid out (not in the page yet, or hidden): keep the fallbacks
    if (!p.hud.offsetWidth) return;
    const top = p.cluster.offsetHeight;
    if (top) p.hud.style.setProperty('--top-h', `${top}px`);
    p.hud.style.setProperty('--bottom-h', `${p.bottom.offsetHeight}px`);
    const ui = parseFloat(p.hud.style.getPropertyValue('--ui')) || 1;
    // the clock and chips change the cluster by a few px all the time: once below it, the standings go back up only
    // when there is clearly room, so they do not jump
    const slack = p.hud.hasAttribute('data-top-stack') ? STACK_SLACK : 0;
    const stack = window.innerWidth > PHONE_WIDTH && top > 0 && p.cluster.getBoundingClientRect().left < 12 + p.left.offsetWidth * ui + 8 + slack;
    p.hud.toggleAttribute('data-top-stack', stack);
  };
  window.addEventListener('resize', measure, { signal });
  if (typeof ResizeObserver !== 'function') return;
  const ro = new ResizeObserver(measure);
  for (const el of [p.hud, p.cluster, p.bottom]) ro.observe(el);
  signal.addEventListener('abort', () => ro.disconnect());
}

/** A bar in two rows is measured again after this many updates (about 5 a second), or when the window changes. */
const RECHECK = 10;
const measured = new WeakMap<HTMLElement, { width: number; skips: number }>();

/**
 * Two rows for the command bar when one row does not fit the screen even with the strikes all in More. Measured on the
 * one-row bar (at the smallest size when there are strikes, which is what hud/strikeBar.ts can shrink it to). That
 * lays the page out twice, so a bar that fits in one row costs a single read and a two-row bar is measured now and then.
 */
export function fitBarRows(cmd: HTMLElement, strikes: HTMLElement): void {
  const vw = window.innerWidth;
  if (vw <= PHONE_WIDTH) {
    delete cmd.dataset.rows;
    return;
  }
  const width = cmd.offsetWidth;
  if (!width) return;
  const rows = cmd.dataset.rows;
  const host = cmd.parentElement;
  const scale = host && host.offsetWidth ? host.getBoundingClientRect().width / host.offsetWidth : 1;
  const max = (vw - 24) / (scale || 1) + 0.5;
  if (rows === undefined && width <= max) return;
  const last = measured.get(cmd);
  if (rows !== undefined && last && last.width === max && last.skips < RECHECK) {
    last.skips++;
    return;
  }
  measured.set(cmd, { width: max, skips: 0 });
  const fit = cmd.dataset.fit;
  delete cmd.dataset.rows;
  const hasStrikes = strikes.offsetWidth > 0;
  cmd.dataset.fit = hasStrikes ? '2' : '0';
  const two = cmd.offsetWidth - strikes.offsetWidth + (hasStrikes ? MORE_W : 0) > max;
  if (fit === undefined) delete cmd.dataset.fit;
  else cmd.dataset.fit = fit;
  if (two) cmd.dataset.rows = '2';
}
