// One lobby and, after the start, its game: members, settings, the turn loop, hash votes and game-over votes.
// The server never runs the sim: it only orders intents into turns and compares the clients' hashes.

import { assignTeams, cloneSetup, mapLabel, mergeSetup } from '../src/sim/setup';

export { assignTeams };
import { MAX_TRIBE_COUNT } from '../src/sim/config';
import type { Action, GameSettings } from '../src/sim/types';
import {
  HASH_INTERVAL_TURNS,
  MAX_INTENTS_PER_TURN,
  NAME_MAX_LENGTH,
  PLAYER_COLORS,
  TEAM_NAMES,
  CHAT_HISTORY,
  isHashTurn,
} from '../src/net/protocol';
import type {
  AdminRoomInfo,
  ChatEntry,
  ChatHistoryMsg,
  ChatNoticeReason,
  ChatSendMsg,
  ErrorCode,
  GameOverReason,
  GameStartMsg,
  LobbyKind,
  LobbyPlayer,
  LobbySettings,
  LobbySettingsPatch,
  LobbyStateMsg,
  PlayerSlot,
  RGB,
  ServerMessage,
  StampedIntent,
  TeamsInfo,
} from '../src/net/protocol';
import type { ServerOptions } from './options';
import { ChatLimiter, maskChatText } from './chat';

/** What a room needs from a connection (implemented by the hub's Session). */
export interface RoomSession {
  readonly clientId: string;
  /** the connection's address (the owner's remove and mute also hold for a new clientId from it) */
  readonly ip: string;
  readonly name: string;
  readonly color: RGB;
  readonly build: string;
  room: Room | null;
  member: Member | null;
  send(msg: ServerMessage): void;
  sendRaw(text: string): void;
  /** bytes waiting in the socket's send buffer */
  buffered(): number;
}

/** What a room needs from the hub. */
export interface RoomHost {
  readonly opts: ServerOptions;
  /** the room is gone (all sessions were detached first) */
  roomClosed(room: Room): void;
  /** a session left the room (leave, kick, room closed): show it the lobby list again */
  sessionLeftRoom(session: RoomSession): void;
  /** public lobby list may have changed (player count, start) */
  roomChanged(room: Room): void;
  /** game seed (crypto random in production) */
  makeSeed(): number;
  now(): number;
  /** whether this client proved the owner code (never refused by an address the owner removed or muted) */
  isOwner(clientId: string): boolean;
}

export interface Member {
  memberId: number;
  clientId: string;
  name: string;
  color: RGB;
  /** chosen team (lobby), final team after the start; 0 = auto / none */
  team: number;
  spectator: boolean;
  session: RoomSession | null;
  /** 0 until the game starts, and for spectators */
  playerId: number;
  disconnectedAt: number | null;
  intentsThisTurn: number;
  rateWarned: boolean;
  desynced: boolean;
  /** left the running game on purpose (leaveLobby, another lobby): not resumed on reconnect, rejoin by code */
  left: boolean;
  /** when a session was last attached (the most recent seat wins on reconnect) */
  attachedAt: number;
  /** catch-up in progress: the next turn number to send (live turns wait until it is done); null = live */
  catchUpNext: number | null;
  /** steady intent budget (token bucket) */
  intentTokens: number;
  intentRefill: number;
  budgetWarnedAt: number;
  /** told once that the players' hashes disagree without a majority */
  disagreeWarned: boolean;
  /** address of the session that joined (owner remove and mute record it) */
  ip: string;
  /**
   * chat rate limit, kept by the room per clientId: a reconnect, leaving and joining again, or a new seat in the
   * same room all get this same limiter back
   */
  chatLimit: ChatLimiter;
  /** the room's chat limit for this member's address (several sockets with new clientIds share it) */
  addrLimit: ChatLimiter;
  /** last chat notice sent (a flood gets one notice now and then, not one per message) */
  chatNoticeAt: number;
}

/** A chat message the room keeps (history for joiners): the entry and the team it was written to. */
interface ChatRecord {
  entry: ChatEntry;
  /** team channel: the sender's team */
  team: number;
}

/** Chat notices to one member at most this often. */
const CHAT_NOTICE_MS = 1500;
/** A room forgets idle chat limiters of clients that are gone once it holds more than this many. */
const CHAT_LIMITERS_KEPT = 256;

/** One catch-up message carries at most about this many bytes of turns, or this many non-empty turns. */
export const CATCHUP_CHUNK_BYTES = 512 * 1024;
export const CATCHUP_CHUNK_TURNS = 5000;
/** The next catch-up chunk is sent only while the socket's send buffer holds less than this. */
const CATCHUP_LOW_WATER = 1024 * 1024;
/** Chunks per pump (one pump per turn and per sweep). */
const CATCHUP_CHUNKS_PER_PUMP = 4;

/** A non-empty turn, serialized once as `{"n":..,"intents":[..]}` (empty turns are only counted). */
interface LoggedTurn {
  n: number;
  json: string;
}

export type RoomPhase = 'lobby' | 'running' | 'over';

export type RoomError = { code: ErrorCode; message: string } | null;
const err = (code: ErrorCode, message: string): RoomError => ({ code, message });

interface HashDecision {
  hash: number | null;
  agreeing: number;
  total: number;
}

/** Keep at most this many decided hash turns (late reports for older turns are ignored). */
const MAX_DECIDED = 2000;

// ------------------------------------------------------------------------------------------------ pure helpers

