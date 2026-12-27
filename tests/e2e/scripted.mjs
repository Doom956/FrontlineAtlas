// The scripted players of the multiplayer e2e checks (mp-pillars, mp-arsenal). They do not earn their economy by
// play (that raced the clock and the AI): the spectator unlocks the owner console with a code made up for this run's
// local test server and grants land, resources, troops and the buildings the later steps need. A few buildings are
// still ordinary build orders from the players.
// Functions marked "in the page" run inside page.evaluate / waitForFunction: they may only use their argument and
// window.__borderfall, and return plain data.
import { randomBytes } from 'node:crypto';

/** The throwaway owner code of this run's local test server (ADMIN_CODE). Never a real one, never printed. */
export const OWNER_CODE = randomBytes(24).toString('hex');

/** Waits until `fn(arg)` is true in the page (the state a step waits for), else fails naming it. */
export async function waitState(page, fn, arg, what, ms = 30000) {
  try {
    await page.waitForFunction(fn, arg, { timeout: ms, polling: 100 });
  } catch (e) {
    throw new Error(`timed out: ${what} (${e.message.split('\n')[0]})`);
  }
}

/** Waits until this client has run `n` more turns (100 ms each online): every order sent before has landed by then. */
export async function turnsLater(page, n) {
  const t = await page.evaluate(() => window.__borderfall.turn());
  await waitState(page, (t) => window.__borderfall.turn() >= t, t + n, `${n} more turns`, 30000 + n * 200);
}

/** Sends an order and fails if the client itself refuses it (online the sim's own refusal only shows in the state). */
export async function order(page, action) {
  const r = await page.evaluate((a) => window.__borderfall.dispatch(a), action);
  if (!r.ok) throw new Error(`${action.op ?? action.type} refused: ${r.reason}`);
  return r;
}

/** Unlocks the owner console on a connected page on the menu (as spectate.e2e.mjs does), then closes it again. */
export async function unlockConsole(page) {
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Shift+Backslash');
  await page.waitForSelector('[data-test=terminal-line]:not(.hidden)');
  await page.fill('[data-test=terminal-line] input', OWNER_CODE);
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-test=admin-console]:not(.hidden)', { timeout: 15000 });
  await page.click('[data-test=admin-console] [aria-label="Close"]');
}

/**
 * Start tiles on one half of the map, best first. A start claims the free land within the map's start radius (a
 * flood fill, like the sim), so the oil (and if possible the iron) a scripted player needs is inside its first
 * territory: a well (and a mine) can be built at once, without attacking anyone for them.
 * Tiers: 0 = oil, iron (well and mine sites far enough apart for the spacing rule) and coast inside the start;
 * 1 = oil and coast inside, iron near; 2 = oil and coast inside; 3 = oil near (taken by expanding), iron and coast
 * near; 4 = coast only.
 */
