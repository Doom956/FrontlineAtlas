// Online multiplayer wire protocol: JSON messages over one WebSocket, each with a `type` discriminant.
//
// Model: deterministic lockstep with a relay server. The simulation runs only in the browsers. The server collects
// player intents (our `Action` union) during each turn (TURN_MS), stamps each with the sender's server-assigned
// player id and broadcasts `turn {n, intents}`. Every client, for every turn n = 0, 1, 2 ... strictly in order:
//
//   for (const { playerId, action } of turn.intents) applyAction(state, playerId, action);  // array order
//   tick(state);                                                                              // exactly one tick
//
// so after turn n the game is at state.tick === n + 1 on every client. Intents that the sim rejects (not your tile,
// not enough gold ...) are rejected identically everywhere and cost nothing: the server only checks their shape.
//
// Client rules (the server relies on them):
// - Never call applyAction() directly in an online game: send `intent` and wait for it to come back in a turn.
// - Process turns strictly in order. A `catchUp` lists only the non-empty turns of [fromTurn, toTurn); every
//   missing number in that range is an empty turn. The next live `turn` after a catchUp has n === toTurn.
// - After processing turn n, when (n + 1) % HASH_INTERVAL_TURNS === 0, send `hash {turn: n, hash: hashState(state)}`
//   (src/sim/hash.ts). While replaying a catchUp only send it for turns >= catchUp.toTurn - HASH_INTERVAL_TURNS
//   (older ones are dropped by the server's hash rate limit anyway).
// - When the sim's phase becomes 'over', send `gameOver {turn: n, winner: state.winner}` once.
// - No game speed in online games: the server's clock drives the game (one turn per TURN_MS). Pause (protocol 6):
//   in a PRIVATE game only the host may send `setPause {paused}`; the server then stops (or restarts) sending turns,
//   so every client freezes in sync, and tells everyone (spectators too) with `pauseState {paused, by, host}`.
//   Others get error 'notHost'; public games have no host (error 'notAllowed'); toggling faster than once a second
//   gets 'rateLimit'. Intents sent while paused are refused (error 'notAllowed'). A (re)joining client always gets
//   `pauseState` right after `gameStart` (paused or not, with the current host), and everyone gets one when the
//   host role passes on during a game. If the host stays disconnected for 60 s, the host role passes to the next
//   connected player and a paused game resumes on its own (by = 0); a single pause lasts at most 15 minutes.
// - Ally requests (protocol 6): `requestAllyAttack {ally, target}` and `requestAllyAid {ally}` intents (player ids).
// - `startNow` (end the spawn phase early) is relayed only from the host of a private lobby; others get an error.
// - `chooseDoctrine {doctrine}` (protocol 5): the server checks only that `doctrine` is a DoctrineId; unlock time,
//   cooldown and gold are the sim's rules (src/sim/doctrines.ts), applied identically on every client.
// - Continue after the end (protocol 7): when the majority's gameOver ended a PRIVATE game, the server's `gameOver` says
//   `continuable: true` and the room stays open for CONTINUE_WINDOW_MS. The host may then send the intent
//   `continueGame`: the server relays it, restarts the turns and tells everyone `gameContinued {by, turn}`; every sim
//   applies it (phase back to 'playing', the winner stays recorded, the game never ends again by victory or time).
//   `continueGame` from anyone else gets error 'notHost'. Clients clear their game-over state on `gameContinued`.
// - Owner console (protocol 7): `adminAuth {code}` (at most ADMIN_CODE_MAX_LENGTH characters). The server compares it
//   with its ADMIN_CODE env var (unset = no console online) and answers only the sender `adminAuth {ok}`; after 5
//   wrong codes from one address in an hour it ignores further tries silently. An authenticated session (and its
//   clientId on reconnect) may send `admin` intents; the server drops them from everyone else (error 'notAllowed').
// - Owner powers (online): a session that passed adminAuth may also send `adminRooms` (answer: `adminRooms {rooms}`,
//   every room on the server), `adminAnnounce`, `adminNotice`, `adminSpectacle`, `adminMute` and `adminKick`. The
//   server answers each with `adminAck {what, ok, message}` to the sender alone; from any other session they get error
//   'notAllowed' and nothing happens. They have their own rate limit (error 'rateLimit'). What players receive is
//   plain: `announcement {title, text, style, seconds}` (a banner), `notice {text, style, seconds}` (a small card for
//   one player), `spectacle {kind, ...}` (a visual effect) and, for a kick, `kicked {reason}`. None of these change the
//   game: they are not lockstep intents, are never hashed and can't desync. Clients show their text with textContent
//   only, cut to the limits below (cleanBroadcastText). Every one of them ends by itself: a banner within
//   ANNOUNCE_SECONDS (a new one replaces the old), a notice after NOTICE_SECONDS, a countdown within COUNTDOWN_SECONDS
//   and each screen prank (PRANK_KINDS, protocol 18 still: an older client drops kinds it doesn't know) within
//   PRANK_SECONDS; the server refuses longer ones and the client clamps again. An effect with `memberId` goes to that
//   one member of the room. An owner watching a game as a spectator may send `admin`
//   intents (stamped playerId 0; the sim then needs an explicit nation for every op) and no other intent.
//   Mutes are kept per room by clientId; the chat reads them through Room.isMuted(memberId).
// - Warship groups and tank divisions (protocol 7): intents `moveWarships {unitIds, tile}`, `buildTankDivision {tile}`,
//   `moveTankDivision {unitIds, tile}` (unitIds: 1..MAX_GROUP_UNITS distinct ids); `buildWarship {port, tile?}` (port
//   -1 with a tile = the sim picks the port).
// - Breakthrough (protocol 21; code name blitz): intent `blitz {unitId, tile}`: one own tank division with Armor Mastery, ready, toward
//   enemy or neutral land near the border (sim/blitz.ts).
// - Chat (online lobbies and games only): send `chat {channel, text, ping?}`. The server cleans the text (control
//   characters out, spaces collapsed, 1..CHAT_MAX_LENGTH characters), masks rude words with ***, rate-limits it
//   (CHAT_BURST messages per CHAT_WINDOW_MS, then a short cooldown) and relays it as `chat {entry}` to the members
//   who may read it: 'all' reaches everyone (spectators too), 'team' only the sender's teammates in a running teams
//   game, and a spectator always writes in the 'spectators' channel (spectators only). `ping` (a tile, team chat
//   only) marks a spot on the teammates' maps. A refused message gets `chatNotice {reason, text}` for the sender
//   alone. On every (re)join, and when the game starts, the server sends `chatHistory`: the last CHAT_HISTORY
//   messages this member may read, plus the channels it may use. Chat never touches the game state (no lockstep).
// - Send `ping` every PING_INTERVAL_MS; the server closes connections silent for longer than IDLE_TIMEOUT_MS.
// - Keep `clientId` (random, from makeClientId()) in localStorage: it is your seat. Reconnecting with the same
//   clientId (a new socket + `hello`) puts you back in your lobby or game: the server answers `welcome {resumed}`
//   and then `lobbyState`, or `gameStart` + `catchUp` for a running game. Put the game you still hold in
//   `hello.resume {code, haveTurns}` (haveTurns = the next turn number you need): the catch-up then starts there
//   instead of at turn 0. A catch-up may come as several `catchUp` messages in a row (each starts where the previous
//   ended); live `turn`s follow the last one. A game you left with `leaveLobby` is not resumed (rejoin by code).
//   A finished game is resumed only when `hello.resume` names it (a dropped socket, not a freshly loaded page).
// - Game construction from `gameStart`: createGame-like, with every `playerSlots` entry a human, ids 1..H in that
//   order (playerSlots[i].playerId === i + 1), then `settings.aiCount` AI nations (ids H+1 .. H+aiCount), then the
//   tribes. `settings` is the full GameSettings (seed included): `settings.humans` lists the seats (name, colour,
//   team) in player id order, so createGame(settings, map, { teams: teams.byPlayer }) builds the game; its
//   playerName/playerColor equal playerSlots[0].
//   `teams` (teams mode only) gives the team of every human and AI nation: teammates are permanently allied, cannot
//   break the alliance or attack each other, and win together. Tribes have no team.
//
// - Single-player link (protocol 19): a single-player game (never the tutorial) opens its own small socket while the
//   page is online and sends `spHello {protocol}` instead of `hello`. The server answers `spWelcome {spId}` and keeps
//   the session apart from rooms (it counts against the per-address connection limit; at most maxSpSessions are
//   held). The client then sends `spStatus {nation, map, minutes, landPct}` about every SP_STATUS_MS (at most one
//   per SP_STATUS_MIN_MS is kept) and nothing else but `ping`: any other message from it gets error 'notAllowed'.
//   It only ever receives `announcement`, `notice` and `spectacle` (screen-only, as above) and `error`. The owner
//   reaches it with scope 'sp' (`spId` = one game, none = every single-player game), `adminNotice {spId}`, and every
//   'all' broadcast; `adminRooms` lists the links in `sp`. Tile effects and per-member effects never go to it. A link
//   with another protocol is closed (CloseCode.Version) and the client stays quiet. The server forgets it on close.
//
// - Watch a single-player game (protocol 20, watch-on-demand): the owner may watch one single-player game live on their
//   own screen, rebuilt from its own order log. It is one-way: the link only ever sends its log; the owner only reads.
//   The owner's authenticated session sends `adminWatch {spId, on}` (admin only, like the other owner powers). On
//   `on: true` the server attaches that session as the link's single watcher and tells the link `spWatch {on: true}`.
//   The link then sends `spSetup {settings}` (the game's full setup, seed included, the same shape a save stores) once
//   and streams its recorded orders as `spLog {entries, tick, base?, final?}`: first the whole backlog in chunks
//   (`base: true`, the last of them `final: true`), then new orders as they happen, each frame carrying the game's
//   current tick so the watcher can advance the sim even across ticks with no orders. The server relays each to the
//   watcher as `watchSetup {spId, settings}` and `watchLog {spId, ...}` (and validates their shape and bounds first,
//   so a bad link can never feed the owner garbage). The owner's client builds a fresh game from the setup and runs
//   the same deterministic replay the save/continue path uses, in its OWN sim, never on the server: a sudden desync is
//   impossible because the owner cannot send anything into the watched game. `adminWatch {on: false}` (or the owner
//   leaving) detaches the watcher and tells the link `spWatch {on: false}`; the link stops streaming and costs nothing
//   again. When the watched game or the owner disconnects the other side gets `watchEnd {spId, reason}`. At most one
//   watcher per link, and only the owner can watch (nothing is shown to the watched player). An old link that predates
//   this never answers `spWatch`, so the owner sees "this game can't be watched" after a short wait and nothing breaks.
//   Streaming frames (spSetup, spLog) may be up to SP_STREAM_MAX_BYTES; a link that still sends anything else, or more
//   than SP_MAX_INVALID bad frames, is refused and closed as before.
//
// - Cruise missiles (protocol 21): intent `cruiseMissile {ship, tile}`: an own warship, destroyer or battleship of a
//   nation with Naval Mastery fires one at land within its reach (src/sim/units.ts launchCruise).
//
// - Stealth strike (protocol 21): intent `stealthStrike {airfield | -1, tile}`: a nation with Air Mastery sends its one
//   stealth bomber from an own airfield (-1 = the nearest in reach) at a target (src/sim/units.ts launchStealth).
//
// Single player never needs any of this: the client runs the sim locally (no server needed); the link above is
// optional and the game plays the same without it.
//
// This file is shared by the server (server/) and the browser client: keep it free of DOM and Node APIs.

