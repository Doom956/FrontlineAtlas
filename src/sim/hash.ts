// State hash for desync detection (lockstep multiplayer): two clients that ran the same actions must get the same
// number. FNV-1a (32 bit) over the parts of the state that every system feeds into: tick, RNG state, tile owners and
// trench dig points,
// players' stocks and troops (exact float bits), research (current tech, progress, techs), auto flags, traitor and
// embargoes, pact breakers, doctrines, phase and spawn time, alliances and alliance requests, treaties (offers, cooldowns, fights), attacks and units (positions rounded to 1/100
// tile), barrages and buildings (level, timers, hp).

import { hashAir } from './airwings';
import { hashFollow } from './warTarget';
import { hashBlitz } from './blitz';
import { hashFog } from './fog';
import { hashAntiRadar } from './antiRadar';
import { hashArsenal } from './variants';
import { hashSupplyLines } from './supplylines';
import { seasonEffectsOn } from './seasons';
import type { GameState, Troops } from './types';
import { DIVISION_MODES, TREATY_TERMS, WARSHIP_STANCES } from './types';

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

// Scratch views to read a float's exact bits (no state is kept between calls).
const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

function mixInt(h: number, v: number): number {
  // Four bytes of a 32-bit integer.
  h = Math.imul(h ^ (v & 0xff), FNV_PRIME);
  h = Math.imul(h ^ ((v >>> 8) & 0xff), FNV_PRIME);
  h = Math.imul(h ^ ((v >>> 16) & 0xff), FNV_PRIME);
  h = Math.imul(h ^ ((v >>> 24) & 0xff), FNV_PRIME);
  return h;
}
function mixFloat(h: number, v: number): number {
  f64[0] = v === 0 ? 0 : v; // -0 and 0 hash the same
  h = mixInt(h, u32[0]);
  return mixInt(h, u32[1]);
}
function mixStr(h: number, v: string | null): number {
  if (v === null) return mixInt(h, -1);
  h = mixInt(h, v.length);
  for (let k = 0; k < v.length; k++) h = mixInt(h, v.charCodeAt(k));
  return h;
}
/**
 * FNV-1a multiplies by FNV_PRIME once per byte, and h ^ 0 = h, so a run of k zero bytes multiplies h by FNV_PRIME^k
 * (mod 2^32, exactly what k Math.imul steps give). POW[k] = FNV_PRIME^k: the big zero runs of the tile arrays (water,
 * unowned land, undug tiles) take one multiply each instead of one per byte. A constant table, not game state.
 */
const POW_MAX = 4096;
const POW = new Int32Array(POW_MAX + 1);
POW[0] = 1;
for (let k = 1; k <= POW_MAX; k++) POW[k] = Math.imul(POW[k - 1], FNV_PRIME);
const P2 = POW[2];
/** h after k zero bytes. */
function mixZeros(h: number, k: number): number {
  while (k > POW_MAX) {
    h = Math.imul(h, POW[POW_MAX]);
    k -= POW_MAX;
  }
  return k > 0 ? Math.imul(h, POW[k]) : h;
}
/**
 * The bytes of a Uint16 array, each value low byte first, then two zero bytes for an odd last value: the same as
 * mixInt over a[i] | (a[i + 1] << 16) for each pair and mixInt(a[last]) for an odd last one. Pairs that are both zero
 * (one 32-bit word, read only to test for zero) and zero bytes are gathered into runs and skipped with POW.
 */
