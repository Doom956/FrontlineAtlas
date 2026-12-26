// Radial menu prices, the HUD freeing its window listeners, and the colour of plain notices. A small fake DOM, no browser.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markBuildingsChanged } from '../src/sim/buildings';
import { warshipOrderCost } from '../src/sim/navy';
import { newId } from '../src/sim/state';
import type { Building, BuildingType, GameState } from '../src/sim/types';
import { Hud } from '../src/client/hud';
import type { HudCtx } from '../src/client/hud/dom';
import { radialSpec } from '../src/client/hud/radialSpec';
import { ResearchPage } from '../src/client/hud/researchTree';
import { formatCount } from '../src/client/render/common';
import { defaultUiState } from '../src/client/uiState';
import { claimRect, makeFlatGame } from './helpers';

afterEach(() => vi.unstubAllGlobals());

function addBuilding(s: GameState, type: BuildingType, tile: number): Building {
  const id = newId(s);
  const b: Building = { id, type, owner: 1, tile, level: 1, buildLeft: 0, upgradeLeft: 0, fighters: 0, bombers: 0, cooldown: 0, dropCooldown: 0, disabledUntil: 0, hp: 1, queuedLevels: 0 };
  s.buildings.set(id, b);
  s.map.building[tile] = id + 1;
  markBuildingsChanged(s);
  return b;
}

function world(): GameState {
  const s = makeFlatGame(30, 20, 2, { human: true });
  claimRect(s, 1, 0, 0, 14, 19);
  s.humanId = 1;
  return s;
}

function slice(s: GameState, tile: number, label: string) {
  const ctx = { ui: defaultUiState(), state: () => s } as unknown as HudCtx;
  return radialSpec(ctx, s, s.players[1], tile).slices.find((i) => i.label === label)!;
}

describe('radial menu prices', () => {
  const at = 5 * 30 + 5;

  it('Warship asks what the order really costs, oil included', () => {
    const s = world();
    addBuilding(s, 'port', at);
    const me = s.players[1];
    me.techs.push('navigation', 'destroyers');
    const c = warshipOrderCost(s, 1);
    expect(c.gold).toBeLessThan(900);
    [me.gold, me.iron, me.oil] = [c.gold, c.iron, c.oil];
    const item = slice(s, at, 'Warship');
    expect(item.disabled).toBeUndefined();
    expect(item.hint).toBe(`${formatCount(c.gold)} gold + ${formatCount(c.iron)} iron + ${formatCount(c.oil)} oil`);
    me.oil = c.oil - 1;
    expect(slice(s, at, 'Warship').disabled).toBe('Not enough oil');
  });

  it('Rocket and Atom bomb show the oil price and stay off without iron or oil', () => {
    const s = world();
    addBuilding(s, 'silo', at);
    const me = s.players[1];
    me.techs.push('rocketry', 'nuclearFission');
    [me.gold, me.iron, me.oil] = [100000, 0, 0];
    for (const label of ['Rocket', 'Atom bomb']) {
      const item = slice(s, at, label);
      expect(item.hint).toContain('oil');
      expect(item.disabled).toMatch(/^Needs .*iron, .*oil$/);
    }
    [me.iron, me.oil] = [100000, 100000];
    expect(slice(s, at, 'Atom bomb').disabled).toBeUndefined();
  });
});

/** Any element: every property it is asked for exists, children and listeners are dropped. */
function anyEl(): unknown {
  const store: Record<string | symbol, unknown> = {
    dataset: {},
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    children: [],
  };
  const made = new Map<string | symbol, unknown>();
  return new Proxy(store, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === Symbol.toPrimitive) return () => '';
      if (k === 'then') return undefined;
      if (!made.has(k)) made.set(k, Object.assign(() => anyEl(), {}));
      return made.get(k);
    },
  });
}

describe('a finished game is let go', () => {
  it('destroying the HUD destroys the guide (its window listeners hold the game)', () => {
    const guide = { destroy: vi.fn() };
    const none = { destroy() {}, clear() {}, abort() {}, remove() {}, classList: { remove() {} } };
    Hud.prototype.destroy.call({ ac: none, admin: none, chat: null, guide, toasts: none, alertStack: none, el: none, root: none } as unknown as Hud);
    expect(guide.destroy).toHaveBeenCalled();
  });

  it('the research page takes its window listener back when the HUD ends', () => {
    const live: string[] = [];
    vi.stubGlobal('window', {
      addEventListener: (type: string, _h: unknown, o?: { signal?: AbortSignal; capture?: boolean }) => {
        live.push(type);
        o?.signal?.addEventListener('abort', () => live.splice(live.indexOf(type), 1));
      },
    });
    vi.stubGlobal('document', { createElement: () => anyEl(), createElementNS: () => anyEl(), activeElement: null });
    vi.stubGlobal('HTMLButtonElement', class {});
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const ac = new AbortController();
    new ResearchPage({} as HudCtx, ac.signal);
    expect(live).toEqual(['keydown']);
    ac.abort();
    expect(live).toEqual([]);
  });
});

describe('plain notices are not errors', () => {
  function shown(toast: object) {
    let spec: { kind?: string; key?: string } | undefined;
    const stop = new Error('stop');
    const self = {
      ui: { toast: { until: 0, ...toast } },
      lastToast: null,
      toasts: {
        show: (v: typeof spec) => {
          spec = v;
          throw stop;
        },
      },
    };
    const updateFast = (Hud.prototype as unknown as { updateFast(s: unknown, me: unknown): void }).updateFast;
    expect(() => updateFast.call(self, {}, {})).toThrow(stop);
    return spec!;
  }

  it('the HUD keeps the kind and key of a notice, and failures stay red', () => {
    expect(shown({ text: 'Game loaded', kind: 'info' }).kind).toBe('info');
    expect(shown({ text: 'Catching up… 3%', kind: 'info', key: 'catchup' }).key).toBe('catchup');
    expect(shown({ text: 'Not enough gold' }).kind).toBe('bad');
  });

  it('main.ts sends the load and watch notices as info, the watch ones under one key', () => {
    const lines = readFileSync(new URL('../src/client/main.ts', import.meta.url), 'utf8').split('\n');
    const load = lines.filter((l) => l.includes("text: 'Game loaded'"));
    const watch = lines.filter((l) => /text: `(Watching|Catching up)/.test(l));
    expect(load).toHaveLength(1);
    expect(watch).toHaveLength(4);
    for (const l of [...load, ...watch]) expect(l).toContain("kind: 'info'");
    for (const l of watch) expect(l).toContain("key: 'catchup'");
  });
});