import { MAX_AI_COUNT, MAX_TRIBE_COUNT } from '../sim/config';
import {
  cloneSetup,
  DEFAULT_SETUP,
  DIFFICULTY_LIST,
  MAP_SIZE_LIST,
  MAP_TYPE_LIST,
  MAX_TEAMS as SETUP_MAX_TEAMS,
  MIN_TEAMS as SETUP_MIN_TEAMS,
  MODE_LIST,
  MULTIPLAYER_NATIONS,
} from '../sim/setup';
import type { Action, Difficulty, GameMode, GameSettings, GameSetup, MapChoice, MapSize, MapType, Modifiers } from '../sim/types';

export type { GameMode };

// ------------------------------------------------------------------------------------------------ constants

/** Bumped on any incompatible change to the messages below. `hello.protocol` must equal it. */
// 21: Actions cruiseMissile {ship, tile}, stealthStrike {airfield, tile} and blitz {unitId, tile}, and the fighter
// rules (one bump over 20 for cruise missiles, fighters, the stealth bomber, tank fire and Breakthrough together).
// 22: Arsenal Defense row (techs flakGuns / tankTraps for 'procure'; Unit.flakWear, Unit.trapLoss and the 'trapHit'
// effect in the state). Defense part 3 in the same bump: techs antiRadar / defenseMastery, Actions counteroffensive {},
// antiRadar {airfield, sam}, setAntiRadarEscort {on}, stealthStrike's tile2 / tile3, anti-ship cruise missiles.
// 23: treaties: Actions offerPeace {to, theyGive, youGive}, offerPact {to, seconds}, answerTreaty {from, accept},
// breakPact {with}; GameState treaties / treatyOffers / treatyCooldowns / fights and Player.pactBreakerUntil.
// 24: supply lines (supplylines.ts): forts and beachheads cut off from the capital stop supplying; hits damage hubs;
// GameState supplyNet; new event kinds. No new Actions (strikes on hubs use the existing ones).
// 25: seasons in the sim (seasons.ts).
// 26: submarines fire cruise missiles with Naval Mastery (Unit.revealedUntil); faster state hash, same values.
// 27: smarter AI tanks and warships (armor2.ts, naval2.ts, tanks.ts, ai.ts); same state, different AI moves.
// 28: smarter AI coast defence (naval2.ts, ai.ts): fleets gather to meet enemy warships off their ports, new warships
// at safe ports on that sea; same state, different AI moves.
// 29: a landing or drop that can't go ashore (blitz-held land, a protected nation) sends its troops home; anti-ship
// cruise missiles spare a ship whose owner made peace or an alliance mid-flight; the Counteroffensive stays on the
// nation it was launched at (new Player.counterPushFoe); carrier kills start the long stealth bomber wait; any destroyer
// in reach sweeps mines for a landing.
// 30: the owner console places no building or warship for an eliminated nation; AI nations treat teammates as allies
// when they plan (teams mode) and drop no atom bomb whose blast touches an ally's land.
export const PROTOCOL_VERSION = 30;
/** Longest owner-console code a client may send (adminAuth). */
export const ADMIN_CODE_MAX_LENGTH = 128;
/** Longest chat message (characters, after cleaning). */
export const CHAT_MAX_LENGTH = 160;
/** Chat rate limit: at most CHAT_BURST messages per CHAT_WINDOW_MS, then CHAT_COOLDOWN_MS of quiet. */
export const CHAT_BURST = 5;
export const CHAT_WINDOW_MS = 10_000;
export const CHAT_COOLDOWN_MS = 10_000;
/** Messages a room keeps for members who join or reconnect. */
export const CHAT_HISTORY = 50;
/** A finished private game can be continued by its host for this long (then the room closes). */
export const CONTINUE_WINDOW_MS = 10 * 60_000;
/** Owner powers: longest announcement / notice text, title and effect label (characters, after cleaning). */
export const BROADCAST_TEXT_MAX = 200;
export const BROADCAST_TITLE_MAX = 40;
export const BROADCAST_LABEL_MAX = 40;
/** Banner time on screen (seconds, inclusive): short by rule, every owner message goes away by itself. */
export const ANNOUNCE_SECONDS: readonly [number, number] = [3, 15];
/** A banner's time when none is given. */
export const ANNOUNCE_DEFAULT_SECONDS = 6;
/** A message for one player stays this long (the server sets it). */
export const NOTICE_SECONDS = 5;
/** Countdown length (seconds, inclusive). */
export const COUNTDOWN_SECONDS: readonly [number, number] = [3, 15];
/** Screen pranks: how long one may run (seconds, inclusive), and how long when none is given. */
export const PRANK_SECONDS: readonly [number, number] = [2, 10];
/** Longest mute (minutes); 0 lifts a mute. */
export const MUTE_MAX_MINUTES = 24 * 60;
export const ANNOUNCE_STYLES = ['info', 'warning', 'celebration'] as const;
export type AnnounceStyle = (typeof ANNOUNCE_STYLES)[number];
/**
 * Screen pranks (client-only drawing, each ends by itself within PRANK_SECONDS): the map upside down or mirrored, a
 * gentle map wobble, rainbow nation colours, units drawn as rubber ducks, a pretend bomb countdown that ends in
 * confetti, a cloud over the screen, the camera following one of the player's own units for a moment, and a short
 * full-screen jumpscare (a scary face flash and a sound sting; a mild dim with no flash or sound for reduced motion).
 */
