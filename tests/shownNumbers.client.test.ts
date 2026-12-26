// Numbers shown to the player follow the sim config: the prices on a building card's order buttons, and the How to
// play lines on collapse protection and overrun tank divisions. No DOM here, so a tiny stand-in document is used.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { costText } from '../src/client/forces';
import { BuildingPage } from '../src/client/hud/drawers';
import { howToPlayContent } from '../src/client/howto';
import { HUMAN_GRACE_BY_DIFFICULTY, HUMAN_GRACE_SECONDS, TANK_FALLBACK_MIN_SHARE, UNITS } from '../src/sim/config';
import { warshipOrderCost } from '../src/sim/navy';
import { tankDivisionCost } from '../src/sim/tanks';
import { defaultUiState } from '../src/client/uiState';
import { markBuildingsChanged } from '../src/sim/buildings';
import { newId } from '../src/sim/state';
import type { BuildingType } from '../src/sim/types';
import { claimRect, makeFlatGame } from './helpers';

class FakeEl {
  className = '';
  textContent = '';
  innerHTML = '';
  dataset: Record<string, string> = {};
  style = { setProperty: () => undefined };
  children: FakeEl[] = [];
  classList = {
    contains: (c: string) => this.className.split(' ').includes(c),
    add: (c: string) => void (this.className = `${this.className} ${c}`.trim()),
    remove: (c: string) => void (this.className = this.className.split(' ').filter((x) => x !== c).join(' ')),
    toggle: (c: string, on?: boolean) => void (on ? this.classList.add(c) : this.classList.remove(c)),
  };
  constructor(public tag: string) {}
  append(...k: (FakeEl | string)[]) {
    for (const c of k) this.children.push(typeof c === 'string' ? Object.assign(new FakeEl('#text'), { textContent: c }) : c);
  }
  before() {}
  replaceChildren(...k: FakeEl[]) {
    this.children = [];
    this.append(...k);
  }
  setAttribute() {}
  getAttribute() {
    return null;
  }
  removeAttribute() {}
  addEventListener() {}
  querySelector(): FakeEl | null {
    return null;
  }
  querySelectorAll(): FakeEl[] {
    return [];
  }
  all(): FakeEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  text(): string {
    return this.textContent + this.children.map((c) => c.text()).join('');
  }
}

beforeEach(() => {
  vi.stubGlobal('document', { createElement: (t: string) => new FakeEl(t), createElementNS: (_n: string, t: string) => new FakeEl(t), activeElement: null });
});
afterEach(() => vi.unstubAllGlobals());

/** The text of every order button on the card of your `type` building, by data-test. */
function orderLabels(type: BuildingType) {
  const s = makeFlatGame(30, 20, 2, { human: true });
  claimRect(s, 1, 0, 0, 29, 19);
  const me = s.players[s.humanId];
  me.techs.push('navigation', 'flight', 'rocketry', 'nuclearFission', 'mechanization', 'reconPlanes');
  const tile = 5 * s.map.width + 5;
  const id = newId(s);
  s.buildings.set(id, { id, type, owner: 1, tile, level: 1, buildLeft: 0, upgradeLeft: 0, fighters: 0, bombers: 0, cooldown: 0, dropCooldown: 0, disabledUntil: 0, hp: 1, queuedLevels: 0 });
  s.map.building[tile] = id + 1;
  markBuildingsChanged(s);
  const ctx = { ui: defaultUiState(), state: () => s, me: () => me, act() {}, toast() {}, closeDrawer() {}, openDrawer() {} };
  const page = new BuildingPage(ctx as never);
  page.tile = tile;
  page.update(s, me);
  const out = new Map<string, string>();
  for (const e of (page.root as unknown as FakeEl).all()) if (e.tag === 'button' && e.dataset.test) out.set(e.dataset.test, e.text());
  return { s, out };
}

describe('order buttons show the whole price', () => {
  it('leaves out what costs nothing', () => {
    expect(costText({ gold: 6000, iron: 0, oil: 15 })).toBe('6.0k gold, 15 oil');
  });

  it('aircraft and recon flights', () => {
    const { out } = orderLabels('airfield');
    expect(out.get('order-bomber')).toContain(`Bomber (${costText(UNITS.bomber)})`);
    expect(out.get('order-fighter')).toContain(`Fighter (${costText(UNITS.fighter)})`);
    expect(out.get('order-recon')).toContain(`${UNITS.reconPlane.gold} gold, ${UNITS.reconPlane.oil} oil, `);
    expect(out.get('order-bomber')).toContain('iron');
  });

  it('missiles', () => {
    const { out } = orderLabels('silo');
    expect(out.get('order-rocket')).toContain(`(${costText(UNITS.rocket)})`);
    expect(out.get('order-atomBomb')).toContain(`(${costText(UNITS.atomBomb)})`);
    expect(out.get('order-atomBomb')).toContain('oil');
  });

  it('warships', () => {
    const { s, out } = orderLabels('port');
    expect(out.get('order-warship')).toContain(`Warship (${costText(warshipOrderCost(s, s.humanId))})`);
    expect(out.get('order-warship')).toContain('iron');
  });

  it('tank divisions', () => {
    const { s, out } = orderLabels('factory');
    expect(out.get('order-tank-division')).toContain(`Tank division (${costText(tankDivisionCost(s, s.humanId))})`);
    expect(out.get('order-tank-division')).toContain('oil');
  });
});

describe('how to play numbers', () => {
  const page = () => (howToPlayContent() as unknown as FakeEl).text();

  it('gives the collapse protection of every difficulty', () => {
    const min = (v: number | undefined) => (v ?? HUMAN_GRACE_SECONDS) / 60;
    expect(page()).toContain(`you get ${min(HUMAN_GRACE_SECONDS)} min (${min(HUMAN_GRACE_BY_DIFFICULTY.normal)} on Normal, ${min(HUMAN_GRACE_BY_DIFFICULTY.easy)} on Easy) to grow first`);
  });

  it('gives the strength an overrun tank division needs to fall back', () => {
    expect(page()).toContain(`if it still has ${Math.round(TANK_FALLBACK_MIN_SHARE * 100)}% of a full division`);
  });
});
