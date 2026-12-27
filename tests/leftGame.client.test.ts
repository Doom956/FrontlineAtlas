// The browser connection (src/net/client.ts) with a fake socket: a game left while the connection was down must not
// pull the player back in, until they join it again on purpose.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NetClient } from '../src/net/client';
import type { ClientMessage, ServerMessage } from '../src/net/protocol';

class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket;
  readyState = 1;
  sent: ClientMessage[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send(text: string): void {
    this.sent.push(JSON.parse(text) as ClientMessage);
  }
  close(): void {}
  receive(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const welcome = (resumed: string | null) => ({ type: 'welcome', protocol: 0, serverTime: Date.now(), resumed });
const gameStart = { type: 'gameStart', code: 'ABCDEF' };

describe('leaving a game while the connection is down', () => {
  let net: NetClient | null = null;
  afterEach(() => {
    net?.close();
    vi.unstubAllGlobals();
  });

  it('sends leaveLobby again and never starts that game, until it is joined on purpose', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    net = new NetClient({ name: 'A', color: [1, 2, 3] }, 'ws://test/ws');
    const got: ServerMessage[] = [];
    net.on((m) => got.push(m));
    const connect = (resumed: string | null): FakeSocket => {
      net!.reconnectNow();
      const s = FakeSocket.last;
      s.onopen?.();
      s.receive(welcome(resumed));
      return s;
    };
    connect(null);
    FakeSocket.last.readyState = 3; // the connection is gone
    net.leaveGame('ABCDEF');
    got.length = 0;

    const s = connect('ABCDEF');
    s.receive(gameStart);
    expect(s.sent.some((m) => m.type === 'leaveLobby')).toBe(true);
    expect(got.map((m) => m.type)).toEqual(['welcome']);
    expect(got[0]).toMatchObject({ resumed: null });

    net.send({ type: 'joinLobby', code: 'ABCDEF' });
    s.receive(gameStart);
    expect(got.at(-1)?.type).toBe('gameStart');
    const again = connect('ABCDEF');
    expect(again.sent.some((m) => m.type === 'leaveLobby')).toBe(false);
  });

  const start = (): { got: ServerMessage[]; open: () => FakeSocket } => {
    vi.stubGlobal('WebSocket', FakeSocket);
    net = new NetClient({ name: 'A', color: [1, 2, 3] }, 'ws://test/ws');
    const got: ServerMessage[] = [];
    net.on((m) => got.push(m));
    const open = (): FakeSocket => {
      net!.reconnectNow();
      FakeSocket.last.onopen?.();
      return FakeSocket.last;
    };
    return { got, open };
  };

  it('a lobby left while offline is not shown again', () => {
    const { got, open } = start();
    open().receive(welcome(null));
    FakeSocket.last.readyState = 3;
    net!.leaveGame('ABCDEF');
    got.length = 0;
    const s = open();
    s.receive(welcome('ABCDEF'));
    s.receive({ type: 'lobbyState', code: 'ABCDEF' });
    s.receive({ type: 'chatHistory', code: 'ABCDEF' });
    expect(got.map((m) => m.type)).toEqual(['welcome']);
    expect(s.sent.some((m) => m.type === 'leaveLobby')).toBe(true);
  });

  it('a join made right after connecting wins over the resumed game, without leaving the new lobby', () => {
    const { got, open } = start();
    const off = net!.onStatus((st) => {
      if (st === 'online') net!.send({ type: 'joinLobby', code: 'NEWNEW' });
    });
    const s = open();
    s.receive(welcome('ABCDEF'));
    off();
    s.receive(gameStart);
    s.receive({ type: 'lobbyState', code: 'NEWNEW' });
    expect(got.map((m) => m.type)).toEqual(['welcome', 'lobbyState']);
    expect(s.sent.map((m) => m.type)).not.toContain('leaveLobby');
  });

  it('a stale invite link does not strand the player outside the seat the server still holds', () => {
    const { got, open } = start();
    const off = net!.onStatus((st) => {
      if (st === 'online') net!.send({ type: 'joinLobby', code: 'GONEGO' });
    });
    const s = open();
    s.receive(welcome('ABCDEF'));
    off();
    s.receive(gameStart);
    s.receive({ type: 'error', code: 'notFound' });
    const again = FakeSocket.last;
    expect(again).not.toBe(s);
    again.onopen?.();
    again.receive(welcome('ABCDEF'));
    again.receive(gameStart);
    expect(got.map((m) => m.type)).toEqual(['welcome', 'error', 'welcome', 'gameStart']);
    expect(again.sent.map((m) => m.type)).not.toContain('leaveLobby');
  });

  it('a join made after the resumed lobby was shown forgets nothing', () => {
    const { got, open } = start();
    const s = open();
    s.receive(welcome('ABCDEF'));
    s.receive({ type: 'lobbyState', code: 'ABCDEF' });
    net!.send({ type: 'joinLobby', code: 'NEWNEW' }); // refused: the server keeps us where we are
    s.receive({ type: 'lobbyState', code: 'ABCDEF' });
    expect(got.filter((m) => m.type === 'lobbyState')).toHaveLength(2);
  });

  it('a left seat is left before a join sent on connect, so it does not undo that join', () => {
    const { open } = start();
    open().receive(welcome(null));
    FakeSocket.last.readyState = 3;
    net!.leaveGame('ABCDEF');
    const off = net!.onStatus((st) => {
      if (st === 'online') net!.send({ type: 'joinLobby', code: 'NEWNEW' });
    });
    const s = open();
    s.receive(welcome('ABCDEF'));
    off();
    expect(s.sent.map((m) => m.type).filter((t) => t === 'leaveLobby' || t === 'joinLobby')).toEqual(['leaveLobby', 'joinLobby']);
  });
});