export const PRANK_KINDS = ['flip', 'earthquake', 'disco', 'ducks', 'fakeBomb', 'fogPuff', 'chase', 'jumpscare'] as const;
export type PrankKind = (typeof PRANK_KINDS)[number];
/** Default length of each prank (seconds). */
export const PRANK_DEFAULT_SECONDS: Record<PrankKind, number> = { flip: 5, earthquake: 4, disco: 6, ducks: 8, fakeBomb: 5, fogPuff: 4, chase: 6, jumpscare: 2 };
/** How a flip turns the map. */
export const FLIP_MODES = ['upside', 'mirror'] as const;
export type FlipMode = (typeof FLIP_MODES)[number];
/** Visual effects: a ring on a tile, a countdown, confetti, fireworks, a short screen shake, and the pranks. */
export const SPECTACLE_KINDS = ['ping', 'countdown', 'confetti', 'fireworks', 'shake', ...PRANK_KINDS] as const;
export type SpectacleKind = (typeof SPECTACLE_KINDS)[number];
/** Effects that take `seconds` (each kind within its own range). */
export function spectacleSecondsRange(kind: SpectacleKind): readonly [number, number] | null {
  if (kind === 'countdown') return COUNTDOWN_SECONDS;
  return (PRANK_KINDS as readonly string[]).includes(kind) ? PRANK_SECONDS : null;
}
/**
 * Where an announcement or effect goes: the room (the owner's own, or `code`), every session on the server (single
 * player links too), or single-player games ('sp': the one `spId`, else all of them).
 */