export function spawnCandidates({ side, count }) {
  const s = window.__borderfall.getState();
  const { width: w, height: h } = s.map;
  const T = s.map.terrain, RES = s.map.resource, OWN = s.map.owner, COAST = s.map.coastal, FALL = s.map.fallout;
  const R = { small: 5, medium: 6, large: 7, huge: 8 }[s.mapClass] ?? 6;
  const GAP = { small: 10, medium: 12, large: 14, huge: 15 }[s.mapClass] ?? 12;
  const minCap = R * 3 + 2 + 8;
  const land = (i) => T[i] > 1;
  const caps = s.players.filter((p) => p.id && p.id !== s.humanId && p.capital >= 0).map((p) => [p.capital % w, Math.floor(p.capital / w)]);
  // oil deposits on (or next to) our half
  const oilT = [];
  for (let i = 0; i < RES.length; i++) {
    if (RES[i] !== 2 || !land(i)) continue;
    const x = i % w;
    if (side === 'left' ? x < w / 2 + R : x >= w / 2 - R) oilT.push(i);
  }
  // distance to the nearest deposit of `res` within 16 tiles (99 if none): a scan of the square around the tile
  const nearest = (res, x, y) => {
    let d = 99;
    for (let dy = -16; dy <= 16; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= h) continue;
      for (let dx = -16; dx <= 16; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= w) continue;
        const j = yy * w + xx;
        if (RES[j] === res && land(j)) d = Math.min(d, Math.hypot(dx, dy));
      }
    }
    return d;
  };
  const disk = (c) => {
    const cx = c % w, cy = Math.floor(c / w);
    const seen = new Set([c]);
    const out = [];
    const stack = [c];
    while (stack.length) {
      const i = stack.pop();
      out.push(i);
      const x = i % w, y = Math.floor(i / w);
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j < 0 || seen.has(j)) continue;
        seen.add(j);
        const dx = (j % w) - cx, dy = Math.floor(j / w) - cy;
        if (dx * dx + dy * dy > R * R) continue;
        if (!land(j) || OWN[j] !== 0 || FALL[j] > 0) continue;
        stack.push(j);
      }
    }
    return out;
  };
  const cheb2 = (a, b) => Math.max(Math.abs((a % w) - (b % w)), Math.abs(Math.floor(a / w) - Math.floor(b / w))) <= 2;
  const dist = (a, b) => Math.hypot((a % w) - (b % w), Math.floor(a / w) - Math.floor(b / w));
  const okTile = (i) => {
    const x = i % w, y = Math.floor(i / w);
    if (x < 8 || y < 8 || x >= w - 8 || y >= h - 8) return false;
    if ((side === 'left') !== (x < w / 2)) return false;
    if (!land(i) || OWN[i] !== 0 || FALL[i] > 0) return false;
    for (const [px, py] of caps) if (Math.hypot(px - x, py - y) < minCap) return false;
    return true;
  };
  // candidate centres: free land within R + 1 of an oil deposit on our half (tiers 0-2), plus a coarse grid (3-4)
  const cand = new Set();
  for (const o of oilT) {
    const ox = o % w, oy = Math.floor(o / w);
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dy * dy > R * R) continue;
      const x = ox + dx, y = oy + dy;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      if (okTile(y * w + x)) cand.add(y * w + x);
    }
  }
  // land connected to a tile, counted up to `cap` (a small island leaves no room to grow: the scripted players do
  // not sail)
  const comp = new Int32Array(T.length).fill(-1);
  const compSize = [];
  const landmass = (c, cap) => {
    if (comp[c] >= 0) return compSize[comp[c]];
    const id = compSize.length;
    let n = 0;
    const stack = [c];
    comp[c] = id;
    while (stack.length && n < cap) {
      const i = stack.pop();
      n++;
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= T.length || !land(j)) continue;
        if (comp[j] >= 0) {
          if (comp[j] !== id && compSize[comp[j]] >= cap) n = cap; // part of a mass already known to be big
          continue;
        }
        comp[j] = id;
        stack.push(j);
      }
    }
    // a capped count leaves part of the mass unlabelled: a later count that reaches it is big too (above)
    compSize.push(Math.min(n, cap));
    return n;
  };
  const BIG = 3000;
  const scored = [];
  const score = (c) => {
    const cx = c % w, cy = Math.floor(c / w);
    const D = disk(c);
    if (D.length < R * R * 2) return; // a sliver of land (most of the disk is water or taken)
    const mass = landmass(c, BIG);
    const coast = D.some((i) => COAST[i]);
    const oilIn = D.filter((i) => RES[i] === 2);
    const ironIn = D.filter((i) => RES[i] === 1);
    const wellSites = oilIn.length ? D.filter((i) => oilIn.some((o) => cheb2(i, o))) : [];
    const mineSites = ironIn.length ? D.filter((i) => ironIn.some((o) => cheb2(i, o))) : [];
    let pair = false;
    for (const a of wellSites) {
      for (const b of mineSites) if (dist(a, b) >= GAP) { pair = true; break; }
      if (pair) break;
    }
    const ironNear = ironIn.length ? 0 : nearest(1, cx, cy);
    const oilNear = oilIn.length ? 0 : nearest(2, cx, cy);
    const coastNear = coast;
    let tier;
    if (oilIn.length && coast && pair) tier = 0;
    else if (oilIn.length && coast && ironNear <= 16) tier = 1;
    else if (oilIn.length && coast) tier = 2;
    else if (coastNear && oilNear <= 16 && ironNear <= 16) tier = 3;
    else if (coastNear) tier = 4;
    else return;
    if (mass < BIG) tier += 10; // only if nothing else is left
    // within a tier: more land at the start, deposits closer
    scored.push([tier, -D.length + ironNear * 2 + oilNear * 2, c]);
  };
  for (const c of cand) score(c);
  // no oil start on a big landmass: a coarse grid over our half (oil and iron near, or at least a coast)
  if (!scored.some((e) => e[0] <= 2)) for (let y = 8; y < h - 8; y += 4) for (let x = 8; x < w - 8; x += 4) if (okTile(y * w + x)) score(y * w + x);
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return scored.slice(0, count ?? 12).map((e) => ({ tile: e[2], tier: e[0] }));
}