function mixU16(h: number, a: Uint16Array): number {
  const pairs = a.length >> 1;
  const words = a.byteOffset % 4 === 0 ? new Uint32Array(a.buffer, a.byteOffset, pairs) : null;
  let zeros = 0;
  for (let j = 0; j < pairs; j++) {
    if (words !== null && words[j] === 0) {
      zeros += 4;
      continue;
    }
    if (zeros) h = mixZeros(h, zeros);
    zeros = 0;
    const v0 = a[2 * j];
    const v1 = a[2 * j + 1];
    if (v0 < 256 && v1 < 256) {
      // high bytes zero (player ids under 256): a value's two bytes are (h ^ v) * P * P
      h = Math.imul(Math.imul(h ^ v0, P2) ^ v1, P2);
    } else {
      h = Math.imul(h ^ (v0 & 0xff), FNV_PRIME);
      h = Math.imul(h ^ (v0 >>> 8), FNV_PRIME);
      h = Math.imul(h ^ (v1 & 0xff), FNV_PRIME);
      h = Math.imul(h ^ (v1 >>> 8), FNV_PRIME);
    }
  }
  if (a.length & 1) {
    const v = a[a.length - 1];
    if (zeros) h = mixZeros(h, zeros);
    zeros = 2;
    h = Math.imul(h ^ (v & 0xff), FNV_PRIME);
    h = Math.imul(h ^ (v >>> 8), FNV_PRIME);
  }
  return mixZeros(h, zeros);
}
/**
 * The bytes of a Uint8 array in groups of four, then each of the last length % 4 bytes followed by three zero bytes:
 * the same as mixInt over each group of four and mixInt of each last byte, with the zero runs skipped as in mixU16.
 */
function mixU8(h: number, a: Uint8Array): number {
  const groups = a.length >> 2;
  const words = a.byteOffset % 4 === 0 ? new Uint32Array(a.buffer, a.byteOffset, groups) : null;
  let zeros = 0;
  for (let j = 0; j < groups; j++) {
    if (words !== null && words[j] === 0) {
      zeros += 4;
      continue;
    }
    for (let i = 4 * j; i < 4 * j + 4; i++) {
      const b = a[i];
      if (b === 0) zeros++;
      else {
        if (zeros) h = mixZeros(h, zeros);
        zeros = 0;
        h = Math.imul(h ^ b, FNV_PRIME);
      }
    }
  }
  for (let i = groups * 4; i < a.length; i++) {
    const b = a[i];
    if (b === 0) zeros++;
    else {
      if (zeros) h = mixZeros(h, zeros);
      zeros = 0;
      h = Math.imul(h ^ b, FNV_PRIME);
    }
    zeros += 3;
  }
  return mixZeros(h, zeros);
}

const PHASE_CODE = { spawn: 1, playing: 2, over: 3 } as const;
function mixTroops(h: number, t: Troops): number {
  h = mixFloat(h, t.infantry);
  h = mixFloat(h, t.armor);
  return mixFloat(h, t.artillery);
}

/** FNV-1a hash of the simulation state (unsigned 32-bit). Cheap enough to run every few ticks. */
/** Test reads: the tile array mixes against their plain mixInt form (tests/hash.test.ts). */
export const hashParts = { mixInt, mixU16, mixU8 };