export type BroadcastScope = 'room' | 'all' | 'sp';
/** Single-player link: the client sends spStatus this often (ms). */
export const SP_STATUS_MS = 30_000;
/** The server keeps at most one spStatus per this long from one link (ms); the rest are dropped. */
export const SP_STATUS_MIN_MS = 5_000;
/** Longest control frame a single-player link may send (bytes): spHello, spStatus, ping. */
export const SP_MESSAGE_MAX_BYTES = 512;
/**
 * Longest frame a single-player link may send while it is being watched (bytes): spSetup and the spLog chunks carry
 * the game setup and batches of recorded orders, so they are larger than the control frames but still well under
 * MAX_MESSAGE_BYTES. Watch-on-demand (protocol 20): a link streams nothing until the owner attaches a watcher.
 */
export const SP_STREAM_MAX_BYTES = 12 * 1024;
/** Recorded orders per spLog chunk while streaming the backlog to a watcher (keeps each frame small). */
export const SP_WATCH_BATCH = 48;
/** The single-player link flushes queued stream frames about this often (ms) while a watcher is attached. */
export const SP_STREAM_FLUSH_MS = 1000;
/** Most single-player games the owner's list shows (the answer says how many there are). */
export const ADMIN_SP_MAX = 150;
/** WebSocket path on the server (same host that serves the client, or the one given by ?server=). */
export const WS_PATH = '/ws';
/** One turn = one sim tick = 100 ms (config TICK_SECONDS). */
export const TURN_MS = 100;
/** Clients hash their state every this many turns (see the rules above). */
export const HASH_INTERVAL_TURNS = 10;
/** Intents per player per turn; the server drops extras (and answers error 'rateLimit'). */
export const MAX_INTENTS_PER_TURN = 10;
/** Largest message the server accepts (bytes of JSON). Bigger frames close the connection. */
export const MAX_MESSAGE_BYTES = 16 * 1024;
/** Most humans in one lobby (spectators don't count). */
export const MAX_LOBBY_PLAYERS = 16;
export const MIN_TEAMS = SETUP_MIN_TEAMS;
export const MAX_TEAMS = SETUP_MAX_TEAMS;
export const NAME_MAX_LENGTH = 24;
export const BUILD_MAX_LENGTH = 64;
/** Private lobby codes: 6 characters without look-alikes (no I, O, 0, 1). */
export const LOBBY_CODE_LENGTH = 6;
export const LOBBY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** clientId: 16..64 characters of [A-Za-z0-9_-]. */
export const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
/** Client keepalive: send `ping` this often. */
export const PING_INTERVAL_MS = 5000;
/** The server closes a connection that sent nothing (no message, no WebSocket pong) for this long. */
export const IDLE_TIMEOUT_MS = 45000;

/** WebSocket close codes the server uses (4000-4999: don't reconnect automatically, except IDLE). */
export const CloseCode = {
  /** Protocol violation (too many invalid messages, binary frames, no hello in time). */
  BadClient: 4000,
  /** The same clientId connected again on another socket (e.g. a second tab). */
  Replaced: 4001,
  /** hello.protocol differs from PROTOCOL_VERSION: reload the page. */
  Version: 4003,
  /** Too many connections from one address. */
  TooManyConnections: 4004,
  /** Idle timeout: reconnecting is fine. */
  Idle: 4005,
  /** Message flood. */
  RateLimit: 4006,
  /** Server shutting down. */
  Shutdown: 4007,
} as const;

/** Player colour palette offered for online games (the server also uses it to replace colours that clash). */
export const PLAYER_COLORS: readonly RGB[] = [
  [52, 120, 246], [230, 57, 70], [46, 196, 102], [255, 183, 3], [155, 89, 182], [26, 188, 196],
  [243, 114, 32], [236, 72, 153], [132, 204, 22], [99, 102, 241], [161, 98, 7], [20, 184, 166],
  [244, 63, 94], [250, 204, 21], [124, 58, 237], [14, 165, 233],
];
/** Team display names, in the order of the sim's team colours (state.ts TEAM_COLORS: online, team 1 is blue ...). */
export const TEAM_NAMES: readonly string[] = ['Blue', 'Red', 'Green', 'Gold', 'Purple', 'Teal', 'Orange', 'Pink'];

// ------------------------------------------------------------------------------------------------ shared shapes

export type RGB = [number, number, number];

/**
 * What a lobby decides before the start: the shared game setup (src/sim/setup.ts: map, nations, tribes, difficulty,
 * mode and teams, time limit, victory share, modifiers, preset; the same model as single player) plus the lobby's
 * human seat count. The server checks it with setup.validateSetup; `gameStart.settings` is it plus seed and identity.
 * In multiplayer `aiCount` is the AI nations on top of the humans (MULTIPLAYER_NATIONS in all by default).
 */
export interface LobbySettings extends GameSetup {
  /** humans allowed, 1..MAX_LOBBY_PLAYERS */
  maxPlayers: number;
}

/** A change to the lobby settings: any fields; `modifiers` may name only the modifiers that change. */
export type LobbySettingsPatch = Partial<Omit<LobbySettings, 'modifiers'>> & { modifiers?: Partial<Modifiers> };

export const DEFAULT_LOBBY_SETTINGS: LobbySettings = {
  ...cloneSetup(DEFAULT_SETUP),
  aiCount: MULTIPLAYER_NATIONS - 2,
  maxPlayers: 8,
};

export const MAP_TYPES: readonly MapType[] = MAP_TYPE_LIST;
export const MAP_SIZES_LIST: readonly MapSize[] = MAP_SIZE_LIST;
export const DIFFICULTIES: readonly Difficulty[] = DIFFICULTY_LIST;
export const GAME_MODES: readonly GameMode[] = MODE_LIST;

