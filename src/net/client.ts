// Browser side of the multiplayer connection: one WebSocket to the relay server (src/net/protocol.ts), `hello` with a
// persistent clientId, automatic reconnects with backoff (the server puts us back into our lobby or game), keepalive
// pings with a latency estimate, and the server clock offset for countdowns. No game logic here: the lobby screen
// and the lockstep runner (src/client/mpgame.ts) listen to the messages.
import * as config from '../sim/config';
import { CloseCode, makeClientId, PING_INTERVAL_MS, PROTOCOL_VERSION, resolveServerUrl, CLIENT_ID_PATTERN } from './protocol';
import type { ClientMessage, ResumeInfo, RGB, ServerMessage } from './protocol';

export type NetStatus =
  /** not started yet */
  | 'idle'
  | 'connecting'
  /** socket open and `welcome` received */
  | 'online'
  /** lost the connection; trying again after a pause */
  | 'reconnecting'
  /** close() was called */
  | 'closed'
  /** the server runs another protocol version: the page must be reloaded */
  | 'outdated'
  /** the same clientId connected from another tab */
  | 'replaced'
  /** no server address (file:// page without ?server=) */
  | 'noServer';

const CLIENT_ID_KEY = 'borderfall.clientId';
/** Reconnect pauses (ms), then the last one forever, each with up to 30% random jitter. */
const BACKOFF_MS = [300, 1000, 2000, 4000, 8000, 12000];
/** No `welcome` this long after opening: drop the socket and try again. */
const WELCOME_TIMEOUT_MS = 8000;

let memoryClientId: string | null = null;

/** The persistent clientId (localStorage; a fresh one per tab when storage is blocked). It is your seat. */
export function loadClientId(): string {
  try {
    const v = localStorage.getItem(CLIENT_ID_KEY);
    if (v && CLIENT_ID_PATTERN.test(v)) return v;
    const id = makeClientId();
    localStorage.setItem(CLIENT_ID_KEY, id);
    return id;
  } catch {
    memoryClientId ??= makeClientId();
    return memoryClientId;
  }
}

/**
 * Build id sent in `hello`: VITE_BUILD_ID when set at build time, else a fingerprint of the protocol version and all
 * balance data (src/sim/config.ts), so clients with different rules never share a lobby. Code changes that keep
 * the balance data equal are not caught: deploy every client from one build (docs/MULTIPLAYER.md).
 */
export function clientBuildId(): string {
  const env = (import.meta as ImportMeta).env;
  if (env?.VITE_BUILD_ID) return String(env.VITE_BUILD_ID).slice(0, 64);
  let h = 0x811c9dc5;
  const text = `p${PROTOCOL_VERSION}:` + JSON.stringify(config, (_k, v) => (typeof v === 'function' ? undefined : v));
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `cfg-${(h >>> 0).toString(16)}`;
}

/** Round trips kept for the shown ping (one every PING_INTERVAL_MS). */
export const PING_SAMPLES = 5;