export function hashState(state: GameState): number {
  let h = FNV_OFFSET;
  h = mixInt(h, state.tick);
  h = mixInt(h, state.rngState.s);
  h = mixInt(h, state.nextId);
  h = mixInt(h, PHASE_CODE[state.phase]);
  h = mixFloat(h, state.spawnLeft);
  const owner = state.map.owner;
  // Owners are Uint16: two per 32-bit word (mixInt of each pair, an odd last one alone: its bytes and two zero bytes).
  h = mixU16(h, owner);
  // Trench dig points (trenches.ts): four bytes per word, then mixInt of each of the last length % 4 alone.
  const dig = state.trench?.dig;
  if (dig) h = mixU8(h, dig);
  for (const p of state.players) {
    h = mixInt(h, p.id);
    h = mixInt(h, (p.alive ? 1 : 0) | (p.spawned ? 2 : 0));
    h = mixInt(h, p.tiles);
    h = mixInt(h, p.capital);
    h = mixTroops(h, p.troops);
    h = mixFloat(h, p.gold);
    h = mixFloat(h, p.iron);
    h = mixFloat(h, p.oil);
    h = mixFloat(h, p.science);
    h = mixFloat(h, p.armyMix.armor);
    h = mixFloat(h, p.armyMix.artillery);
    h = mixInt(h, p.barrageReadyTick);
    if (p.stealthReady !== undefined) h = mixInt(h, p.stealthReady ^ 0x5e17b0d1); // stealth bomber recharge (units.ts launchStealth)
    // Defense Mastery (counter.ts): the Counteroffensive meter, its foe, window and pushed nation
    if (p.counterMeter !== undefined) h = mixFloat(mixInt(h, 0x434d54), p.counterMeter);
    if (p.counterFoe !== undefined) h = mixInt(mixInt(h, 0x434654), p.counterFoe);
    if (p.counterUntil !== undefined) h = mixInt(mixInt(h, 0x435554), p.counterUntil);
    if (p.counterPushFoe !== undefined) h = mixInt(mixInt(h, 0x435046), p.counterPushFoe);
    h = mixStr(h, p.researching);
    h = mixFloat(h, p.researchProgress);
    // Arsenal orders (procurement.ts).
    const ord = p.procuring ?? [];
    h = mixInt(h, ord.length);
    for (const o of ord) {
      h = mixStr(h, o.tech);
      h = mixInt(h, o.readyTick);
    }
    h = mixInt(h, p.techs.length);
    for (const t of p.techs) h = mixStr(h, t);
    h = mixInt(h, (p.auto.mix ? 1 : 0) | (p.auto.research ? 2 : 0));
    h = mixInt(h, p.traitorUntil);
    h = mixInt(h, p.pactBreakerUntil ?? 0);
    h = mixInt(h, p.embargoes.length);
    for (const e of p.embargoes) h = mixInt(h, e);
    h = mixInt(h, p.heartTile);
    h = mixInt(h, p.heartMoveTick);
    h = mixInt(h, p.allyAskTick);
    const d = p.doctrine;
    if (d) {
      h = mixStr(h, d.id);
      h = mixInt(h, d.level);
      h = mixInt(h, d.chosenTick);
      h = mixInt(h, d.adaptUntilTick);
      h = mixInt(h, d.lastSwitchTick);
    }
    // Gold uses (spending.ts) and the Carriers timer (techtree.ts).
    const sp = p.spend;
    if (sp) {
      h = mixFloat(h, sp.mercRecent);
      h = mixInt(h, sp.mercWindowTick);
      h = mixInt(h, sp.bondsUntil);
      h = mixInt(h, sp.bondsReadyTick);
      h = mixInt(h, sp.carrierReadyTick);
    }
  }
  // Funded allies (spending.ts).
  const funds = state.allyFunds ?? [];
  h = mixInt(h, funds.length);
  for (const f of funds) {
    h = mixInt(h, f.from);
    h = mixInt(h, f.ally);
    h = mixFloat(h, f.bonus);
    h = mixInt(h, f.untilTick);
  }
  h = mixInt(h, state.alliances.length);
  for (const al of state.alliances) {
    h = mixInt(h, al.a);
    h = mixInt(h, al.b);
    h = mixInt(h, al.expiresTick);
  }
  h = mixInt(h, state.allianceRequests.length);
  for (const r of state.allianceRequests) {
    h = mixInt(h, r.from);
    h = mixInt(h, r.to);
    h = mixInt(h, r.expiresTick);
  }
  // Treaties (treaty.ts): peace deals and pacts, offers, refusal cooldowns, recent fights.
  const treaties = state.treaties ?? [];
  h = mixInt(h, treaties.length);
  for (const t of treaties) {
    h = mixInt(h, t.a);
    h = mixInt(h, t.b);
    h = mixInt(h, t.kind === 'peace' ? 1 : 2);
    h = mixInt(h, t.endTick);
    h = mixInt(h, t.breakTick);
    h = mixInt(h, t.breaker);
  }
  const offers = state.treatyOffers ?? [];
  h = mixInt(h, offers.length);
  for (const o of offers) {
    h = mixInt(h, o.from);
    h = mixInt(h, o.to);
    h = mixInt(h, o.kind === 'peace' ? 1 : 2);
    h = mixInt(h, TREATY_TERMS.indexOf(o.theyGive));
    h = mixInt(h, TREATY_TERMS.indexOf(o.youGive));
    h = mixInt(h, o.seconds);
    h = mixInt(h, o.expiresTick);
  }
  for (const list of [state.treatyCooldowns ?? [], state.fights ?? []]) {
    h = mixInt(h, list.length);
    for (const v of list) h = mixInt(h, v);
  }
  h = mixInt(h, state.allyRequests.length);
  for (const r of state.allyRequests) {
    h = mixInt(h, r.from);
    h = mixInt(h, r.ally);
    h = mixInt(h, r.kind === 'attack' ? 1 : 2);
    h = mixInt(h, r.target);
    h = mixInt(h, r.expiresTick);
  }
  h = mixInt(h, state.allyPledges.length);
  for (const pl of state.allyPledges) {
    h = mixInt(h, pl.helper);
    h = mixInt(h, pl.friend);
    h = mixInt(h, pl.target);
    h = mixInt(h, pl.untilTick);
  }
  for (const a of state.attacks) {
    h = mixInt(h, a.id);
    h = mixInt(h, a.target);
    h = mixTroops(h, a.troops);
    // Air cover stall window (airwings.ts).
    h = mixInt(h, a.coverTick ?? -1);
    h = mixInt(h, a.coverPrevTaken ?? -1);
    h = mixInt(h, a.coverStalled ?? -1);
  }
  for (const u of state.units) {
    h = mixInt(h, u.id);
    h = mixInt(h, Math.round(u.x * 100));
    h = mixInt(h, Math.round(u.y * 100));
    h = mixFloat(h, u.hp);
    h = mixTroops(h, u.troops);
    // Orders and chase / spearhead state (navy.ts, tanks.ts).
    h = mixInt(h, u.state);
    h = mixInt(h, u.target);
    h = mixInt(h, u.pathPos);
    h = mixInt(h, u.path.length);
    h = mixFloat(h, u.cargo);
    h = mixInt(h, u.chase ?? 0);
    h = mixInt(h, u.chaseLost ?? 0);
    h = mixInt(h, u.launch ?? -1);
    h = mixFloat(h, u.strength0 ?? -1);
    h = mixInt(h, u.targetOwner ?? 0);
    // Stances, stations, veterancy and division modes (naval2.ts, armor2.ts).
    h = mixInt(h, u.stance ? WARSHIP_STANCES.indexOf(u.stance) + 1 : 0);
    h = mixInt(h, u.station ?? -1);
    h = mixFloat(h, u.xp ?? 0);
    h = mixInt(h, u.vet ?? 0);
    h = mixInt(h, u.mode ? DIVISION_MODES.indexOf(u.mode) + 1 : 0);
    h = mixInt(h, u.retryTick ?? 0);
    if (u.wading) h = mixInt(h, u.wading); // Amphibious Tanks (specials.ts)
    if (u.fixed) h = mixInt(h, u.fixed | 0x20000); // Follow my war: pinned (warTarget.ts)
    if (u.detour !== undefined) h = mixInt(h, u.detour | 0x40000000); // a following division's detour (armor2.ts)
    if (u.cruiseReady !== undefined) h = mixInt(h, u.cruiseReady ^ 0x2c1b3c6d); // cruise missile reload (units.ts)
    if (u.revealedUntil !== undefined) h = mixInt(mixInt(h, 0x535256), u.revealedUntil); // a submarine seen after it fired (units.ts)
    if (u.ended !== undefined) h = mixInt(mixInt(h, 0x454e44), u.ended); // a division's last spearhead end (armor2.ts)
    if (u.blitz) h = mixInt(h, 0x424c5a); // a blitz under way (blitz.ts)
    if (u.blitzReady !== undefined) h = mixInt(mixInt(h, 0x424c52), u.blitzReady);
    if (u.flakWear) h = mixFloat(mixInt(h, 0x464c4b), u.flakWear); // flak wear (defense.ts)
    if (u.trapLoss) h = mixFloat(mixInt(h, 0x545250), u.trapLoss); // tank trap losses (defense.ts)
    if (u.shoreLoss) h = mixFloat(mixInt(h, 0x53484c), u.shoreLoss); // shore gun losses on a transport (defense.ts)
    if (u.radarLock) { // Tracking Radar locks and who sees it now (defense.ts)
      h = mixInt(h, 0x52444c);
      for (const v of u.radarLock) h = mixInt(h, v);
    }
    if (u.radarSeen) {
      h = mixInt(h, 0x524453);
      for (const v of u.radarSeen) h = mixInt(h, v);
    }
    if (u.aims) { // stealth multi-target aim points still to bomb (units.ts)
      h = mixInt(mixInt(h, 0x41494d), u.aims.length);
      for (const v of u.aims) h = mixInt(h, v);
    }
  }
  // Recent wars (naval2.ts).
  const wm = state.warMemory ?? [];
  h = mixInt(h, wm.length);
  for (const v of wm) h = mixInt(h, v);
  // Units under construction (navy.ts, tanks.ts).
  const queue = state.unitQueue ?? [];
  h = mixInt(h, queue.length);
  for (const q of queue) {
    h = mixInt(h, q.id);
    h = mixInt(h, q.owner);
    h = mixInt(h, q.tile);
    h = mixInt(h, q.readyTick);
    h = mixTroops(h, q.troops);
  }
  // A continued game, the owner console's switches and the settings it can change (admin.ts).
  h = mixInt(h, state.continued ? 1 : 0);
  // Seasons (seasons.ts): the game rule. The season, snow line and sea ice are derived from the tick, playStartTick
  // and the map height (both hashed), so nothing else is stored.
  h = mixInt(h, seasonEffectsOn(state) ? 0x5ea1 : 0x5ea0);
  h = mixInt(h, state.playStartTick);
  const ad = state.admin;
  if (ad) {
    h = mixInt(h, (ad.aiFrozen ? 1 : 0) | 4);
    for (const list of [ad.aiPassive, ad.godMode, ad.revealIntel]) {
      h = mixInt(h, list.length);
      for (const id of list) h = mixInt(h, id);
    }
    h = mixStr(h, state.settings.difficulty);
    h = mixFloat(h, state.settings.modifiers.peaceMinutes);
  }
  // Tutorial rules (tutorialScenario.ts).
  const tu = state.tutorial;
  if (tu) {
    h = mixStr(h, tu.chapter);
    h = mixInt(h, tu.human);
    h = mixInt(h, (tu.noElimination ? 1 : 0) | (tu.doctrinesEarly ? 2 : 0) | 8);
    h = mixInt(h, tu.minTiles);
    h = mixInt(h, tu.home);
    h = mixInt(h, tu.frozen.length);
    for (const id of tu.frozen) h = mixInt(h, id);
  }
  for (const b of state.barrages) {
    h = mixInt(h, b.id);
    h = mixInt(h, b.tile);
    h = mixInt(h, b.hitTick);
    h = mixFloat(h, b.artillery);
    h = mixFloat(h, b.radius ?? 0);
  }
  h = mixInt(h, state.buildings.size);
  for (const b of state.buildings.values()) {
    h = mixInt(h, b.id);
    h = mixInt(h, b.owner);
    h = mixInt(h, b.level);
    h = mixFloat(h, b.upgradeLeft);
    h = mixFloat(h, b.cooldown);
    h = mixFloat(h, b.dropCooldown);
    h = mixInt(h, b.disabledUntil);
    h = mixFloat(h, b.hp);
    // Bulk build queue (bulkbuild.ts).
    h = mixInt(h, b.queuedLevels || 0);
    if (b.queuedPaid) {
      h = mixFloat(h, b.queuedPaid.gold);
      h = mixFloat(h, b.queuedPaid.iron);
    }
  }
  // Air wings, support zones, raids, stored aircraft, mission planes (airwings.ts).
  h = hashAir(state, h, mixInt, mixFloat);
  // Unit variants, recon reveals, hold zones, recon timers (variants.ts).
  h = hashArsenal(state, h, mixInt, mixFloat);
  // War targets and auto recon (warTarget.ts).
  h = hashFollow(state, h, mixInt);
  h = hashBlitz(state, h, mixInt); // land held by a blitz (blitz.ts)
  h = hashAntiRadar(state, h, mixInt); // SAM radar marks, anti-radar reloads, escort flags (antiRadar.ts)
  // Fog of war vision (fog.ts); nothing without the rule.
  h = hashFog(state, h, mixInt);
  // Supply lines: damaged hubs, sunk convoys, cut sources, link ends (supplylines.ts).
  h = hashSupplyLines(state, h, mixInt);
  return h >>> 0;
}