/** Bounds the server enforces on LobbySettings (inclusive). */
export const LOBBY_LIMITS = {
  aiCount: [0, MAX_AI_COUNT],
  teamCount: [MIN_TEAMS, MAX_TEAMS],
  tribeCount: [-1, MAX_TRIBE_COUNT],
  maxPlayers: [1, MAX_LOBBY_PLAYERS],
} as const;

/** An intent as relayed in a turn: the server stamps playerId from the sender's seat. */
export interface StampedIntent {
  playerId: number;
  action: Action;
}

export interface Turn {
  /** turn number, from 0 */
  n: number;
  /** in the order the server received them; apply in array order */
  intents: StampedIntent[];
}

export interface LobbyPlayer {
  /** id inside this lobby (for kick); not the game's player id */
  memberId: number;
  name: string;
  color: RGB;
  /** teams mode: chosen team 1..teamCount, 0 = auto. Always 0 in ffa. */
  team: number;
  connected: boolean;
  isHost: boolean;
  /** player id once the game has started (absent before) */
  playerId?: number;
}

/** One human seat in a started game. */
export interface PlayerSlot {
  playerId: number;
  name: string;
  color: RGB;
  /** team 1..count in teams mode, 0 in ffa */
  team: number;
}

export interface TeamsInfo {
  count: number;
  /** display names, length = count (team t is names[t - 1]) */
  names: string[];
  /** byPlayer[playerId] = team 1..count for humans and AI nations; index 0 and tribes (beyond the end) = 0 */
  byPlayer: number[];
}

/** Public lobby kinds: plain free-for-all, teams, and 'special' (FFA with 1-3 random modifiers). */
export type LobbyKind = 'ffa' | 'teams' | 'special';

/** A modifier as a chip: setup.activeModifiers' id, short label and one-line explanation. */
export interface LobbyChip {
  id: string;
  label: string;
  detail: string;
}

export interface LobbySummary {
  code: string;
  kind: LobbyKind;
  mode: GameMode;
  map: MapChoice;
  /** setup.modifierSummary: "Standard rules" or the active modifiers, e.g. "Fast game, Peace 4 min" */
  rules: string;
  /** the active modifiers (setup.activeModifiers without the teams entry), for chips */
  chips: LobbyChip[];
  teamCount: number;
  players: number;
  maxPlayers: number;
  /** server time (ms) of the automatic start, null while nobody has joined */
  startsAt: number | null;
}

export type ErrorCode =
  | 'badMessage' // malformed or invalid message
  | 'notReady' // hello first
  | 'version' // protocol or build mismatch
  | 'notFound' // no lobby with that code
  | 'full'
  | 'started' // the lobby already started (for actions only allowed before)
  | 'notInLobby'
  | 'notHost'
  | 'notAllowed'
  | 'kicked'
  | 'rateLimit'
  | 'serverFull';

// ------------------------------------------------------------------------------------------------ client -> server

export interface HelloMsg {
  type: 'hello';
  protocol: number;
  name: string;
  color: RGB;
  /** random persistent token (localStorage); identifies your seat across reconnects. Keep it secret. */
  clientId: string;
  /** client build id (e.g. git commit). Everyone in a lobby must run the same build (determinism). '' = unknown */
  build?: string;
  /** the online game this client still holds after a dropped connection: the catch-up starts at haveTurns */
  resume?: ResumeInfo;
}
/** A game the client already has turns of: `haveTurns` = the next turn number it needs (turns 0..haveTurns-1 held). */
export interface ResumeInfo {
  code: string;
  haveTurns: number;
}
export interface CreateLobbyMsg {
  type: 'createLobby';
  settings?: LobbySettingsPatch;
}
export interface JoinLobbyMsg {
  type: 'joinLobby';
  code: string;
  /** join as a spectator (always the case for a running game you have no seat in) */
  spectate?: boolean;
  /** turns of this game the client already holds (rejoining spectators): the catch-up starts there */
  haveTurns?: number;
}
export interface LeaveLobbyMsg {
  type: 'leaveLobby';
}
/** Host only, private lobbies, before the start. */
export interface UpdateLobbySettingsMsg {
  type: 'updateLobbySettings';
  settings: LobbySettingsPatch;
}
/** Teams mode, before the start: 0 = auto, 1..teamCount. */
export interface SetTeamMsg {
  type: 'setTeam';
  team: number;
}
/** Host only, private lobbies, before the start. */
export interface KickMsg {
  type: 'kick';
  memberId: number;
}
/** Host only, private lobbies. */
export interface StartGameMsg {
  type: 'startGame';
}
export interface IntentMsg {
  type: 'intent';
  action: Action;
}
export interface HashMsg {
  type: 'hash';
  /** the turn just processed ((turn + 1) % HASH_INTERVAL_TURNS === 0) */
  turn: number;
  /** hashState(state), unsigned 32-bit */
  hash: number;
}
/** The sim reached phase 'over' after processing `turn`. */
export interface GameOverReportMsg {
  type: 'gameOver';
  turn: number;
  winner: number;
}
/** Host of a private game only: pause or resume (the server stops / restarts the turns). */
export interface SetPauseMsg {
  type: 'setPause';
  paused: boolean;
}
/** Owner console login: the server answers this client alone with `adminAuth {ok}` (or nothing when rate-limited). */
export interface AdminAuthMsg {
  type: 'adminAuth';
  code: string;
}
/** Single-player link (protocol 19): sent instead of hello; nothing about the player but the game's protocol. */
export interface SpHelloMsg {
  type: 'spHello';
  protocol: number;
}
/** Single-player link: what the owner's Games list shows of this game (plain fields, about every SP_STATUS_MS). */
export interface SpStatusMsg {
  type: 'spStatus';
  /** the player's nation name */
  nation: string;
  map: MapChoice;
  /** minutes of game time played */
  minutes: number;
  /** share of the land held, 0..100 */
  landPct: number;
}
/** One recorded order while watching a single-player game: [state.tick it was applied at, the action]. */
export type WatchLogEntry = [tick: number, action: Action];
/**
 * Single-player link, while a watcher is attached (protocol 20): the game's full setup, seed included (the same shape
 * the save format stores). Sent once when the owner starts watching (and again if asked). The server relays it to the
 * watcher as `watchSetup`.
 */