/** The middle value of a list (the mean of the two middle ones for an even count). */
export function middle(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The server's WebSocket URL for this page (?server=, then VITE_SERVER_URL, then same origin /ws). */
export function defaultServerUrl(): string | null {
  if (typeof location === 'undefined') return null;
  const env = (import.meta as ImportMeta).env;
  return resolveServerUrl(location, env?.VITE_SERVER_URL ?? null);
}

export interface NetIdentity {
  name: string;
  color: RGB;
}

type Listener = (msg: ServerMessage) => void;
type StatusListener = (status: NetStatus) => void;

/** One connection to the multiplayer server, kept alive until close(). */
export class NetClient {
  readonly url: string | null;
  readonly clientId: string;
  readonly build: string;
  status: NetStatus = 'idle';
  /**
   * Round trip to the server (ms): the middle of the last few pings, so one slow frame on this page (the pong waits
   * for the page to be free) does not show as lag while lasting lag still does; null before the first pong.
   */
  latencyMs: number | null = null;
  /** the shortest of those round trips (ms): about what the network alone takes; null before the first pong */
  bestLatencyMs: number | null = null;
  /** the last round trips (ms), oldest first */
  private rtts: number[] = [];
  /** serverTime ~ Date.now() + clockOffset */
  clockOffset = 0;
  /** reconnect attempts since the last welcome */
  attempts = 0;

  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private statusListeners = new Set<StatusListener>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private welcomeTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private resume: (() => ResumeInfo | null) | null = null;
  /** games and lobbies left on this page (not joined again since): the server may not have heard it */
  private leftGames = new Set<string>();
  /** the seat the last welcome put us back into, until its lobbyState or gameStart is passed on */
  private resumedCode: string | null = null;
  /** that seat's code while another join is unanswered: if the join finds nothing, we are still in the seat */
  private superseded: string | null = null;

  constructor(
    private identity: NetIdentity,
    url: string | null = defaultServerUrl(),
  ) {
    this.url = url;
    this.clientId = loadClientId();
    this.build = clientBuildId();
  }

  get online(): boolean {
    return this.status === 'online';
  }

  /** Server time now (ms), from the clock offset measured with `welcome` and every pong. */
  serverNow(): number {
    return Date.now() + this.clockOffset;
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  /** Name and colour for the next `hello`; when connected, reconnects so the server sees them. */
  setIdentity(id: NetIdentity, reconnect = false): void {
    const changed = id.name !== this.identity.name || id.color.join() !== this.identity.color.join();
    this.identity = { name: id.name, color: [...id.color] as RGB };
    if (changed && reconnect && this.ws) this.reconnectNow();
  }

  /** What to put in `hello.resume` on every (re)connect: the online game this client holds and how far it got. */
  setResume(fn: (() => ResumeInfo | null) | null): void {
    this.resume = fn;
  }

  connect(): void {
    this.stopped = false;
    if (this.ws || this.retryTimer) return;
    if (!this.url) {
      this.setStatus('noServer');
      return;
    }
    this.open();
  }

  /** Drops the socket and opens a new one at once (the server resumes our lobby or game). */
  reconnectNow(): void {
    this.stopped = false;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      try {
        ws.close(1000);
      } catch {
        /* already closed */
      }
    }
    this.attempts = 0;
    this.open();
  }

  /** Test hook: closes the socket like a network failure; the client reconnects with backoff. */
  dropForTest(): void {
    try {
      this.ws?.close(4900, 'test drop');
    } catch {
      /* closed */
    }
  }

  /** Closes for good (no reconnect). */
  close(): void {
    this.stopped = true;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      try {
        ws.close(1000);
      } catch {
        /* already closed */
      }
    }
    this.setStatus('closed');
  }

  /**
   * Leaves a game or lobby for good. Offline (or on a dead socket) the server never hears it and puts us back on the
   * next connect: then leaveLobby is sent again and nothing of that game or lobby is passed on.
   */
  leaveGame(code: string): void {
    this.leftGames.add(code);
    if (this.superseded === code) this.superseded = null;
    this.send({ type: 'leaveLobby' });
  }

  /** Sends a message when online; false when it could not be sent. */
  send(msg: ClientMessage): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || (this.status !== 'online' && msg.type !== 'hello')) return false;
    try {
      ws.send(JSON.stringify(msg));
      if (msg.type === 'joinLobby') {
        // another code asked for before the seat we were put back into was shown (an invite link): the new one wins
        // (the server leaves the old seat itself, so no leaveLobby here: it would undo this join)
        if (this.resumedCode && this.resumedCode !== msg.code) {
          this.superseded = this.resumedCode;
          this.leftGames.add(this.resumedCode);
        }
        this.resumedCode = null;
        this.leftGames.delete(msg.code); // back on purpose
      }
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------------------------- internals

  private setStatus(s: NetStatus): void {
    if (this.status === s) return;
    this.status = s;
    for (const fn of this.statusListeners) {
      try {
        fn(s);
      } catch (err) {
        console.error(err);
      }
    }
  }

  private clearTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.welcomeTimer) clearTimeout(this.welcomeTimer);
    this.pingTimer = this.retryTimer = this.welcomeTimer = null;
  }

  private open(): void {
    if (!this.url) return;
    this.setStatus(this.attempts > 0 ? 'reconnecting' : 'connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch (err) {
      console.warn('WebSocket failed', err);
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      const hello: ClientMessage = {
        type: 'hello',
        protocol: PROTOCOL_VERSION,
        name: this.identity.name,
        color: this.identity.color,
        clientId: this.clientId,
        build: this.build,
      };
      const resume = this.resume?.() ?? null;
      if (resume) hello.resume = resume;
      ws.send(JSON.stringify(hello));
      this.welcomeTimer = setTimeout(() => {
        if (this.ws === ws && this.status !== 'online') ws.close(4900);
      }, WELCOME_TIMEOUT_MS);
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws || typeof ev.data !== 'string') return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(ev.data) as ServerMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
      this.handle(msg);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      this.latencyMs = null;
      this.bestLatencyMs = null;
      this.rtts = [];
      if (this.stopped) return;
      if (ev.code === CloseCode.Version) return this.setStatus('outdated');
      if (ev.code === CloseCode.Replaced) return this.setStatus('replaced');
      if (ev.code === CloseCode.BadClient) console.warn('Server closed the connection:', ev.reason || ev.code);
      this.scheduleRetry();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer) return;
    const base = BACKOFF_MS[Math.min(this.attempts, BACKOFF_MS.length - 1)];
    this.attempts++;
    this.setStatus('reconnecting');
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped && !this.ws) this.open();
    }, base * (1 + Math.random() * 0.3));
  }

  private handle(msg: ServerMessage): void {
    if (msg.type === 'welcome') {
      if (this.welcomeTimer) clearTimeout(this.welcomeTimer);
      this.welcomeTimer = null;
      this.clockOffset = msg.serverTime - Date.now();
      this.attempts = 0;
      // Before anyone hears we are online: a join sent from a status listener must come after this leaveLobby.
      if (msg.resumed && this.leftGames.has(msg.resumed)) {
        this.ws?.send(JSON.stringify({ type: 'leaveLobby' } satisfies ClientMessage));
        msg = { ...msg, resumed: null };
      }
      this.resumedCode = msg.resumed;
      this.superseded = null;
      this.setStatus('online');
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.ping(), PING_INTERVAL_MS);
      this.ping();
    } else if ((msg.type === 'gameStart' || msg.type === 'lobbyState' || msg.type === 'chatHistory') && this.leftGames.has(msg.code)) {
      return;
    } else if (msg.type === 'pong') {
      if (typeof msg.t === 'number') {
        const rtt = Math.max(0, performance.now() - msg.t);
        this.rtts.push(rtt);
        if (this.rtts.length > PING_SAMPLES) this.rtts.shift();
        this.latencyMs = middle(this.rtts);
        this.bestLatencyMs = Math.min(...this.rtts);
        this.clockOffset = msg.serverTime + rtt / 2 - Date.now();
      }
      return;
    } else if (msg.type === 'error' && msg.code === 'version') {
      console.warn(msg.message);
    }
    if (msg.type === 'gameStart' || msg.type === 'lobbyState') {
      if (msg.code === this.resumedCode) this.resumedCode = null;
      this.superseded = null; // the join went through
    }
    // The join found no such lobby (a stale invite link), so the server still has us in the seat we ignored: take it
    // back with a new connection, which sends it all again.
    let back = false;
    if (msg.type === 'error' && this.superseded) {
      back = msg.code === 'notFound';
      if (back) this.leftGames.delete(this.superseded);
      this.superseded = null; // any other refusal: the server has left that seat
    }
    for (const fn of this.listeners) {
      try {
        fn(msg);
      } catch (err) {
        console.error('Message handler failed', msg.type, err);
      }
    }
    if (back) this.reconnectNow();
  }

  private ping(): void {
    this.send({ type: 'ping', t: performance.now() });
  }
}
