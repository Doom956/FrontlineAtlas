// The Multiplayer page (src/client/lobby.ts) hands the connection the name and colour picked now, so a change made on
// the New game screen after the first visit is used online. A tiny fake DOM, a fake connection.
import { afterAll, describe, expect, it } from 'vitest';
import type { NetClient, NetIdentity } from '../src/net/client';

/** an element that takes any call and remembers any property */
function fakeEl(): unknown {
  const props: Record<string | symbol, unknown> = { dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, children: [] };
  return new Proxy(props, {
    get: (t, k) => (k in t ? t[k] : () => null),
  });
}
const g = globalThis as Record<string, unknown>;
const saved = g.document;
g.document = { createElement: fakeEl, createElementNS: fakeEl, createTextNode: fakeEl, activeElement: null, documentElement: fakeEl() };
afterAll(() => {
  g.document = saved;
});

const { MultiplayerScreen } = await import('../src/client/lobby');
const { loadSetupPrefs, PLAYER_PALETTE } = await import('../src/client/setupScreen');

describe('Multiplayer page identity', () => {
  it('sends the current name and colour before connecting', () => {
    const calls: unknown[] = [];
    const net = {
      on: () => () => {},
      onStatus: () => () => {},
      setIdentity: (id: NetIdentity, reconnect: boolean) => calls.push(['identity', id.name, id.color, reconnect]),
      connect: () => calls.push(['connect']),
      send: () => true,
      status: 'idle',
    } as unknown as NetClient;
    const prefs = { ...loadSetupPrefs(), playerName: ' Ada ', color: 2 };
    const screen = new MultiplayerScreen(fakeEl() as HTMLElement, prefs, { net: () => net, onBack: () => {} });
    screen.destroy();
    expect(calls).toEqual([['identity', 'Ada', PLAYER_PALETTE[2], true], ['connect']]);
  });
});