export interface SpSetupMsg {
  type: 'spSetup';
  settings: GameSettings;
}
/**
 * Single-player link, while a watcher is attached: a batch of recorded orders and the game's current tick. `base`
 * marks the initial backlog chunks (the last one `final`); without it the frame is a live update. An empty `entries`
 * with a newer `tick` only advances the watcher. The server relays it to the watcher as `watchLog`.
 */
export interface SpLogMsg {
  type: 'spLog';
  entries: WatchLogEntry[];
  /** the game's state.tick now (the watcher advances its sim up to here) */
  tick: number;
  /** part of the initial backlog (not a live order) */
  base?: boolean;
  /** the last backlog chunk: the watcher has the whole history to this tick */
  final?: boolean;
}
/** Owner powers (admin sessions only, see the rules above): list every room on the server. */
export interface AdminRoomsMsg {
  type: 'adminRooms';
}
/** Owner: start (`on: true`) or stop watching one single-player game live. Admin only; one watcher per game. */
export interface AdminWatchMsg {
  type: 'adminWatch';
  spId: number;
  on: boolean;
}
/** A banner on every screen of one room (`code`, else the owner's own room) or of every session ('all'). */
export interface AdminAnnounceMsg {
  type: 'adminAnnounce';
  scope: BroadcastScope;
  code?: string;
  /** scope 'sp': this single-player game only (absent = every single-player game) */
  spId?: number;
  /** '' = the default "Announcement" */
  title: string;
  text: string;
  style: AnnounceStyle;
  seconds: number;
}
/** A small card for one member of a room, or (spId) for one single-player game. */
export type AdminNoticeMsg =
  | {
      type: 'adminNotice';
      code?: string;
      memberId: number;
      text: string;
      style: AnnounceStyle;
    }
  | {
      type: 'adminNotice';
      spId: number;
      text: string;
      style: AnnounceStyle;
    };
/** A visual effect. Effects on a tile (ping, confetti or fireworks with a tile) only go to one room. */
export interface AdminSpectacleMsg {
  type: 'adminSpectacle';
  scope: BroadcastScope;
  code?: string;
  /** scope 'sp': this single-player game only (absent = every single-player game) */
  spId?: number;
  kind: SpectacleKind;
  /** with scope 'room': only this member of the room sees it */
  memberId?: number;
  tile?: number;
  label?: string;
  /** countdown or prank length */
  seconds?: number;
  /** flip only */
  mode?: FlipMode;
}
/** Mute a member of a room for `minutes` (0 = lift the mute). Read by the chat through Room.isMuted. */
export interface AdminMuteMsg {
  type: 'adminMute';
  code?: string;
  memberId: number;
  minutes: number;
}
/** Remove a member from a room (lobby or running game); they can't come back to it. */
export interface AdminKickMsg {
  type: 'adminKick';
  code?: string;
  memberId: number;
}
export type AdminClientMessage = AdminRoomsMsg | AdminAnnounceMsg | AdminNoticeMsg | AdminSpectacleMsg | AdminMuteMsg | AdminKickMsg | AdminWatchMsg;
/** What a chat message is sent to: 'all', 'team' (teammates), or 'spectators' (only spectators write and read it). */
export type ChatChannel = 'all' | 'team' | 'spectators';
/** A chat message. Spectators may send any channel: the server puts it in 'spectators'. */
export interface ChatSendMsg {
  type: 'chat';
  channel: 'all' | 'team';
  /** 1..CHAT_MAX_LENGTH characters after the server's cleaning */
  text: string;
  /** team chat in a running game: a tile to mark on the teammates' maps */
  ping?: number;
}
export interface PingMsg {
  type: 'ping';
  /** any number (e.g. performance.now()); echoed in pong */
  t?: number;
}

export type ClientMessage =
  | HelloMsg
  | CreateLobbyMsg
  | JoinLobbyMsg
  | LeaveLobbyMsg
  | UpdateLobbySettingsMsg
  | SetTeamMsg
  | KickMsg
  | StartGameMsg
  | IntentMsg
  | HashMsg
  | GameOverReportMsg
  | SetPauseMsg
  | AdminAuthMsg
  | AdminClientMessage
  | ChatSendMsg
  | PingMsg
  | SpHelloMsg
  | SpStatusMsg
  | SpSetupMsg
  | SpLogMsg;

// ------------------------------------------------------------------------------------------------ server -> client

export interface WelcomeMsg {
  type: 'welcome';
  protocol: number;
  serverTime: number;
  /** lobby/game code you were put back into (reconnect), null otherwise */
  resumed: string | null;
}
/** Public lobbies; sent after welcome and on every change while you are not in a lobby. */
export interface LobbyListMsg {
  type: 'lobbyList';
  serverTime: number;
  lobbies: LobbySummary[];
}
/** Sent to everyone in the lobby on every change until the game starts. */
export interface LobbyStateMsg {
  type: 'lobbyState';
  code: string;
  isPublic: boolean;
  mode: GameMode;
  hostMemberId: number; // -1 for public lobbies (no host)
  /** public lobbies: which kind; null for private ones */
  kind: LobbyKind | null;
  /** your memberId */
  you: number;
  youAreSpectator: boolean;
  players: LobbyPlayer[];
  spectators: number;
  settings: LobbySettings;
  /** server time (ms) of the automatic start, or null. Countdown = startsAt - serverTime. */
  startsAt: number | null;
  serverTime: number;
}
export interface GameStartMsg {
  type: 'gameStart';
  code: string;
  mode: GameMode;
  /** full sim settings, seed included (see the construction rule at the top) */
  settings: GameSettings;
  /** human seats, ordered by playerId (1..H) */
  playerSlots: PlayerSlot[];
  /** teams mode only */
  teams: TeamsInfo | null;
  /** your player id, 0 = spectator */
  yourPlayerId: number;
  /** the game's first turn number (always 0) */
  startTurn: number;
  /** turns already played; a `catchUp` follows when this is more than the turns you said you have (haveTurns, else 0) */
  turnsPlayed: number;
  turnMs: number;
  hashInterval: number;
}
export interface TurnMsg {
  type: 'turn';
  n: number;
  intents: StampedIntent[];
}
/**
 * All turns in [fromTurn, toTurn); only non-empty turns are listed. A long history comes in several catchUp messages
 * in a row (each fromTurn = the previous toTurn); the live turns follow the last one.
 */
