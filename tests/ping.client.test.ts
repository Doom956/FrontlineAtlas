// The ping shown online (net/client.ts, lobby.ts statusText): the middle of the last few round trips, so one pong that
// waited for a slow frame does not show as lag while lasting lag does, and the best recent one beside it when the two
// are far apart (the network is quick but the page is busy).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { middle, NetClient, PING_SAMPLES } from '../src/net/client';
import { pingText } from '../src/client/lobby';

afterEach(() => vi.restoreAllMocks());

/** Feeds a pong whose ping went out `rtt` ms ago. */
function pong(net: NetClient, rtt: number): void {
  const now = 100_000;
  vi.spyOn(performance, 'now').mockReturnValue(now);
  (net as unknown as { handle(m: unknown): void }).handle({ type: 'pong', t: now - rtt, serverTime: Date.now() });
}

describe('the shown ping', () => {
  it('is the middle of the last round trips: one slow frame does not move it, lasting lag does', () => {
    const net = new NetClient({ name: 'A', color: [1, 2, 3] }, null);
    expect(net.latencyMs).toBeNull();
    pong(net, 60);
    expect(net.latencyMs).toBe(60);
    for (const r of [62, 58, 61]) pong(net, r);
    pong(net, 520); // one pong that waited for a long frame
    expect(net.latencyMs).toBeGreaterThanOrEqual(58);
    expect(net.latencyMs).toBeLessThanOrEqual(62);
    expect(net.bestLatencyMs).toBe(58);
    // the page stays slow (or the server does): after a few pings the shown value follows
    for (let k = 0; k < PING_SAMPLES; k++) pong(net, 480 + k);
    expect(net.latencyMs).toBeGreaterThanOrEqual(480);
    expect(net.bestLatencyMs).toBe(480);
  });
  it('middle of an odd and an even count', () => {
    expect(middle([5, 1, 3])).toBe(3);
    expect(middle([4, 1, 3, 2])).toBe(2.5);
  });
  it('says the best round trip too when the usual one is far above it', () => {
    expect(pingText(null, null)).toBe('Online');
    expect(pingText(61.4, 58)).toBe('Online · 61 ms');
    expect(pingText(140, 120)).toBe('Online · 140 ms');
    expect(pingText(480, 62)).toBe('Online · 480 ms (best 62 ms)');
    for (const t of [pingText(480, 62), pingText(61, 58)]) expect(t).not.toMatch(/\u2014/);
  });
});