/**
 * Picks a start on one half of the map (spawnCandidates). If the 12 s spawn phase ends first the game places the
 * start, which is just as good: the console grants what the start lacks.
 */
export async function spawnByClick(page, side, log) {
  const cands = await page.evaluate(spawnCandidates, { side, count: 12 });
  if (!cands.length) throw new Error('no coastal land to spawn on');
  const capital = () => page.evaluate(() => { const s = window.__borderfall.getState(); const p = s.players[s.humanId]; return p.spawned ? p.capital : -1; });
  for (const c of cands) {
    if ((await page.evaluate(() => window.__borderfall.getState().phase)) !== 'spawn') break;
    await page.evaluate((t) => window.__borderfall.dispatch({ type: 'spawn', tile: t }), c.tile);
    await page
      .waitForFunction(() => { const s = window.__borderfall.getState(); return s.phase !== 'spawn' || s.players[s.humanId].spawned; }, null, { timeout: 1500, polling: 100 })
      .catch(() => {});
    const cap = await capital();
    if (cap >= 0) {
      log(side, 'start', cap, cap === c.tile ? `tier ${c.tier}` : `(not our pick ${c.tier}/${c.tile}: placed by the game)`);
      return;
    }
  }
  await waitState(page, () => { const s = window.__borderfall.getState(); return s.players[s.humanId].spawned; }, null, `${side} start`);
  log(side, 'the game placed this start', await capital());
}

/** In the page: who we are and where. */
function myself() {
  const s = window.__borderfall.getState();
  const p = s.players[s.humanId];
  return { id: p.id, capital: p.capital, tiles: p.tiles };
}

/**
 * The console's grant to each player, sent by the unlocked spectator `owner`: AIs leave them alone, plenty of every
 * resource, and a wide piece of land round the capital (room to build at the 10 tile spacing). The land stops half way
 * to the other player, so neither takes the other's start.
 */
export async function grantEconomy(owner, players) {
  const who = await Promise.all(players.map((pg) => pg.evaluate(myself)));
  const w = await owner.evaluate(() => window.__borderfall.getState().map.width);
  for (let k = 0; k < players.length; k++) {
    const { id, capital } = who[k];
    let radius = 20;
    for (const o of who) if (o.id !== id) radius = Math.min(radius, Math.floor(Math.hypot((o.capital % w) - (capital % w), Math.floor(o.capital / w) - Math.floor(capital / w)) / 2));
    await order(owner, { type: 'admin', op: 'aiPassive', player: id, flag: true });
    for (const key of ['gold', 'iron', 'oil', 'science']) await order(owner, { type: 'admin', op: 'addResource', player: id, key, amount: key === 'gold' ? 1e7 : 50000 });
    await order(owner, { type: 'admin', op: 'paintTiles', player: id, tile: capital, amount: radius });
    await waitState(
      players[k],
      (min) => { const s = window.__borderfall.getState(); const p = s.players[s.humanId]; return p.iron >= 20000 && p.oil >= 20000 && p.tiles > min; },
      who[k].tiles + 100,
      `the console grant to player ${id}`,
    );
  }
}