export interface CatchUpMsg {
  type: 'catchUp';
  fromTurn: number;
  toTurn: number;
  turns: Turn[];
}
/** Who is connected during a game (sent on every change). */
export interface PresenceMsg {
  type: 'presence';
  players: { playerId: number; connected: boolean }[];
  spectators: number;
}
/** Your state hash differs from the majority's at `turn` (once until it rejoins). */
export interface DesyncMsg {
  type: 'desync';
  turn: number;
  yourHash: number;
  /** null when there was no majority */
  majorityHash: number | null;
  /** clients that agree with the majority / clients that reported */
  agreeing: number;
  total: number;
  details: string;
}
export interface ErrorMsg {
  type: 'error';
  code: ErrorCode;
  message: string;
}
export interface PongMsg {
  type: 'pong';
  t: number | null;
  serverTime: number;
}
/** The host removed you from the lobby (the socket stays open; you are back in the lobby list). */
export interface KickedMsg {
  type: 'kicked';
  reason: string;
}
/**
 * The game is paused (no turns until it resumes) or running again. Sent to everyone in the game on every change, after
 * gameStart (+ catch-up) to a client joining a paused game, and when the host role passes on.
 */
export interface PauseStateMsg {
  type: 'pauseState';
  paused: boolean;
  /** player id of who paused / resumed (the host); 0 = the server (auto-resume) */
  by: number;
  /** player id of the current host (who may pause); 0 = none (public game, or no player left) */
  host: number;
}
export type GameOverReason = 'finished' | 'abandoned' | 'maxDuration';
/** The game ended; no more turns follow. */
export interface GameOverMsg {
  type: 'gameOver';
  reason: GameOverReason;
  /** winner's player id from the clients' majority, 0 if none */
  winner: number;
  /** last turn sent */
  turn: number;
  /** a private game the host may still continue (intent continueGame within CONTINUE_WINDOW_MS) */
  continuable?: boolean;
}
/** The host continued a finished game: turns run again (clients drop their game-over state). */
export interface GameContinuedMsg {
  type: 'gameContinued';
  /** player id of the host who continued */
  by: number;
  /** the turn the continueGame intent is in */
  turn: number;
}
/** Answer to adminAuth (only to the sender). */
export interface AdminAuthResultMsg {
  type: 'adminAuth';
  ok: boolean;
}

/** One member of a room, as the owner's room list shows it. */
export interface AdminMemberInfo {
  memberId: number;
  name: string;
  /** 0 for spectators and before the start */
  playerId: number;
  spectator: boolean;
  connected: boolean;
  /** left the running game (or was removed) */
  left: boolean;
  /** minutes of mute left (rounded up), 0 = not muted */
  mutedMinutes: number;
}
/** One room on the server, for the owner's Games list. */
export interface AdminRoomInfo {
  code: string;
  phase: 'lobby' | 'running' | 'over';
  isPublic: boolean;
  mode: GameMode;
  map: string;
  /** seated players (connected or not) / connected players / connected spectators */
  players: number;
  connected: number;
  spectators: number;
  /** minutes since the start (running, over) or since the lobby opened */
  minutes: number;
  turn: number;
  paused: boolean;
  members: AdminMemberInfo[];
}
/** One single-player game linked to the server, for the owner's Games list (protocol 19). */
export interface AdminSpInfo {
  /** the link's id (scope 'sp' / adminNotice spId) */
  spId: number;
  /** '' until its first spStatus */
  nation: string;
  map: string;
  minutes: number;
  landPct: number;
  /** minutes since the link connected */
  linkedMinutes: number;
}
/** Answer to adminRooms (the sender alone). At most ADMIN_ROOMS_MAX rooms; `total` counts all. */
export interface AdminRoomsResultMsg {
  type: 'adminRooms';
  serverTime: number;
  rooms: AdminRoomInfo[];
  total: number;
  /** single-player games linked now (at most ADMIN_SP_MAX; spTotal counts all) */
  sp: AdminSpInfo[];
  spTotal: number;
}
/** The server's answer to every owner power (the sender alone). `reached` = sessions that got it. */
export interface AdminAckMsg {
  type: 'adminAck';
  what: AdminClientMessage['type'];
  ok: boolean;
  message: string;
  reached?: number;
}
/** Answer to spHello: the link is up. */
export interface SpWelcomeMsg {
  type: 'spWelcome';
  protocol: number;
  spId: number;
}
/** To a single-player link: start (`on: true`) or stop streaming its log to a watcher (protocol 20, watch-on-demand). */
export interface SpWatchMsg {
  type: 'spWatch';
  on: boolean;
}
/** To the owner watching a single-player game: the game's setup to rebuild from (relayed from the link's spSetup). */
export interface WatchSetupMsg {
  type: 'watchSetup';
  spId: number;
  settings: GameSettings;
}
/** To the owner watching: a batch of recorded orders and the game's current tick (relayed from the link's spLog). */
export interface WatchLogMsg {
  type: 'watchLog';
  spId: number;
  entries: WatchLogEntry[];
  tick: number;
  base?: boolean;
  final?: boolean;
}
/** To the owner watching: watching ended (the game or the owner disconnected, it could not be watched, or it stopped). */
export interface WatchEndMsg {
  type: 'watchEnd';
  spId: number;
  reason: string;
}
/** A banner for everyone in the room (or on the server). */
export interface AnnouncementMsg {
  type: 'announcement';
  /** '' = show "Announcement" */
  title: string;
  text: string;
  style: AnnounceStyle;
  seconds: number;
}
/** A small card for this client only. */
export interface NoticeMsg {
  type: 'notice';
  text: string;
  style: AnnounceStyle;
  seconds: number;
}
/** A visual effect. `code` (the room's) comes with tile effects: a client in another game ignores the tile. */
export interface SpectacleMsg {
  type: 'spectacle';
  kind: SpectacleKind;
  code?: string;
  tile?: number;
  label?: string;
  seconds?: number;
  /** flip only */
  mode?: FlipMode;
}
export const ADMIN_ROOMS_MAX = 150;
/** One relayed chat message. The text is plain text: show it with textContent only. */
export interface ChatEntry {
  /** increasing per room */
  id: number;
  channel: ChatChannel;
  /** the sender's memberId in this room */
  from: number;
  name: string;
  color: RGB;
  /** the sender's player id in the game, 0 in the lobby and for spectators */
  playerId: number;
  text: string;
  /** a tile marked on the map (team chat only) */
  ping?: number;
  /** server time (ms) */
  at: number;
}
/** A new chat message for you. */
export interface ChatRelayMsg {
  type: 'chat';
  entry: ChatEntry;
}
/** The recent chat of the room you are in (replaces what you have) and what you may send. */
export interface ChatHistoryMsg {
  type: 'chatHistory';
  code: string;
  /** your memberId */
  you: number;
  /** you are a spectator: your messages go to the 'spectators' channel */
  spectator: boolean;
  /** team chat is open to you (a player in a running teams game) */
  team: boolean;
  entries: ChatEntry[];
}
export type ChatNoticeReason = 'rateLimit' | 'muted' | 'notAllowed';
/** Your chat message was not sent (only you see this). */
export interface ChatNoticeMsg {
  type: 'chatNotice';
  reason: ChatNoticeReason;
  text: string;
  /** rateLimit: ms until you may chat again */
  retryMs?: number;
}