function colorDist(a: RGB, b: RGB): number {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

/** Two player colours closer than this (sum of channel differences) count as the same colour. */
const COLOR_CLASH = 100;

/** Humans in seat order; a colour too close to an earlier player's is replaced by a free palette colour. */
export function resolveColors(colors: RGB[]): RGB[] {
  const out: RGB[] = [];
  for (const c of colors) {
    if (out.every((o) => colorDist(o, c) > COLOR_CLASH)) {
      out.push(c);
      continue;
    }
    const free = PLAYER_COLORS.find((p) => out.every((o) => colorDist(o, p) > COLOR_CLASH));
    out.push(free ? ([...free] as RGB) : c);
  }
  return out;
}

function uniqueName(name: string, taken: string[]): string {
  if (!taken.includes(name)) return name;
  for (let k = 2; k < 100; k++) {
    const suffix = ` ${k}`;
    const n = name.slice(0, NAME_MAX_LENGTH - suffix.length) + suffix;
    if (!taken.includes(n)) return n;
  }
  return name;
}

// ------------------------------------------------------------------------------------------------ room

export class Room {
  readonly code: string;
  readonly isPublic: boolean;
  settings: LobbySettings;
  phase: RoomPhase = 'lobby';
  members: Member[] = [];
  hostMemberId = -1;
  startsAt: number | null = null;
  /** client build of this room (first member that sent one); '' = unknown */
  build = '';
  readonly createdAt: number;
  /** for public lobbies: called before the start to fill in the AI count etc. */
  publicFill: ((settings: LobbySettings, humans: number) => LobbySettings) | null = null;
  /** public lobbies: which kind (the hub keeps one of each open); null for private lobbies */
  publicKind: LobbyKind | null = null;

  private readonly host: RoomHost;
  private nextMemberId = 1;
  private kicked = new Set<string>();
  /** owner mutes: clientId -> server time the mute ends (a rejoin keeps it) */
  private readonly mutes = new Map<string, number>();
  /**
   * The owner's remove and mute also hold for the address they were made at: a new clientId from it (a private window,
   * cleared site data) is refused, or starts muted. Members already in the room from that address are not touched.
   */
  private readonly kickedIps = new Set<string>();
  private readonly muteIps = new Map<string, number>();
  /** chat limiters per clientId and per address, kept for the room's life (leaving and joining again keeps them) */
  private readonly chatLimits = new Map<string, ChatLimiter>();
  private readonly addrLimits = new Map<string, ChatLimiter>();

  /** address that created this private lobby (per-address room limit); '' for public lobbies */
  creatorIp = '';

  // game
  private startInfo: Omit<GameStartMsg, 'yourPlayerId' | 'turnsPlayed'> | null = null;
  /** turns sent so far (the next turn number) */
  turnCount = 0;
  /** non-empty turns only, already serialized (append-only): catch-ups are cut from it without re-encoding */
  private readonly turnLog: LoggedTurn[] = [];
  /** bytes held by turnLog */
  logBytes = 0;
  private pending: StampedIntent[] = [];
  private loopStart = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private hashes = new Map<number, Map<number, number>>();
  private decided = new Map<number, HashDecision>();
  private overVotes = new Map<number, number>();
  startedAt = 0;
  private emptySince: number | null = null;
  /** private games: the host paused the game (no turns are sent until it resumes) */
  paused = false;
  private pausedAt = 0;
  private pauseChangedAt = -Infinity;
  /** when the host's seat was last seen without a connection during the game (null = connected) */
  private hostGoneSince: number | null = null;
  private overAt = 0;
  private overReason: GameOverReason = 'finished';
  /** finished private game its host may still continue (continueAfterEnd) */
  private continuable = false;
  /** the host continued the game after it ended: game-over reports are ignored from then on */
  continued = false;
  winner = 0;
  closed = false;
  /** the last CHAT_HISTORY chat messages */
  private chatLog: ChatRecord[] = [];
  private nextChatId = 1;

  constructor(host: RoomHost, code: string, isPublic: boolean, settings: LobbySettings) {
    this.host = host;
    this.code = code;
    this.isPublic = isPublic;
    this.settings = { ...settings };
    this.createdAt = host.now();
  }

  // ---------------------------------------------------------------------------------------------- queries

  get players(): Member[] {
    return this.members.filter((m) => !m.spectator);
  }
  get spectators(): Member[] {
    return this.members.filter((m) => m.spectator);
  }
  memberByClientId(clientId: string): Member | undefined {
    return this.members.find((m) => m.clientId === clientId);
  }
  /** Seconds since start, players connected etc. for /health and logs. */
  connectedPlayers(): number {
    return this.players.filter((m) => m.session).length;
  }

  // ---------------------------------------------------------------------------------------------- membership

  /** A session joins (or rejoins with its clientId). */
  join(session: RoomSession, spectate: boolean, haveTurns = 0): RoomError {
    if (this.closed) return err('notFound', 'No lobby with that code');
    // A finished game takes back only a seat that lost its connection (not a new joiner, not one that left).
    if (this.phase === 'over' && !this.resumable(session.clientId)) return err('started', 'That game is over');
    // Removed by the host (lobby) or the owner (also from a running game, where the seat stays): no way back in.
    if (this.kicked.has(session.clientId)) return err('kicked', this.phase === 'lobby' ? 'You were removed from this lobby' : 'You were removed from this game');
    const existing = this.memberByClientId(session.clientId);
    if (existing) {
      this.attach(existing, session, haveTurns);
      return null;
    }
    const owner = this.host.isOwner(session.clientId);
    if (!owner && session.ip && this.kickedIps.has(session.ip)) {
      return err('kicked', this.phase === 'lobby' ? 'You were removed from this lobby' : 'You were removed from this game');
    }
    if (this.build && session.build && this.build !== session.build) {
      return err('version', 'This lobby runs a different version of the game: reload the page');
    }
    const asSpectator = spectate || this.phase === 'running';
    if (!asSpectator && this.players.length >= this.settings.maxPlayers) return err('full', 'The lobby is full');
    if (this.members.length >= this.settings.maxPlayers + 64) return err('full', 'Too many spectators');

    const m: Member = {
      memberId: this.nextMemberId++,
      clientId: session.clientId,
      name: uniqueName(session.name, this.members.map((x) => x.name)),
      color: session.color,
      team: 0,
      spectator: asSpectator,
      session: null,
      playerId: 0,
      disconnectedAt: null,
      intentsThisTurn: 0,
      rateWarned: false,
      desynced: false,
      left: false,
      attachedAt: 0,
      catchUpNext: null,
      intentTokens: this.host.opts.intentBurst,
      intentRefill: this.host.now(),
      budgetWarnedAt: -Infinity,
      disagreeWarned: false,
      ip: session.ip,
      chatLimit: this.limiter(this.chatLimits, session.clientId, this.host.opts.chatBurst),
      addrLimit: this.limiter(this.addrLimits, session.ip, this.host.opts.chatAddressBurst),
      chatNoticeAt: -Infinity,
    };
    if (!owner && session.ip) {
      const until = this.muteIps.get(session.ip);
      if (until !== undefined && until > this.host.now() && (this.mutes.get(m.clientId) ?? 0) < until) this.mutes.set(m.clientId, until);
    }
    this.members.push(m);
    if (!this.build && session.build) this.build = session.build;
    if (!this.isPublic && this.hostMemberId < 0 && !m.spectator) this.hostMemberId = m.memberId;
    const publicPlayer = this.phase === 'lobby' && this.isPublic && !m.spectator;
    if (publicPlayer) {
      if (this.startsAt === null) this.startsAt = this.host.now() + this.host.opts.publicStartMs;
      this.refreshPublicSettings();
    }
    this.attach(m, session, haveTurns);
    if (publicPlayer && this.players.length >= this.settings.maxPlayers) this.startGame();
    this.host.roomChanged(this);
    return null;
  }

  private attach(m: Member, session: RoomSession, haveTurns = 0): void {
    if (m.session && m.session !== session) {
      const old = m.session;
      old.room = null;
      old.member = null;
    }
    m.session = session;
    m.disconnectedAt = null;
    m.left = false;
    m.attachedAt = this.host.now();
    // a rejoin replays the game from the turns (the client's Reload after a desync): its hashes count again
    m.desynced = false;
    session.room = this;
    session.member = m;
    if (this.phase === 'lobby') {
      this.broadcastLobby();
    } else {
      this.sendGameStart(m, haveTurns);
      // Always, paused or not: a kept client may still show an old pause, and a reloaded one needs the host's id.
      session.send(this.pauseStateMsg(this.paused ? this.pausedBy : 0));
      if (this.phase === 'running') this.broadcastPresence();
      else session.send(this.gameOverMsg());
    }
    this.sendChatHistory(m);
  }

  /** The session is already this member's (joinLobby for the room you are in): resend the lobby state only. */
  refresh(m: Member): void {
    if (this.phase !== 'lobby' || !m.session) return;
    m.session.send(this.lobbyStateFor(m));
  }

  /** Whether this member is one a reconnect should put back (not a seat the player left on purpose). */
  resumable(clientId: string): Member | null {
    if (this.closed) return null;
    const m = this.memberByClientId(clientId);
    return m && !m.left && !this.kicked.has(clientId) ? m : null;
  }

  /** The socket closed (the seat stays: reconnect with the same clientId). */
  disconnected(session: RoomSession): void {
    const m = session.member;
    session.room = null;
    session.member = null;
    if (!m || m.session !== session) return;
    m.session = null;
    m.disconnectedAt = this.host.now();
    m.catchUpNext = null;
    if (this.phase === 'lobby') {
      if (m.spectator) this.removeMember(m);
      else this.broadcastLobby();
    } else if (this.phase === 'running') {
      if (m.spectator) this.removeMember(m);
      else this.broadcastPresence();
    }
  }

  /** leaveLobby: before the start the place is given up; in a game the seat stays (rejoin by code). */
  leave(session: RoomSession): void {
    const m = session.member;
    session.room = null;
    session.member = null;
    if (!m || m.session !== session) return;
    m.session = null;
    m.disconnectedAt = this.host.now();
    m.catchUpNext = null;
    if (this.phase === 'lobby' || m.spectator) this.removeMember(m);
    else {
      // Also after the end: a seat left on purpose is not resumed when the host continues the game.
      m.left = true;
      if (this.phase === 'running') this.broadcastPresence();
    }
    this.host.sessionLeftRoom(session);
    // Every player left on purpose: nobody will come back to this game, end it now (a disconnect keeps the grace).
    if (this.phase === 'running' && this.players.every((p) => p.left)) {
      this.host.opts.log(`game ${this.code}: every player left`);
      this.finish('abandoned', 0);
      this.close('');
    }
  }

  private removeMember(m: Member): void {
    const i = this.members.indexOf(m);
    if (i < 0) return;
    this.members.splice(i, 1);
    if (m.session) {
      const s = m.session;
      m.session = null;
      s.room = null;
      s.member = null;
      this.host.sessionLeftRoom(s);
    }
    if (this.phase !== 'lobby') {
      if (this.phase === 'running') this.broadcastPresence();
      return;
    }
    if (!this.isPublic && m.memberId === this.hostMemberId) {
      const next = this.players[0];
      this.hostMemberId = next ? next.memberId : -1;
    }
    if (this.isPublic) {
      if (this.players.length === 0) this.startsAt = null;
      this.refreshPublicSettings();
    } else if (this.players.length === 0) {
      this.close('The lobby was closed');
      return;
    }
    this.broadcastLobby();
    this.host.roomChanged(this);
  }

  // ---------------------------------------------------------------------------------------------- host controls

  updateSettings(m: Member, patch: LobbySettingsPatch): RoomError {
    if (this.isPublic) return err('notAllowed', 'Public lobby settings are fixed');
    if (m.memberId !== this.hostMemberId) return err('notHost', 'Only the host can change the settings');
    if (this.phase !== 'lobby') return err('started', 'The game has already started');
    const next = mergeSetup(this.settings, patch);
    if (patch.maxPlayers !== undefined) next.maxPlayers = patch.maxPlayers;
    if (next.maxPlayers > this.host.opts.maxPlayersPerLobby) {
      return err('badMessage', `At most ${this.host.opts.maxPlayersPerLobby} players`);
    }
    if (next.maxPlayers < this.players.length) return err('badMessage', 'More players are already in the lobby');
    this.settings = next;
    for (const x of this.members) {
      if (next.mode !== 'teams' || x.team > next.teamCount) x.team = 0;
    }
    this.broadcastLobby();
    return null;
  }

  setTeam(m: Member, team: number): RoomError {
    if (this.phase !== 'lobby') return err('started', 'The game has already started');
    if (this.settings.mode !== 'teams') return err('notAllowed', 'This is not a teams game');
    if (m.spectator) return err('notAllowed', 'Spectators have no team');
    if (team > this.settings.teamCount) return err('badMessage', 'No such team');
    m.team = team;
    this.broadcastLobby();
    return null;
  }

  kick(m: Member, memberId: number): RoomError {
    if (this.isPublic) return err('notAllowed', 'Public lobbies have no host');
    if (m.memberId !== this.hostMemberId) return err('notHost', 'Only the host can kick');
    if (this.phase !== 'lobby') return err('started', 'The game has already started');
    if (memberId === m.memberId) return err('notAllowed', 'You cannot kick yourself');
    const target = this.members.find((x) => x.memberId === memberId);
    if (!target) return err('notFound', 'No such player');
    this.kicked.add(target.clientId);
    target.session?.send({ type: 'kicked', reason: 'The host removed you from the lobby' });
    this.removeMember(target);
    return null;
  }

  requestStart(m: Member): RoomError {
    if (this.isPublic) return err('notAllowed', 'Public lobbies start on their own');
    if (m.memberId !== this.hostMemberId) return err('notHost', 'Only the host can start the game');
    if (this.phase !== 'lobby') return err('started', 'The game has already started');
    this.startGame();
    return null;
  }

  // ---------------------------------------------------------------------------------------------- owner powers

  /** Whether this member may not send chat now (owner mute). The chat reads this; unknown members are not muted. */
  isMuted(memberId: number): boolean {
    return this.muteLeftMs(memberId) > 0;
  }

  /** ms of mute left for this member (0 = not muted). */
  muteLeftMs(memberId: number): number {
    const m = this.members.find((x) => x.memberId === memberId);
    if (!m) return 0;
    const until = this.mutes.get(m.clientId);
    if (until === undefined) return 0;
    const left = until - this.host.now();
    if (left <= 0) {
      this.mutes.delete(m.clientId);
      return 0;
    }
    return left;
  }

  /** Owner: mutes a member for `minutes` (0 = lifts it), by clientId and by the address it joined from. */
  muteMember(memberId: number, minutes: number): RoomError {
    const m = this.members.find((x) => x.memberId === memberId);
    if (!m) return err('notFound', 'No such player in that game');
    if (minutes <= 0) {
      this.mutes.delete(m.clientId);
      if (m.ip) this.muteIps.delete(m.ip);
    } else {
      const until = this.host.now() + minutes * 60_000;
      this.mutes.set(m.clientId, until);
      if (m.ip) this.muteIps.set(m.ip, until);
    }
    return null;
  }

  /**
   * Owner: removes a member from the lobby or game for good (a plain `kicked` note; joining again is refused). In a
   * running game a player's seat stays (the nation keeps its land, nobody controls it), like a player who left.
   */
  removeByOwner(memberId: number, ownerClientId: string): RoomError {
    if (this.closed || this.phase === 'over') return err('notAllowed', 'That game is over');
    const m = this.members.find((x) => x.memberId === memberId);
    if (!m) return err('notFound', 'No such player in that game');
    if (m.clientId === ownerClientId) return err('notAllowed', 'You cannot remove yourself');
    this.kicked.add(m.clientId);
    if (m.ip) this.kickedIps.add(m.ip);
    const s = m.session;
    if (s) {
      s.send({ type: 'kicked', reason: 'You were removed from this game' });
      this.leave(s);
      return null;
    }
    if (this.phase === 'lobby' || m.spectator) this.removeMember(m);
    else {
      m.left = true;
      this.broadcastPresence();
      if (this.players.every((p) => p.left)) {
        this.finish('abandoned', 0);
        this.close('');
      }
    }
    return null;
  }

  /** Sends one message to every connected member (players and spectators); returns how many got it. */
  broadcastAll(msg: ServerMessage): number {
    const text = JSON.stringify(msg);
    let n = 0;
    for (const m of this.members) {
      if (!m.session) continue;
      m.session.sendRaw(text);
      n++;
    }
    return n;
  }

  /** Sends to one member; false when nobody is connected on that seat. */
  sendTo(memberId: number, msg: ServerMessage): boolean {
    const m = this.members.find((x) => x.memberId === memberId);
    if (!m?.session) return false;
    m.session.send(msg);
    return true;
  }

  /** The room as the owner's Games list shows it. */
  adminInfo(now: number): AdminRoomInfo {
    const since = this.phase === 'lobby' ? this.createdAt : this.startedAt;
    return {
      code: this.code,
      phase: this.phase,
      isPublic: this.isPublic,
      mode: this.settings.mode,
      map: mapLabel(this.settings.map),
      players: this.players.length,
      connected: this.connectedPlayers(),
      spectators: this.spectators.filter((m) => m.session).length,
      minutes: Math.max(0, Math.floor((now - since) / 60_000)),
      turn: this.turnCount,
      paused: this.paused,
      members: this.members.map((m) => ({
        memberId: m.memberId,
        name: m.name,
        playerId: m.playerId,
        spectator: m.spectator,
        connected: m.session !== null,
        left: m.left,
        mutedMinutes: Math.ceil(this.muteLeftMs(m.memberId) / 60_000),
      })),
    };
  }

  // ---------------------------------------------------------------------------------------------- start

  private refreshPublicSettings(): void {
    if (this.publicFill) this.settings = this.publicFill(this.settings, Math.max(1, this.players.length));
  }

  /** Freezes the roster and starts the turn loop. Returns false when nobody connected could play. */
  startGame(): boolean {
    if (this.phase !== 'lobby') return false;
    const now = this.host.now();
    if (this.isPublic) {
      // Places of players who dropped are not kept in a public game.
      for (const m of this.players.filter((x) => !x.session)) this.removeMember(m);
    }
    const players = this.players;
    if (players.length === 0 || !players.some((m) => m.session)) {
      if (this.isPublic) this.startsAt = null;
      return false;
    }
    if (this.isPublic) this.refreshPublicSettings();
    const s = this.settings;
    const colors = resolveColors(players.map((m) => m.color));
    const teamsMode = s.mode === 'teams';
    const byPlayer = teamsMode ? assignTeams(players.map((m) => m.team), s.aiCount, s.teamCount) : null;
    const slots: PlayerSlot[] = players.map((m, i) => {
      m.playerId = i + 1;
      m.color = colors[i];
      m.team = byPlayer ? byPlayer[i + 1] : 0;
      return { playerId: i + 1, name: m.name, color: colors[i], team: m.team };
    });
    const teams: TeamsInfo | null = byPlayer
      ? { count: s.teamCount, names: TEAM_NAMES.slice(0, s.teamCount), byPlayer }
      : null;
    const { maxPlayers: _seats, ...setup } = cloneSetup(s);
    const settings: GameSettings = {
      ...setup,
      seed: this.host.makeSeed(),
      playerName: slots[0].name,
      playerColor: slots[0].color,
      humanPlayer: true,
      humans: slots.map((p) => ({ name: p.name, color: [...p.color] as RGB, team: p.team })),
    };
    this.startInfo = {
      type: 'gameStart',
      code: this.code,
      mode: s.mode,
      settings,
      playerSlots: slots,
      teams,
      startTurn: 0,
      turnMs: this.host.opts.turnMs,
      hashInterval: HASH_INTERVAL_TURNS,
    };
    this.phase = 'running';
    this.startsAt = null;
    this.startedAt = now;
    for (const m of this.members) if (m.session) this.sendGameStart(m);
    this.broadcastPresence();
    // team chat opens with the teams: everyone gets the channels they may use now
    for (const m of this.members) this.sendChatHistory(m);
    this.loopStart = now + this.host.opts.firstTurnDelayMs;
    this.scheduleNext();
    this.host.opts.log(`game ${this.code} started: ${players.length} players, ${s.mode}, ${mapLabel(s.map)}`);
    this.host.roomChanged(this);
    return true;
  }

  /**
   * gameStart, then (when the game already ran) the catch-up from the turn the client says it has: in chunks of
   * about CATCHUP_CHUNK_BYTES, each sent only once the socket has drained (pumpCatchUp), cut from the serialized log.
   * Live turns wait until the catch-up has reached them.
   */
  private sendGameStart(m: Member, haveTurns = 0): void {
    if (!this.startInfo || !m.session) return;
    const n = this.turnCount;
    m.session.send({ ...this.startInfo, yourPlayerId: m.spectator ? 0 : m.playerId, turnsPlayed: n });
    const from = Math.max(0, Math.min(Math.floor(haveTurns), n));
    m.catchUpNext = from < n ? from : null;
    this.pumpCatchUp(m);
  }

  /** Index in turnLog of the first logged turn with n >= turn. */
  private logIndex(turn: number): number {
    let lo = 0;
    let hi = this.turnLog.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.turnLog[mid].n < turn) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Sends the next catch-up chunks while the member's socket has room; the member goes live when done. */
  private pumpCatchUp(m: Member): void {
    const s = m.session;
    if (!s) {
      m.catchUpNext = null;
      return;
    }
    for (let k = 0; k < CATCHUP_CHUNKS_PER_PUMP && m.catchUpNext !== null; k++) {
      if (s.buffered() >= CATCHUP_LOW_WATER) return;
      const from = m.catchUpNext;
      let i = this.logIndex(from);
      const parts: string[] = [];
      let bytes = 0;
      while (i < this.turnLog.length && bytes < CATCHUP_CHUNK_BYTES && parts.length < CATCHUP_CHUNK_TURNS) {
        const t = this.turnLog[i++];
        parts.push(t.json);
        bytes += t.json.length + 1;
      }
      const to = i < this.turnLog.length ? this.turnLog[i].n : this.turnCount;
      s.sendRaw(`{"type":"catchUp","fromTurn":${from},"toTurn":${to},"turns":[${parts.join(',')}]}`);
      m.catchUpNext = to < this.turnCount ? to : null;
    }
  }

  // ---------------------------------------------------------------------------------------------- turn loop

  private scheduleNext(): void {
    const due = this.loopStart + this.turnCount * this.host.opts.turnMs;
    const delay = Math.max(0, due - this.host.now());
    this.timer = setTimeout(() => this.onTimer(), delay);
  }

  private onTimer(): void {
    this.timer = null;
    if (this.phase !== 'running' || this.paused) return;
    const turnMs = this.host.opts.turnMs;
    const now = this.host.now();
    let behind = Math.floor((now - this.loopStart) / turnMs) + 1 - this.turnCount;
    if (behind > 20) {
      // The process stalled (sleep, long GC): continue from now instead of sending a burst.
      this.loopStart = now - this.turnCount * turnMs;
      behind = 1;
    }
    for (let i = 0; i < Math.max(1, behind) && this.phase === 'running'; i++) this.endTurn();
    if (this.phase === 'running') this.scheduleNext();
  }

  /** Closes the current turn and sends it to everyone. */
  endTurn(): void {
    const n = this.turnCount;
    const intents = this.pending;
    this.pending = [];
    this.turnCount = n + 1;
    const body = JSON.stringify(intents);
    if (intents.length > 0) {
      const json = `{"n":${n},"intents":${body}}`;
      this.turnLog.push({ n, json });
      this.logBytes += json.length + 16;
    }
    for (const m of this.members) {
      m.intentsThisTurn = 0;
      m.rateWarned = false;
    }
    const text = `{"type":"turn","n":${n},"intents":${body}}`;
    for (const m of this.members) {
      if (!m.session) continue;
      if (m.catchUpNext === null) m.session.sendRaw(text);
      else this.pumpCatchUp(m);
    }
    if (n % HASH_INTERVAL_TURNS === 0) {
      for (const t of [...this.hashes.keys()]) if (t + this.host.opts.hashGraceTurns <= n) this.decideHash(t);
    }
  }

  intent(m: Member, action: Action, isAdmin = false): RoomError {
    // Owner console: only from a session that proved the code (server/admin.ts); dropped from anyone else.
    if (action.type === 'admin' && !isAdmin) return err('notAllowed', 'Not allowed');
    if (action.type === 'continueGame') {
      if (m.spectator || m.playerId <= 0 || this.isPublic || m.memberId !== this.hostMemberId) {
        return err('notHost', 'Only the host can continue the game');
      }
      if (this.phase === 'over') return this.continueAfterEnd(m, action);
    }
    if (this.phase !== 'running') return err('notAllowed', 'The game is not running');
    // The owner watching as a spectator may send console actions (stamped player 0) and nothing else.
    if ((m.spectator || m.playerId <= 0) && !(action.type === 'admin' && isAdmin)) return err('notAllowed', 'Spectators cannot act');
    if (this.paused) return err('notAllowed', 'The game is paused');
    if (action.type === 'startNow' && (this.isPublic || m.memberId !== this.hostMemberId)) {
      return err('notAllowed', 'Only the host can end the spawn phase early');
    }
    if (m.intentsThisTurn >= MAX_INTENTS_PER_TURN) {
      if (m.rateWarned) return null;
      m.rateWarned = true;
      return err('rateLimit', `At most ${MAX_INTENTS_PER_TURN} actions per turn: extra ones were dropped`);
    }
    const o = this.host.opts;
    const now = this.host.now();
    m.intentTokens = Math.min(o.intentBurst, m.intentTokens + (Math.max(0, now - m.intentRefill) / 1000) * o.intentsPerSecond);
    m.intentRefill = now;
    const full = this.logBytes >= o.maxGameLogBytes;
    if (m.intentTokens < 1 || full) {
      if (now - m.budgetWarnedAt < 2000) return null;
      m.budgetWarnedAt = now;
      return err('rateLimit', full ? 'This game has reached its size limit: no more actions are accepted' : 'Too many actions: slow down');
    }
    m.intentTokens--;
    m.intentsThisTurn++;
    this.pending.push({ playerId: m.playerId, action });
    return null;
  }

  /**
   * The host continues a private game the majority ended ('finished'), within continueWindowMs: turns run again with
   * the continueGame intent in the next turn, and everyone hears `gameContinued`.
   */
  private continueAfterEnd(m: Member, action: Action): RoomError {
    const now = this.host.now();
    if (!this.continuable || now - this.overAt > this.host.opts.continueWindowMs) return err('notAllowed', 'This game can no longer be continued');
    this.phase = 'running';
    this.continued = true;
    this.continuable = false;
    this.overVotes.clear();
    this.emptySince = null;
    this.paused = false;
    m.intentsThisTurn++;
    this.pending.push({ playerId: m.playerId, action });
    this.loopStart = now - this.turnCount * this.host.opts.turnMs;
    if (!this.timer) this.scheduleNext();
    const msg: ServerMessage = { type: 'gameContinued', by: m.playerId, turn: this.turnCount };
    for (const x of this.members) x.session?.send(msg);
    this.host.opts.log(`game ${this.code} continued by player ${m.playerId} at turn ${this.turnCount}`);
    return null;
  }

  // ---------------------------------------------------------------------------------------------- pause

  /** Player id of the host (who may pause), 0 for public games or when the host seat is gone. */
  hostPlayerId(): number {
    if (this.isPublic) return 0;
    return this.members.find((x) => x.memberId === this.hostMemberId && !x.spectator)?.playerId ?? 0;
  }

  /** setPause: only the host of a private game, while it runs; at most one change per pauseToggleMs. */
  setPause(m: Member, paused: boolean): RoomError {
    if (this.phase !== 'running') return err('notAllowed', 'The game is not running');
    if (this.isPublic) return err('notAllowed', 'Public games have no host: they cannot be paused');
    if (m.spectator || m.memberId !== this.hostMemberId) return err('notHost', 'Only the host can pause or resume the game');
    if (paused === this.paused) {
      m.session?.send(this.pauseStateMsg(this.pausedBy));
      return null;
    }
    if (this.host.now() - this.pauseChangedAt < this.host.opts.pauseToggleMs) {
      return err('rateLimit', 'Wait a moment before pausing or resuming again');
    }
    this.applyPause(paused, m.playerId);
    return null;
  }

  private pausedBy = 0;

  private pauseStateMsg(by: number): ServerMessage {
    return { type: 'pauseState', paused: this.paused, by, host: this.hostPlayerId() };
  }

  /** Stops or restarts the turn loop and tells everyone. by = player id, 0 = the server. */
  private applyPause(paused: boolean, by: number): void {
    if (this.phase !== 'running' || paused === this.paused) return;
    const now = this.host.now();
    this.pauseChangedAt = now;
    this.paused = paused;
    this.pausedBy = by;
    if (paused) {
      this.pausedAt = now;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    } else {
      // Continue from now: no burst of the turns the pause skipped.
      this.loopStart = now - this.turnCount * this.host.opts.turnMs;
      if (!this.timer) this.scheduleNext();
    }
    this.host.opts.log(`game ${this.code} ${paused ? 'paused' : 'resumed'} by ${by || 'the server'} at turn ${this.turnCount}`);
    this.broadcastPause(by);
  }

  private broadcastPause(by: number): void {
    const msg = this.pauseStateMsg(by);
    for (const m of this.members) m.session?.send(msg);
  }

  /** Running private games: hand the host role on when the host stays away; end pauses that ran too long. */
  private sweepHost(now: number): void {
    if (this.isPublic) return;
    const o = this.host.opts;
    const hostM = this.members.find((x) => x.memberId === this.hostMemberId);
    if (hostM && hostM.session) this.hostGoneSince = null;
    else {
      if (this.hostGoneSince === null) this.hostGoneSince = now;
      if (now - this.hostGoneSince >= o.pauseHostGoneMs) {
        const next = this.players.find((p) => p !== hostM && p.session && !p.left);
        if (next) {
          this.hostMemberId = next.memberId;
          this.hostGoneSince = null;
          this.host.opts.log(`game ${this.code}: host role passed to player ${next.playerId}`);
        }
        if (this.paused) this.applyPause(false, 0);
        else if (next) this.broadcastPause(0);
      }
    }
    if (this.paused && now - this.pausedAt >= o.pauseMaxMs) this.applyPause(false, 0);
  }

  // ---------------------------------------------------------------------------------------------- hashes

  hash(m: Member, turn: number, hash: number): RoomError {
    if (this.phase === 'lobby') return err('notAllowed', 'The game has not started');
    if (turn >= this.turnCount) return err('badMessage', 'Hash for a turn that was not sent yet');
    if (!isHashTurn(turn)) return err('badMessage', `Hashes are for turns n with (n + 1) % ${HASH_INTERVAL_TURNS} === 0`);
    if (m.desynced) return null;
    const d = this.decided.get(turn);
    if (d) {
      this.compare(m, turn, hash, d);
      return null;
    }
    let map = this.hashes.get(turn);
    if (!map) {
      map = new Map();
      this.hashes.set(turn, map);
    }
    map.set(m.memberId, hash);
    // Decide early once every connected player reported; when they disagree without a majority, also wait for the
    // spectators in sync (tie-breakers), else the grace period decides.
    const voters = this.players.filter((p) => p.session && !p.desynced);
    if (voters.length === 0 || !voters.every((p) => map.has(p.memberId))) return null;
    const hs = voters.map((p) => map.get(p.memberId) as number);
    const agree = Math.max(...hs.map((h) => hs.filter((x) => x === h).length));
    const specs = this.spectators.filter((x) => x.session && !x.desynced);
    if (agree * 2 > hs.length || specs.every((x) => map.has(x.memberId))) this.decideHash(turn);
    return null;
  }

  /**
   * The players' majority hash for a turn. Without a strict majority among the players (e.g. a 2-player game where
   * the two disagree), connected spectators that are in sync break the tie: a hash that a strict majority of players
   * and spectators together share, and at least one spectator holds, wins.
   */
  private decideHash(turn: number): void {
    const map = this.hashes.get(turn);
    this.hashes.delete(turn);
    if (!map) return;
    const playerHashes: number[] = [];
    const specHashes: number[] = [];
    for (const [memberId, h] of map) {
      const m = this.members.find((x) => x.memberId === memberId);
      if (!m || m.desynced) continue;
      if (!m.spectator) playerHashes.push(h);
      else if (m.session) specHashes.push(h);
    }
    if (playerHashes.length === 0) return;
    const top = (list: number[]): [number, number] => {
      const counts = new Map<number, number>();
      for (const h of list) counts.set(h, (counts.get(h) ?? 0) + 1);
      let best = list[0];
      let bestCount = 0;
      for (const [h, c] of counts) {
        if (c > bestCount) {
          best = h;
          bestCount = c;
        }
      }
      return [best, bestCount];
    };
    let [best, bestCount] = top(playerHashes);
    let total = playerHashes.length;
    let majority: number | null = bestCount * 2 > total ? best : null;
    if (majority === null && specHashes.length > 0) {
      const all = playerHashes.concat(specHashes);
      [best, bestCount] = top(all);
      if (bestCount * 2 > all.length && specHashes.includes(best)) {
        majority = best;
        total = all.length;
      }
    }
    const d: HashDecision = { hash: majority, agreeing: majority === null ? 0 : bestCount, total };
    this.decided.set(turn, d);
    if (this.decided.size > MAX_DECIDED) {
      const oldest = this.decided.keys().next().value;
      if (oldest !== undefined) this.decided.delete(oldest);
    }
    for (const [memberId, h] of map) {
      const m = this.members.find((x) => x.memberId === memberId);
      if (m) this.compare(m, turn, h, d);
    }
  }

  private compare(m: Member, turn: number, hash: number, d: HashDecision): void {
    if (m.desynced || hash === d.hash) return;
    if (d.hash === null) {
      // No majority: nobody can tell who is right (one false report is enough in a 2-player game). Say so once,
      // softly, and keep checking later turns: a later majority (a spectator joins, a third player) decides.
      if (d.total < 2 || m.disagreeWarned) return;
      m.disagreeWarned = true;
      m.session?.send({
        type: 'desync',
        turn,
        yourHash: hash,
        majorityHash: null,
        agreeing: 0,
        total: d.total,
        details: 'The players disagree about the game state and there is no majority to tell who is right.',
      });
      this.host.opts.log(`game ${this.code}: no hash majority at turn ${turn}`);
      return;
    }
    m.desynced = true;
    m.session?.send({
      type: 'desync',
      turn,
      yourHash: hash,
      majorityHash: d.hash,
      agreeing: d.agreeing,
      total: d.total,
      details: 'Your game state differs from the other players: what you see may be wrong. Reload to rejoin.',
    });
    this.host.opts.log(`game ${this.code}: desync of member ${m.memberId} at turn ${turn}`);
  }

  // ---------------------------------------------------------------------------------------------- end

  /**
   * A player's sim says the game is over. Every seated player in sync counts (also one that dropped less than
   * voteAbsentMs ago; not one that left on purpose): the game ends when a strict majority reports the same winner,
   * and with 2 or more such players at least 2 must agree, so one client can't end a game for everyone.
   */
  reportGameOver(m: Member, turn: number, winner: number): RoomError {
    if (this.phase !== 'running') return null;
    // A continued game never ends by victory again (the sims keep the first result).
    if (this.continued) return null;
    if (m.spectator || m.desynced) return null;
    if (turn >= this.turnCount) return err('badMessage', 'Game over for a turn that was not sent yet');
    const s = this.startInfo?.settings;
    const maxId = s ? (s.humans?.length ?? 1) + s.aiCount + (s.tribeCount >= 0 ? s.tribeCount : MAX_TRIBE_COUNT) : 0;
    if (winner > maxId) return err('badMessage', 'No such player');
    this.overVotes.set(m.memberId, winner);
    this.tallyGameOver(this.host.now());
    return null;
  }

  /** Ends the game when the votes are enough. Also run by sweep: an absent player stops counting after a while. */
  private tallyGameOver(now: number): void {
    const voters = this.players.filter(
      (p) =>
        !p.desynced &&
        (p.session || this.overVotes.has(p.memberId) || (!p.left && p.disconnectedAt !== null && now - p.disconnectedAt < this.host.opts.voteAbsentMs)),
    );
    const tally = new Map<number, number>();
    for (const p of voters) {
      const w = this.overVotes.get(p.memberId);
      if (w !== undefined) tally.set(w, (tally.get(w) ?? 0) + 1);
    }
    const needed = Math.min(2, voters.length);
    for (const [w, c] of tally) {
      if (c * 2 > voters.length && c >= needed) {
        this.finish('finished', w);
        break;
      }
    }
  }

  finish(reason: GameOverReason, winner: number): void {
    if (this.phase !== 'running') return;
    this.phase = 'over';
    this.winner = winner;
    this.overAt = this.host.now();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.overReason = reason;
    // Only a private game the players finished can be continued (by its host, continueAfterEnd).
    this.continuable = reason === 'finished' && !this.isPublic && this.hostMemberId >= 0;
    const msg = this.gameOverMsg();
    for (const m of this.members) m.session?.send(msg);
    this.host.opts.log(`game ${this.code} over (${reason}), winner ${winner}, ${this.turnCount} turns`);
  }

  /** The end of this game, for everyone at the end and for a seat that reconnects later. */
  private gameOverMsg(): ServerMessage {
    const msg: ServerMessage = { type: 'gameOver', reason: this.overReason, winner: this.winner, turn: this.turnCount - 1 };
    if (this.continuable && this.host.now() - this.overAt <= this.host.opts.continueWindowMs) msg.continuable = true;
    return msg;
  }

  /** Housekeeping, called by the hub every sweep. */
  sweep(now: number): void {
    const o = this.host.opts;
    if (this.phase !== 'lobby') for (const m of this.members) if (m.catchUpNext !== null) this.pumpCatchUp(m);
    if (this.phase === 'lobby') {
      for (const m of this.members.filter((x) => !x.session && x.disconnectedAt !== null)) {
        if (now - (m.disconnectedAt as number) > o.lobbyReconnectGraceMs) this.removeMember(m);
      }
      if (this.closed) return;
      if (this.isPublic && this.startsAt !== null && now >= this.startsAt) this.startGame();
    } else if (this.phase === 'running') {
      if (this.connectedPlayers() === 0) {
        if (this.emptySince === null) this.emptySince = now;
        if (now - this.emptySince > o.emptyGameGraceMs) {
          this.finish('abandoned', 0);
          this.close('');
          return;
        }
      } else this.emptySince = null;
      this.sweepHost(now);
      if (!this.continued && this.overVotes.size > 0) this.tallyGameOver(now);
      if (now - this.startedAt > o.maxGameMs) this.finish('maxDuration', 0);
    } else if (this.phase === 'over') {
      const linger = this.continuable ? Math.max(o.gameOverLingerMs, o.continueWindowMs) : o.gameOverLingerMs;
      if (now - this.overAt > linger) this.close('');
    }
  }

  /** Ends the room: stops the loop, detaches every session (with a 'kicked' note when a reason is given). */
  close(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const m of this.members) {
      const s = m.session;
      m.session = null;
      if (!s) continue;
      s.room = null;
      s.member = null;
      if (reason) s.send({ type: 'kicked', reason });
      this.host.sessionLeftRoom(s);
    }
    this.host.roomClosed(this);
  }

  // ---------------------------------------------------------------------------------------------- chat

  /** Team chat is open to this member: a player in a running (or just finished) teams game. */
  private teamChatOpen(m: Member): boolean {
    return this.phase !== 'lobby' && this.settings.mode === 'teams' && !m.spectator && m.team > 0;
  }

  /** Whether a member may read a chat message. */
  private canRead(m: Member, r: ChatRecord): boolean {
    switch (r.entry.channel) {
      case 'all':
        return true;
      case 'spectators':
        return m.spectator;
      case 'team':
        return !m.spectator && r.team > 0 && m.team === r.team;
    }
  }

  /** The room's chat limiter for this key (made on first use); idle ones of clients that left are forgotten. */
  private limiter(map: Map<string, ChatLimiter>, key: string, burst: number): ChatLimiter {
    let l = map.get(key);
    if (l) return l;
    if (map.size >= CHAT_LIMITERS_KEPT) {
      const now = this.host.now();
      const inUse = new Set(this.members.flatMap((x) => [x.chatLimit, x.addrLimit]));
      for (const [k, v] of map) if (!inUse.has(v) && v.idle(now)) map.delete(k);
    }
    l = new ChatLimiter(burst, this.host.opts.chatWindowMs, this.host.opts.chatCooldownMs);
    map.set(key, l);
    return l;
  }

  private chatNotice(m: Member, reason: ChatNoticeReason, text: string, retryMs?: number): void {
    const now = this.host.now();
    if (now - m.chatNoticeAt < CHAT_NOTICE_MS) return;
    m.chatNoticeAt = now;
    const msg: ServerMessage = { type: 'chatNotice', reason, text };
    if (retryMs !== undefined) msg.retryMs = retryMs;
    m.session?.send(msg);
  }

  /**
   * A chat message from a member (the text is already cleaned by validate.ts). Refusals go to the sender alone as a
   * chatNotice; a message that passes is masked (chat.ts), kept for the history and sent to everyone who may read it.
   * Chat is never part of the game: no turns, no hashes.
   */
  chat(m: Member, msg: ChatSendMsg): void {
    if (this.closed) return;
    if (this.isMuted(m.memberId)) {
      // the owner's mute (adminMute): kept per room by clientId, so a reconnect doesn't lift it
      const mutedMs = this.muteLeftMs(m.memberId);
      const min = Math.max(1, Math.ceil(mutedMs / 60_000));
      this.chatNotice(m, 'muted', `You can't send messages in this game for ${min} more minute${min === 1 ? '' : 's'}.`, mutedMs);
      return;
    }
    const channel = m.spectator ? 'spectators' : msg.channel;
    if (channel === 'team' && !this.teamChatOpen(m)) {
      this.chatNotice(m, 'notAllowed', this.phase === 'lobby' ? 'Team chat opens when the game starts.' : 'Team chat is for teams games.');
      return;
    }
    const now = this.host.now();
    // per client first, then the address's shared budget (a watching owner shares no budget with anyone)
    const wait = m.chatLimit.take(now) || (this.host.isOwner(m.clientId) ? 0 : m.addrLimit.take(now));
    if (wait > 0) {
      this.chatNotice(m, 'rateLimit', `Too many messages. You can chat again in ${Math.ceil(wait / 1000)} s.`, wait);
      return;
    }
    const entry: ChatEntry = {
      id: this.nextChatId++,
      channel,
      from: m.memberId,
      name: m.name,
      color: [...m.color] as RGB,
      playerId: m.spectator ? 0 : m.playerId,
      text: maskChatText(msg.text),
      at: this.host.now(),
    };
    // a map mark only for teammates in a running game
    if (msg.ping !== undefined && channel === 'team' && this.phase === 'running') entry.ping = msg.ping;
    const rec: ChatRecord = { entry, team: channel === 'team' ? m.team : 0 };
    this.chatLog.push(rec);
    if (this.chatLog.length > CHAT_HISTORY) this.chatLog.splice(0, this.chatLog.length - CHAT_HISTORY);
    const text = JSON.stringify({ type: 'chat', entry });
    for (const x of this.members) if (x.session && this.canRead(x, rec)) x.session.sendRaw(text);
  }

  /** The recent chat this member may read, and the channels it may use (on every attach and at the start). */
  private sendChatHistory(m: Member): void {
    if (!m.session) return;
    const msg: ChatHistoryMsg = {
      type: 'chatHistory',
      code: this.code,
      you: m.memberId,
      spectator: m.spectator,
      team: this.teamChatOpen(m),
      entries: this.chatLog.filter((r) => this.canRead(m, r)).map((r) => r.entry),
    };
    m.session.send(msg);
  }

  // ---------------------------------------------------------------------------------------------- messages

  private lobbyPlayers(): LobbyPlayer[] {
    return this.players.map((m) => {
      const p: LobbyPlayer = {
        memberId: m.memberId,
        name: m.name,
        color: m.color,
        team: m.team,
        connected: m.session !== null,
        isHost: m.memberId === this.hostMemberId,
      };
      if (m.playerId > 0) p.playerId = m.playerId;
      return p;
    });
  }

  private lobbyStateFor(m: Member, players = this.lobbyPlayers()): LobbyStateMsg {
    return {
      type: 'lobbyState',
      code: this.code,
      isPublic: this.isPublic,
      mode: this.settings.mode,
      hostMemberId: this.hostMemberId,
      kind: this.publicKind,
      you: m.memberId,
      youAreSpectator: m.spectator,
      players,
      spectators: this.spectators.length,
      settings: { ...this.settings },
      startsAt: this.startsAt,
      serverTime: this.host.now(),
    };
  }

  broadcastLobby(): void {
    if (this.phase !== 'lobby' || this.closed) return;
    const players = this.lobbyPlayers();
    for (const m of this.members) if (m.session) m.session.send(this.lobbyStateFor(m, players));
  }

  private broadcastPresence(): void {
    if (this.phase !== 'running') return;
    const msg: ServerMessage = {
      type: 'presence',
      players: this.players.map((m) => ({ playerId: m.playerId, connected: m.session !== null })),
      spectators: this.spectators.filter((m) => m.session).length,
    };
    for (const m of this.members) m.session?.send(msg);
  }
}