/** Troops at home for a tank division (it takes armor, with infantry and artillery along). */
export async function grantTroops(owner, page) {
  const { id } = await page.evaluate(myself);
  await order(owner, { type: 'admin', op: 'addTroops', player: id, troops: { infantry: 5000, armor: 12000, artillery: 2000 } });
  await waitState(page, () => { const s = window.__borderfall.getState(); return s.players[s.humanId].troops.armor >= 6000; }, null, `armor for player ${id}`);
}

/**
 * In the page: a free tile for a building of `type`, nearest the capital, 12+ tiles from every building (the rule is
 * 10 on a small map), -1 = none. A port goes on any coast of a real sea (the console claims the tile); everything else
 * on our own land.
 */
export function freeSite(type) {
  const s = window.__borderfall.getState();
  const me = s.humanId;
  const { width: w, terrain: T, owner: OWN, building: B, coastal: COAST, fallout: FALL } = s.map;
  const cap = s.players[me].capital;
  const bs = [...s.buildings.values()].map((b) => [b.tile % w, Math.floor(b.tile / w)]);
  const around = (i) => [i % w > 0 ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w].filter((j) => j >= 0 && j < T.length);
  const size = new Map(); // water tile -> tiles of its sea
  const sea = (start) => {
    if (!size.has(start)) {
      const seen = [start];
      const mark = new Set(seen);
      for (let k = 0; k < seen.length; k++) for (const j of around(seen[k])) if (T[j] <= 1 && !mark.has(j)) { mark.add(j); seen.push(j); }
      for (const i of seen) size.set(i, seen.length);
    }
    return size.get(start);
  };
  const found = [];
  for (let i = 0; i < OWN.length; i++) {
    if (T[i] <= 1 || B[i] !== 0 || FALL[i] > 0) continue;
    if (type === 'port' ? !COAST[i] || (OWN[i] !== me && s.players[OWN[i]]?.isHuman) : OWN[i] !== me) continue;
    if (type === 'airfield' && (T[i] === 5 || T[i] === 7)) continue;
    const x = i % w, y = Math.floor(i / w);
    if (bs.some(([bx, by]) => Math.hypot(bx - x, by - y) < 12)) continue;
    found.push([Math.hypot(x - (cap % w), y - Math.floor(cap / w)), i]);
  }
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const hit = type === 'port' ? found.find(([, i]) => around(i).some((j) => T[j] <= 1 && sea(j) >= 300)) : found[0];
  return hit ? hit[1] : -1;
}

/** In the page: our finished building of this type on this tile (or any tile). */
function built({ type, tile }) {
  const s = window.__borderfall.getState();
  return [...s.buildings.values()].some((b) => b.owner === s.humanId && b.type === type && b.buildLeft <= 0 && (tile === undefined || b.tile === tile));
}

/**
 * Gives the player of `page` a finished building of `type` and returns its tile: an ordinary build order of the
 * player's own, or, with `owner` (the unlocked spectator), placed by the console at `level`.
 */
export async function placeBuilding(page, type, { owner, level } = {}) {
  const tile = await page.evaluate(freeSite, type);
  if (tile < 0) throw new Error(`no free tile for a ${type}`);
  if (owner) await order(owner, { type: 'admin', op: 'placeBuilding', player: (await page.evaluate(myself)).id, key: type, tile, amount: level ?? 1 });
  else await order(page, { type: 'build', building: type, tile });
  await waitState(page, built, { type, tile }, `${owner ? 'console' : 'build order'}: ${type} at ${tile}`);
  return tile;
}