export type ServerMessage =
  | WelcomeMsg
  | LobbyListMsg
  | LobbyStateMsg
  | GameStartMsg
  | TurnMsg
  | CatchUpMsg
  | PresenceMsg
  | DesyncMsg
  | ErrorMsg
  | PongMsg
  | KickedMsg
  | PauseStateMsg
  | GameOverMsg
  | GameContinuedMsg
  | AdminAuthResultMsg
  | AdminRoomsResultMsg
  | AdminAckMsg
  | AnnouncementMsg
  | NoticeMsg
  | SpectacleMsg
  | ChatRelayMsg
  | ChatHistoryMsg
  | ChatNoticeMsg
  | SpWelcomeMsg
  | SpWatchMsg
  | WatchSetupMsg
  | WatchLogMsg
  | WatchEndMsg;

// ------------------------------------------------------------------------------------------------ helpers

/** A fresh clientId (browser: crypto.getRandomValues). Store it in localStorage and reuse it. */
export function makeClientId(): string {
  const bytes = new Uint8Array(18);
  globalThis.crypto.getRandomValues(bytes);
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let s = '';
  for (const b of bytes) s += abc[b & 63];
  return s;
}

/** Normalises a typed lobby code (case, spaces, dashes); returns null when it can't be one. */
export function normalizeLobbyCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[\s-]/g, '');
  if (s.length !== LOBBY_CODE_LENGTH) return null;
  for (const ch of s) if (!LOBBY_CODE_ALPHABET.includes(ch)) return null;
  return s;
}

/**
 * WebSocket URL of the multiplayer server. Priority: the page's `?server=` parameter, then the build-time
 * VITE_SERVER_URL (pass `import.meta.env.VITE_SERVER_URL`), then the page's own origin. http(s):// is turned into
 * ws(s)://, and WS_PATH is added when the URL has no path. Returns null when there is no usable origin (file://).
 */
export function resolveServerUrl(
  page: { protocol: string; host: string; search: string },
  buildTimeUrl?: string | null,
): string | null {
  let raw: string | null = null;
  try {
    raw = new URLSearchParams(page.search).get('server');
  } catch {
    raw = null;
  }
  if (!raw && buildTimeUrl) raw = buildTimeUrl;
  if (raw) {
    raw = raw.trim();
    if (!/^[a-z]+:\/\//i.test(raw)) raw = (page.protocol === 'http:' ? 'ws://' : 'wss://') + raw;
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      return null;
    }
    if (u.protocol === 'http:') u.protocol = 'ws:';
    else if (u.protocol === 'https:') u.protocol = 'wss:';
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return null;
    if (u.pathname === '' || u.pathname === '/') u.pathname = WS_PATH;
    return u.toString();
  }
  if (page.protocol !== 'http:' && page.protocol !== 'https:') return null;
  if (!page.host) return null;
  return (page.protocol === 'https:' ? 'wss://' : 'ws://') + page.host + WS_PATH;
}

/**
 * Text for an announcement, notice or label, shared by the server (validation) and the client (display): control,
 * zero-width and bidi-override characters removed, runs of white space made one space, trimmed. Null when it is not
 * a string or longer than `max` afterwards (empty is allowed: the caller decides). Display it with textContent only.
 */
export function cleanBroadcastText(v: unknown, max: number): string | null {
  if (typeof v !== 'string' || v.length > max * 4 + 64) return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...s].length > max ? null : s;
}

/** The same, cut to `max` characters instead of refused (the client's display of what the server sent). */
export function clipBroadcastText(v: unknown, max: number): string {
  const s = cleanBroadcastText(typeof v === 'string' ? v.slice(0, max * 4 + 64) : '', Number.MAX_SAFE_INTEGER) ?? '';
  const chars = [...s];
  return chars.length > max ? chars.slice(0, max).join('').trimEnd() : s;
}

/** Expands a catchUp's sparse list into one Turn per number in [fromTurn, toTurn). */
export function expandCatchUp(msg: Pick<CatchUpMsg, 'fromTurn' | 'toTurn' | 'turns'>): Turn[] {
  const out: Turn[] = [];
  let k = 0;
  for (let n = msg.fromTurn; n < msg.toTurn; n++) {
    if (k < msg.turns.length && msg.turns[k].n === n) out.push(msg.turns[k++]);
    else out.push({ n, intents: [] });
  }
  return out;
}

/** Whether the client must send a hash after processing turn n. */
export function isHashTurn(n: number): boolean {
  return (n + 1) % HASH_INTERVAL_TURNS === 0;
}
