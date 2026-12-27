// The bars are placed from their measured sizes, not from fixed pixel offsets (client/hud/barSizes.ts, styles.css).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fitBarRows, watchBarSizes } from '../src/client/hud/barSizes';
import { sharedRowRoom } from '../src/client/hud/strikeFit';

afterEach(() => vi.unstubAllGlobals());

/** A command bar that is `oneRow` wide in one row (at data-fit 2, `small`), inside an unscaled column. */
function bar(oneRow: number, small = oneRow, strikesW = 0) {
  const dataset: Record<string, string | undefined> = {};
  const cmd = {
    dataset,
    parentElement: null,
    get offsetWidth() {
      return dataset.fit === '2' ? small : oneRow;
    },
  };
  return { cmd: cmd as unknown as HTMLElement, strikes: { offsetWidth: strikesW } as HTMLElement, dataset };
}

describe('fitBarRows', () => {
  it('takes two rows when one row is wider than the screen (phone sideways, tablet upright)', () => {
    for (const width of [667, 768, 844]) {
      vi.stubGlobal('window', { innerWidth: width });
      const b = bar(1000);
      fitBarRows(b.cmd, b.strikes);
      expect(b.dataset.rows).toBe('2');
      expect(b.dataset.fit).toBeUndefined();
    }
  });

  it('keeps one row on a desktop window, and goes back to it when the window grows', () => {
    vi.stubGlobal('window', { innerWidth: 1280 });
    const b = bar(1208);
    b.dataset.rows = '2';
    fitBarRows(b.cmd, b.strikes);
    expect(b.dataset.rows).toBeUndefined();
  });

  it('counts only a More button for the strikes, at their smallest size', () => {
    vi.stubGlobal('window', { innerWidth: 1024 });
    // 300 px of strikes: without them the small bar is 920 + More, which fits in 1000
    const b = bar(1300, 1220, 300);
    b.dataset.fit = '1';
    fitBarRows(b.cmd, b.strikes);
    expect(b.dataset.rows).toBeUndefined();
    expect(b.dataset.fit).toBe('1');
  });

  it('lays the page out again only when the bar may have to change', () => {
    vi.stubGlobal('window', { innerWidth: 1280 });
    const wide = bar(1208);
    let writes = 0;
    const count = (d: Record<string, string | undefined>) =>
      new Proxy(d, {
        set: (t, k: string, v: string) => ((t[k] = v), writes++, true),
        deleteProperty: (t, k: string) => (delete t[k], writes++, true),
      });
    fitBarRows({ dataset: count(wide.dataset), offsetWidth: 1208, parentElement: null } as unknown as HTMLElement, wide.strikes);
    expect(writes).toBe(0);
    const b = bar(1208);
    b.dataset.rows = '2';
    vi.stubGlobal('window', { innerWidth: 1000 });
    fitBarRows(b.cmd, b.strikes);
    expect(b.dataset.rows).toBe('2');
    vi.stubGlobal('window', { innerWidth: 1280 }); // a resize is answered at once
    fitBarRows(b.cmd, b.strikes);
    expect(b.dataset.rows).toBeUndefined();
  });

  it('leaves phones to the phone rules', () => {
    vi.stubGlobal('window', { innerWidth: 390 });
    const b = bar(1000);
    fitBarRows(b.cmd, b.strikes);
    expect(b.dataset.rows).toBeUndefined();
  });
});

describe('sharedRowRoom', () => {
  it('beside the quick bar when there is room for a few strikes, else a row of their own', () => {
    expect(sharedRowRoom(300, 640, 42, false, false)).toBe(300);
    expect(sharedRowRoom(100, 640, 42, false, false)).toBe(640);
  });
  it('a short screen keeps them beside it, shrinking first, and wraps only when More does not fit', () => {
    expect(sharedRowRoom(100, 640, 42, true, false)).toBe(100);
    expect(sharedRowRoom(20, 640, 42, true, false)).toBe(0);
    expect(sharedRowRoom(20, 640, 42, true, true)).toBe(640);
  });
});

describe('watchBarSizes', () => {
  function setup(width: number, clusterLeft: number) {
    const vars = new Map<string, string>();
    const attrs = new Set<string>();
    let notify = (): void => {};
    const disconnect = vi.fn();
    vi.stubGlobal('window', { innerWidth: width, addEventListener: () => {} });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          notify = cb;
        }
        observe(): void {}
        disconnect = disconnect;
      },
    );
    const hud = {
      offsetWidth: width,
      style: { setProperty: (k: string, v: string) => vars.set(k, v), getPropertyValue: () => '1' },
      hasAttribute: (k: string) => attrs.has(k),
      toggleAttribute: (k: string, on: boolean) => void (on ? attrs.add(k) : attrs.delete(k)),
    };
    const cluster = { offsetHeight: 130, getBoundingClientRect: () => ({ left: at }) };
    let at = clusterLeft;
    const bottom = { offsetHeight: 267 };
    const left = { offsetWidth: 244 };
    const ac = new AbortController();
    watchBarSizes({ hud, cluster, bottom, left } as unknown as Parameters<typeof watchBarSizes>[0], ac.signal);
    return { vars, attrs, ac, disconnect, notify: () => notify(), move: (x: number) => ((at = x), notify()) };
  }

  it('publishes the measured heights and disconnects when the HUD ends', () => {
    const s = setup(360, 12);
    s.notify();
    expect(s.vars.get('--top-h')).toBe('130px');
    expect(s.vars.get('--bottom-h')).toBe('267px');
    expect(s.attrs.has('data-top-stack')).toBe(false); // phones have their own rule
    expect(s.disconnect).not.toHaveBeenCalled();
    s.ac.abort();
    expect(s.disconnect).toHaveBeenCalled();
  });

  it('moves the standings below a top bar that reaches them', () => {
    const near = setup(768, 12);
    near.notify();
    expect(near.attrs.has('data-top-stack')).toBe(true);
    const far = setup(1280, 406);
    far.notify();
    expect(far.attrs.has('data-top-stack')).toBe(false);
  });

  it('does not let the standings jump while the clock changes the top bar by a few pixels', () => {
    const s = setup(903, 270);
    s.notify();
    const seen = [262, 265, 268, 263, 266].map((x) => (s.move(x), s.attrs.has('data-top-stack')));
    expect(seen).toEqual([true, true, true, true, true]);
    s.move(320); // clearly room again
    expect(s.attrs.has('data-top-stack')).toBe(false);
  });
});

describe('style sheets', () => {
  const css = (f: string): string => readFileSync(new URL(`../src/client/${f}`, import.meta.url), 'utf8');

  it('no panel is sized from a guessed command bar or top bar height', () => {
    const s = css('styles.css');
    expect(s).not.toMatch(/(100dvh|100%)[^;]*- 23[26]px/);
    expect(s).not.toMatch(/top: (108|214)px/);
    expect(s).toContain('var(--bottom-h');
    expect(s).toContain('var(--top-h');
    expect(css('tutorial/tutorial.css')).not.toMatch(/top: (70|108)px/);
  });

  it('phones wrap the advisor hint and the connection message instead of cutting them', () => {
    expect(css('styles.css')).toMatch(/\.advisor \.adv-text \{[^}]*white-space: normal/);
    expect(css('lobby.css')).toMatch(/@media \(max-width: 640px\) \{[\s\S]*\.net-status \{[^}]*white-space: normal/);
  });
});
