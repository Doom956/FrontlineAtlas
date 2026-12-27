// Multiplayer check of the Arsenal (round 2): production server on port 8099, two players + a spectator, two games.
//   Game 1 (normal research, fast game, very high gold, instant building): labs, a Shift+drag box upgrade x3 through the
//     building selection bar, then a Port and a Factory, both buy Navigation, A buys a navy fork from the Arsenal card
//     (T, Arsenal tab, Destroyers), the other branch and a mastery without its prerequisite are refused, B researches
//     Fortification (Research tab, science) and buys Mechanization and a special (Amphibious Tanks); the orders are
//     delivered after their timers.
//   Game 2 (every tech unlocked): variant warships (carrier, submarine, destroyer, battleship), a tank division, recon
//     flights, a strategic mission with a carrier at sea, minefields around ports.
// Hashes must match on all three clients in both games, and no console errors.
// The economy is granted through the owner console by the spectator (scripted.mjs), with a code made up for this run;
// the labs and Factories are the players' own build orders.
//   npm run build && node tests/e2e/mp-arsenal.e2e.mjs      Screenshots: /tmp/borderfall-shots/arsenal-mp-*.png
import { spawn, execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { grantEconomy, grantTroops, order, OWNER_CODE, placeBuilding, spawnByClick, turnsLater, unlockConsole, waitState } from './scripted.mjs';

const require = createRequire(import.meta.url);
let pw;
try {
  pw = require('playwright');
} catch {
  pw = createRequire(join(execSync('npm root -g').toString().trim(), 'x.js'))('playwright');
}
const OUT = '/tmp/borderfall-shots';
mkdirSync(OUT, { recursive: true });
const W = 1280;
const H = 800;
const PORT = Number(process.env.E2E_PORT) || 8099; // E2E_PORT: another port when several runs share the machine
const URL = `http://127.0.0.1:${PORT}/`;
const errors = [];
const servers = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const fail = (m) => {
  throw new Error(m);
};

async function startServer(port, env = {}) {
  if (await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false)) fail(`port ${port} is already in use (set E2E_PORT)`);
  const proc = spawn('node', ['server-dist/index.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stderr.on('data', (d) => process.stderr.write(`[srv err] ${d}`));
  servers.push(proc);
  for (let k = 0; k < 100; k++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return proc;
    } catch {
      /* not yet */
    }
    await sleep(100);
  }
  fail('server did not start');
}
const browser = await pw.chromium.launch({ args: ['--use-gl=angle', '--enable-unsafe-swiftshader'] });
async function newClient(label) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && errors.push(`[${label}] ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`[${label}] pageerror: ${e.message}`));
  await page.goto(URL);
  await page.waitForFunction(() => !!window.__borderfall);
  return { label, ctx, page };
}
const shot = async (page, name) => page.screenshot({ path: `${OUT}/arsenal-mp-${name}.png` });
async function setName(page, name) {
  await page.click('[data-test=menu-mp]');
  const input = page.locator('[data-test=mp-name]');
  await input.fill(name);
  await input.dispatchEvent('change');
  await page.waitForFunction(() => /online/i.test(document.querySelector('[data-test=net-status]')?.textContent ?? ''), null, { timeout: 10000 });
}
async function waitGame(page, timeout = 30000) {
  await page.waitForFunction(() => !!window.__borderfall.mp() && window.__borderfall.turn() >= 0 && !document.querySelector('.menu:not(.hidden)'), null, { timeout });
}
/**
 * After a hash mismatch: the host pauses, the clients settle on one turn, and each state's top-level parts (and each
 * player's fields) are fingerprinted, so the report names what differs.
 */
async function diffParts(pages) {
  await pages[0].click('[data-test=pause]').catch(() => {});
  await sleep(4000);
  const prints = await Promise.all(pages.map((pg) =>
    pg.evaluate(() => {
      const fp = (v) => {
        const str = JSON.stringify(v, (_k, x) => (x instanceof Map ? [...x.entries()] : x instanceof Set ? [...x] : ArrayBuffer.isView(x) ? Array.from(x).reduce((h, y, i) => (h * 31 + y * (i + 1)) | 0, 7) : x)) ?? 'undefined';
        let h = 0;
        for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
        return h;
      };
      const s = window.__borderfall.getState();
      const out = { turn: window.__borderfall.turn() };
      for (const k of Object.keys(s)) if (k !== 'players' && k !== 'map') out[k] = fp(s[k]);
      for (const k of Object.keys(s.map)) out[`map.${k}`] = fp(s.map[k]);
      for (const p of s.players) for (const k of Object.keys(p)) out[`p${p.id}.${k}`] = fp(p[k]);
      return out;
    })));
  const keys = new Set(prints.flatMap((x) => Object.keys(x)));
  const diff = {};
  for (const k of keys) if (new Set(prints.map((x) => x[k])).size > 1) diff[k] = prints.map((x) => x[k]);
  return diff;
}
async function compareHashes(pages, minCommon = 3) {
  const maps = await Promise.all(pages.map((p) => p.evaluate(() => window.__borderfall.hashes())));
  const common = Object.keys(maps[0]).filter((t) => maps.every((m) => t in m));
  for (const t of common) {
    const vals = maps.map((m) => m[t]);
    if (new Set(vals).size !== 1) {
      log(`hash mismatch at turn ${t}: ${vals.join(' ')}; state parts that differ:`, JSON.stringify(await diffParts(pages)));
      fail(`hash mismatch at turn ${t}: ${vals.join(' ')}`);
    }
  }
  if (common.length < minCommon) fail(`only ${common.length} common hash turns`);
  return common.map(Number).sort((a, b) => a - b);
}
const dispatch = (page, action) => page.evaluate((a) => window.__borderfall.dispatch(a), action);
const ownBuildings = (page) =>
  page.evaluate(() => {
    const s = window.__borderfall.getState();
    return [...s.buildings.values()].filter((b) => b.owner === s.humanId).map((b) => ({ tile: b.tile, type: b.type, level: b.level, left: b.buildLeft }));
  });
const me = (page) =>
  page.evaluate(() => {
    const s = window.__borderfall.getState();
    const p = s.players[s.humanId];
    return { id: p.id, gold: Math.round(p.gold), iron: Math.round(p.iron), oil: Math.round(p.oil), techs: [...p.techs], researching: p.researching, procuring: (p.procuring ?? []).map((o) => o.tech), science: Math.round(p.science) };
  });
/** Every client's view of player `id`'s research (spectator included). */
const researchOf = (page, id) => page.evaluate((id) => { const p = window.__borderfall.getState().players[id]; return `${p.researching}|${(p.procuring ?? []).map((o) => `${o.tech}@${o.readyTick}`).join(',')}|${[...p.techs].sort().join(',')}`; }, id);

async function lobby(rules, toggles) {
  const A = await newClient('A');
  const B = await newClient('B');
  await setName(A.page, 'Alice');
  await A.page.click('[data-test=mp-create]');
  await A.page.waitForSelector('[data-test=lobby-code]');
  const code = (await A.page.textContent('[data-test=lobby-code]')).trim();
  await A.page.locator('.setup-field:has(.form-label:text-is("Size")) .btn', { hasText: 'Small' }).click();
  // Easy AI nations: on harder ones a scripted player was sometimes wiped out before it could build a Port
  const easy = A.page.locator('[role=group][aria-label="Difficulty"] .btn', { hasText: /^Easy$/ }).first();
  if (await easy.count()) await easy.click();
  else log('no Difficulty buttons in the lobby, AI stays on its default');
  // the less-used rules are folded under "More rules"
  await A.page.click('[data-test=more-rules]');
  for (const rule of rules) {
    // a label, or [group name, label] for a button whose label is used by more than one rule ("Fast")
    const [group, label] = Array.isArray(rule) ? rule : [null, rule];
    const scope = group ? `.rules-col [role=group][aria-label="${group}"] .btn` : '.rules-col .btn';
    const b = A.page.locator(scope, { hasText: new RegExp(`^${label.replace(/[×]/g, '\\$&')}$`) }).first();
    if (!(await b.count())) fail(`rule button ${label} not found`);
    await b.click();
  }
  for (const name of toggles) {
    const t = A.page.locator(`.rules-col [role=switch][aria-label="${name}"]`).first();
    if (!(await t.count())) fail(`switch ${name} not found`);
    if ((await t.getAttribute('aria-checked')) !== 'true') await t.click();
  }
  await setName(B.page, 'Bob');
  await B.page.fill('[data-test=mp-code]', code.toLowerCase());
  await B.page.click('[data-test=mp-join]');
  await B.page.waitForSelector('[data-test=lobby-players] li:nth-child(2)');
  await A.page.click('[data-test=mp-start]');
  await Promise.all([waitGame(A.page), waitGame(B.page)]);
  await Promise.all([spawnByClick(A.page, 'left', log), spawnByClick(B.page, 'right', log)]);
  const C = await newClient('C');
  await setName(C.page, 'Cy');
  await unlockConsole(C.page);
  await C.page.fill('[data-test=mp-code]', code);
  await C.page.click('[data-test=mp-watch]');
  await waitGame(C.page);
  await A.page.waitForFunction(() => window.__borderfall.getState().phase === 'playing', null, { timeout: 30000 });
  return { A, B, C, code };
}
async function closeAll(cs) {
  for (const c of cs) await c.ctx.close();
}

async function waitFor(fn, ms, what) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return;
    await sleep(1000);
  }
  fail(`timed out: ${what}`);
}

/** Our warships of this variant (any variant when none is given): afloat, and in the build queue. */
const shipsOf = (pg, variant) =>
  pg.evaluate((v) => {
    const s = window.__borderfall.getState();
    const me = s.humanId;
    return {
      afloat: s.units.filter((u) => u.owner === me && u.type === 'warship' && (!v || u.variant === v)).length,
      queued: (s.unitQueue ?? []).filter((q) => q.owner === me && q.type === 'warship' && (!v || q.variant === v)).length,
    };
  }, variant ?? null);
/** Variants each label's ships were seen afloat with (a new submarine can be sunk by AI destroyers within seconds). */
const seenShips = { A: new Set(), B: new Set() };
/**
 * Orders a warship and checks it appeared (online an order is only checked when its turn runs, so dispatch says ok
 * either way): sent again up to twice, with what the port and the purse looked like when it did not appear.
 */
async function orderShip(label, pg, port, variant) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await shipsOf(pg, variant);
    log(label, 'buildWarship', variant ?? 'default', JSON.stringify(await dispatch(pg, { type: 'buildWarship', port, ...(variant ? { variant } : {}) })));
    for (let k = 0; k < 16; k++) {
      await sleep(500);
      const now = await shipsOf(pg, variant);
      if (now.afloat > before.afloat) seenShips[label].add(variant ?? 'any');
      if (now.afloat > before.afloat || now.queued > before.queued) return true;
    }
    log(label, `no ${variant ?? 'warship'} after the order:`, JSON.stringify(await pg.evaluate((port) => {
      const s = window.__borderfall.getState();
      const me = s.humanId;
      const p = s.players[me];
      const b = [...s.buildings.values()].find((x) => x.tile === port);
      return { port: b ? { owner: b.owner, type: b.type, level: b.level, buildLeft: b.buildLeft, upgradeLeft: b.upgradeLeft } : null, gold: Math.round(p.gold), iron: Math.round(p.iron), oil: Math.round(p.oil), warships: s.units.filter((u) => u.owner === me && u.type === 'warship').length, events: s.events.filter((e) => e.players?.includes(me)).slice(-4).map((e) => e.message) };
    }, port)));
  }
  return false;
}
let exitCode = 0;
try {
  await startServer(PORT, { PUBLIC_START_SECONDS: '60', FIXED_SEED: process.env.FIXED_SEED ?? '12', ADMIN_CODE: OWNER_CODE });

  // ================================================================ game 1: research, Shift-select upgrade
  {
    const { A, B, C } = await lobby(['Very high', 'Instant', '×3', ['Game speed', 'Fast']], []);
    log('game 1 playing', JSON.stringify(await me(A.page)));
    // land and resources from the console, then a lab each as the players' own build order
    await grantEconomy(C.page, [A.page, B.page]);
    for (const pg of [A.page, B.page]) log('lab', await placeBuilding(pg, 'lab'));
    // ---- A: Shift+drag a box over its lab and capital city, then Upgrade x3 on the selection bar
    const before = await ownBuildings(A.page);
    const lab = before.find((b) => b.type === 'lab');
    if (!lab) fail('A has no lab');
    const box = await A.page.evaluate((labTile) => {
      const b = window.__borderfall;
      const s = b.getState();
      const w = s.map.width;
      const cap = s.players[s.humanId].capital;
      const pts = [labTile, cap].map((t) => ({ x: t % w, y: Math.floor(t / w) }));
      const cam = b.camera();
      cam.centerOn((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
      const sc = pts.map((p) => cam.tileToScreen(p.x + 0.5, p.y + 0.5));
      const pad = 30;
      return { x0: Math.min(sc[0].x, sc[1].x) - pad, y0: Math.min(sc[0].y, sc[1].y) - pad, x1: Math.max(sc[0].x, sc[1].x) + pad, y1: Math.max(sc[0].y, sc[1].y) + pad };
    }, lab.tile);
    // the camera moved: two frames so the screen matches it
    await A.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const inside = (x, y) => x >= 4 && y >= 60 && x <= W - 4 && y <= H - 120;
    if (!inside(box.x0, box.y0) || !inside(box.x1, box.y1)) log('note: box partly off the map area', JSON.stringify(box));
    await A.page.keyboard.down('Shift');
    await A.page.mouse.move(box.x0, box.y0);
    await A.page.mouse.down();
    await A.page.mouse.move((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, { steps: 5 });
    await A.page.mouse.move(box.x1, box.y1, { steps: 5 });
    await A.page.mouse.up();
    await A.page.keyboard.up('Shift');
    const bar = A.page.locator('[data-test=building-selection]');
    await bar.waitFor({ state: 'visible', timeout: 5000 });
    const barText = (await bar.innerText()).replace(/\s+/g, ' ');
    log('selection bar:', barText);
    await shot(A.page, 'g1-selection');
    await A.page.click('[data-test=upgrade-x3]');
    // online, the upgrade lands when its turn runs (slower on a busy machine)
    for (let k = 0; k < 30; k++) {
      await sleep(1000);
      if (((await ownBuildings(A.page)).find((b) => b.tile === lab.tile)?.level ?? 0) >= lab.level + 3) break;
    }
    const after = await ownBuildings(A.page);
    const labAfter = after.find((b) => b.tile === lab.tile);
    log('A lab level', lab.level, '->', labAfter.level, JSON.stringify(after.map((b) => `${b.type}:${b.level}`)));
    if (labAfter.level < lab.level + 3) fail(`Shift-select upgrade x3 did not raise the lab 3 levels (${lab.level} -> ${labAfter.level})`);
    // B orders the same action raw (its lab x3)
    const bLab = (await ownBuildings(B.page)).find((b) => b.type === 'lab');
    await order(B.page, { type: 'upgradeBuildings', tiles: [bLab.tile], levels: 3 });
    await waitState(B.page, ({ tile, level }) => [...window.__borderfall.getState().buildings.values()].some((b) => b.tile === tile && b.level >= level), { tile: bLab.tile, level: bLab.level + 3 }, "B's lab upgrade");
    await Promise.all([A.page.keyboard.press('Escape')]);

    // ---- Arsenal items are bought with gold + iron / oil (granted above) and navy items need a Port: a Port each from
    // the console, B's Factory as its own build order
    for (const pg of [A.page, B.page]) await placeBuilding(pg, 'port', { owner: C.page });
    await placeBuilding(B.page, 'factory');
    // B researches Fortification meanwhile (Research tab: science, one at a time)
    await order(B.page, { type: 'research', tech: 'fortification' });
    log('A', JSON.stringify(await me(A.page)), 'B', JSON.stringify(await me(B.page)));
    // the fork A buys from its card, what it then locks out
    const fork = 'destroyers';
    const otherBranch = 'submarines';
    const lockedAfter = ['submarines', 'navalMastery', 'carriers'];
    await waitFor(async () => (await me(B.page)).techs.includes('fortification'), 90000, 'B fortification');
    // the old research action on an Arsenal item is refused (bought instead): nothing changes
    await order(A.page, { type: 'research', tech: 'navigation' });
    await turnsLater(A.page, 15);
    if ((await me(A.page)).researching === 'navigation') fail('research on an Arsenal item (Navigation) was accepted');
    // both buy Navigation (iron only), delivered after its timer
    for (const pg of [A.page, B.page]) await order(pg, { type: 'procure', tech: 'navigation' });
    for (const pg of [A.page, B.page]) await waitFor(async () => { const m = await me(pg); return m.procuring.includes('navigation') || m.techs.includes('navigation'); }, 15000, 'Navigation on order');
    log('orders A / B', JSON.stringify((await me(A.page)).procuring), JSON.stringify((await me(B.page)).procuring));
    await waitFor(async () => (await me(A.page)).techs.includes('navigation') && (await me(B.page)).techs.includes('navigation'), 90000, 'navigation delivered');
    log('A', JSON.stringify(await me(A.page)));
    // A buys its fork from its Arsenal card: T opens the panel, the Arsenal tab, click the card, then confirm
    await A.page.mouse.move(W / 2, H / 2);
    await A.page.keyboard.press('KeyT');
    await A.page.click('[data-test=tab-arsenal]');
    await A.page.waitForSelector(`[data-test=tech-${fork}]`, { state: 'visible' });
    await shot(A.page, 'g1-arsenal-before');
    const goldBefore = (await me(A.page)).gold;
    // a path is a choice for the rest of the game: the first click selects the card, the detail pane's button confirms
    await A.page.click(`[data-test=tech-${fork}]`);
    await A.page.click('[data-test=detail-buy]');
    await waitFor(async () => (await me(A.page)).procuring.includes(fork), 20000, `${fork} on order after the card click`);
    // the order chip shows (read from the DOM: its countdown re-renders it every second, so a locator wait for a
    // stable visible element can time out while the chip is on screen)
    await A.page.waitForFunction((sel) => { const e = document.querySelector(sel); return !!e && e.getBoundingClientRect().width > 0; }, `[data-test=order-${fork}]`, { timeout: 10000 });
    log(`A paid ${goldBefore - (await me(A.page)).gold} gold (with income) for ${fork}`);
    await sleep(600);
    await shot(A.page, 'g1-arsenal-ordered');
    const subCard = await A.page.locator(`[data-test=tech-${otherBranch}]`).getAttribute('class');
    log(`A ${otherBranch} card after the order:`, subCard);
    // the other branch and a mastery without its prerequisite are refused
    // (online, dispatch only queues the order: the sim refuses it when the turn runs, so check the state after)
    for (const tech of lockedAfter) {
      await order(A.page, { type: 'procure', tech });
      await turnsLater(A.page, 15);
      const m = await me(A.page);
      log(`A orders ${tech}: on order ${m.procuring.join(',')}`);
      if (m.procuring.includes(tech) || m.techs.includes(tech)) fail(`${tech} was accepted (the fork / mastery lock did not hold)`);
    }
    // Mechanization needs Metallurgy: picking Fortification by hand above turned B's auto research off, so B has
    // Metallurgy only if its auto research got there first (that depends on how fast the machine runs the steps
    // before it); if not, B picks it by hand now (its science saved up meanwhile)
    if (!(await me(B.page)).techs.includes('metallurgy')) {
      await order(B.page, { type: 'research', tech: 'metallurgy' });
      await waitFor(async () => (await me(B.page)).techs.includes('metallurgy'), 90000, 'B metallurgy');
      log('B researched Metallurgy (Mechanization needs it)');
    }
    // B buys Mechanization (armor unlock, needs a Factory), then a special: Amphibious Tanks (Mechanization + Navigation)
    await order(B.page, { type: 'procure', tech: 'mechanization' });
    await waitFor(async () => { const m = await me(B.page); return m.procuring.includes('mechanization') || m.techs.includes('mechanization'); }, 15000, 'Mechanization on order');
    await waitFor(async () => (await me(B.page)).techs.includes('mechanization'), 90000, 'Mechanization delivered');
    await order(B.page, { type: 'procure', tech: 'amphibiousTanks' });
    await waitFor(async () => (await me(B.page)).procuring.includes('amphibiousTanks'), 15000, 'Amphibious Tanks on order');
    // let the clients settle on the same turn, then compare what each sees
    await turnsLater(A.page, 30);
    {
      const ids0 = { a: (await me(A.page)).id, b: (await me(B.page)).id };
      // clients run the same turns a moment apart: read again until they agree (a real desync never does)
      let views = [];
      for (let k = 0; k < 15; k++) {
        views = await Promise.all([A.page, B.page, C.page].map(async (pg) => `${await researchOf(pg, ids0.a)} / ${await researchOf(pg, ids0.b)}`));
        if (new Set(views).size === 1) break;
        await sleep(1000);
      }
      log('orders seen by A, B, C:', views[0]);
      if (new Set(views).size !== 1) fail(`clients disagree on orders:\n${views.join('\n')}`);
    }
    // delivery: Destroyers 25 s, Amphibious Tanks 35 s
    await waitFor(async () => (await me(A.page)).techs.includes(fork) && (await me(B.page)).techs.includes('amphibiousTanks'), 120000, 'orders delivered');
    await sleep(800);
    await shot(A.page, 'g1-arsenal-delivered');
    await A.page.keyboard.press('Escape');
    await turnsLater(A.page, 30);
    const ids = { a: (await me(A.page)).id, b: (await me(B.page)).id };
    let views = [];
    for (let k = 0; k < 15; k++) {
      views = await Promise.all([A.page, B.page, C.page].map(async (pg) => `${await researchOf(pg, ids.a)} / ${await researchOf(pg, ids.b)}`));
      if (new Set(views).size === 1) break;
      await sleep(1000);
    }
    log('research and orders seen by A, B, C:', views[0]);
    if (new Set(views).size !== 1) fail(`clients disagree on research:\n${views.join('\n')}`);
    const [va, vb] = views[0].split(' / ');
    if (!va.split('|')[2].split(',').includes(fork) || !vb.split('|')[2].split(',').includes('amphibiousTanks')) fail('the orders did not land');
    const common = await compareHashes([A.page, B.page, C.page], 10);
    log(`game 1: hashes agree on ${common.length} turns (${common[0]}..${common[common.length - 1]})`);
    const desync = await Promise.all([A.page, B.page, C.page].map((p) => p.evaluate(() => window.__borderfall.mp().desync)));
    if (desync.some(Boolean)) fail('game 1: a client was told it desynced');
    await shot(C.page, 'g1-spectator');
    await closeAll([A, B, C]);
  }

  // ================================================================ game 2: every tech, variant units in use
  {
    const { A, B, C } = await lobby(['Very high', 'Instant', 'All unlocked'], []);
    log('game 2 playing');
    // land and resources from the console, the Factory as each player's own build order, Port and Airfield placed
    await grantEconomy(C.page, [A.page, B.page]);
    const sites = {};
    for (const [label, pg] of [['A', A.page], ['B', B.page]]) {
      const factory = await placeBuilding(pg, 'factory');
      const port = await placeBuilding(pg, 'port', { owner: C.page, level: 5 });
      const airfield = await placeBuilding(pg, 'airfield', { owner: C.page, level: 5 });
      sites[label] = { port, airfield, factory };
    }
    log('built', JSON.stringify(sites));
    const orders = { A: ['carrier', 'submarine'], B: ['destroyer', 'battleship'] };
    log('resources before the ship orders', JSON.stringify(await Promise.all([A.page, B.page].map((pg) => pg.evaluate(() => { const s = window.__borderfall.getState(); const p = s.players[s.humanId]; return [Math.round(p.gold), Math.round(p.iron), Math.round(p.oil)]; })))));
    for (const [label, pg] of [['A', A.page], ['B', B.page]]) {
      const r = sites[label];
      for (const v of orders[label]) if (!(await orderShip(label, pg, r.port, v))) log(label, `the ${v} order never showed`);
      for (const kind of ['bomber', 'fighter']) await order(pg, { type: 'buildAircraft', airfield: r.airfield, kind });
      await order(pg, { type: 'setArmyMix', armor: 0.5, artillery: 0.1 });
    }
    // A's ordered ships, seen at least once (a lone new submarine can be sunk by AI destroyers before the check below)
    const seenA = seenShips.A;
    for (let k = 0; k < 40 && seenA.size < 2; k++) {
      for (const v of await A.page.evaluate(() => { const s = window.__borderfall.getState(); return s.units.filter((u) => u.owner === s.humanId && u.type === 'warship').map((u) => u.variant); })) seenA.add(v);
      await sleep(1000);
    }
    log('A ships seen', [...seenA].join(','));
    for (const [label, pg] of [['A', A.page], ['B', B.page]]) {
      await grantTroops(C.page, pg);
      log(label, 'tank', JSON.stringify(await order(pg, { type: 'buildTankDivision', tile: sites[label].factory })));
      await waitState(pg, () => { const s = window.__borderfall.getState(); const mine = (u) => u.owner === s.humanId && u.type === 'tankDivision'; return s.units.some(mine) || (s.unitQueue ?? []).some(mine); }, null, `${label}'s tank division`);
    }
    // recon over the other capital, from each airfield
    // the nearest land of another nation (a capital if one is near) within recon reach (90 tiles) of the airfield
    const capOf = (pg, airfield) =>
      pg.evaluate((af) => {
        const s = window.__borderfall.getState();
        const w = s.map.width;
        const ax = af % w, ay = Math.floor(af / w);
        let best = -1, bd = 85;
        for (const p of s.players) if (p.id && p.id !== s.humanId && p.alive && p.capital >= 0) {
          const d = Math.hypot((p.capital % w) - ax, Math.floor(p.capital / w) - ay);
          if (d < bd) { bd = d; best = p.capital; }
        }
        if (best >= 0) return best;
        for (let i = 0; i < s.map.owner.length; i++) {
          const o = s.map.owner[i];
          if (o <= 0 || o === s.humanId) continue;
          const d = Math.hypot((i % w) - ax, Math.floor(i / w) - ay);
          if (d < bd) { bd = d; best = i; }
        }
        return best;
      }, airfield);
    const foeA = await capOf(A.page, sites.A.airfield);
    const foeB = await capOf(B.page, sites.B.airfield);
    log('recon targets', foeA, foeB);
    if (foeA < 0) fail('no foreign land within recon reach of A');
    await order(A.page, { type: 'reconFlight', airfield: sites.A.airfield, tile: foeA });
    if (foeB >= 0) await order(B.page, { type: 'reconFlight', airfield: sites.B.airfield, tile: foeB });
    // fighters can shoot the plane down on the way (B's fly too): that also shows the order landed and the plane flew
    await waitState(A.page, () => { const s = window.__borderfall.getState(); return s.units.some((u) => u.owner === s.humanId && u.type === 'reconPlane') || (s.arsenal?.reveals ?? []).some((r) => (r.owner ?? r.viewer) === s.humanId) || s.events.some((e) => e.players?.includes(s.humanId) && e.message.includes('shot down a recon plane of')); }, null, "A's recon flight");
    // A sends its wing on a strategic mission (bombers may fly from the carrier when it is closer)
    await order(A.page, { type: 'setAirMission', airfield: sites.A.airfield, mission: 'strategic', target: foeA, refill: true });
    // (air.wings holds every nation's wings: only A's own, on this airfield, counts)
    await waitState(A.page, (af) => { const s = window.__borderfall.getState(); return s.air?.wings?.some((w) => w.owner === s.humanId && w.tile === af && w.mission === 'strategic') ?? false; }, sites.A.airfield, "A's strategic mission");
    // the recon plane may be home or gone by the check below: its flight was checked above
    await turnsLater(A.page, 100);
    const units = await A.page.evaluate(() => {
      const s = window.__borderfall.getState();
      const by = {};
      for (const u of s.units) {
        const k = `${u.owner}:${u.type}${u.variant ? `/${u.variant}` : ''}`;
        by[k] = (by[k] ?? 0) + 1;
      }
      // still being built at a port / factory counts too (ships queue one after another)
      for (const q of s.unitQueue ?? []) {
        const k = `${q.owner}:${q.type}${q.variant ? `/${q.variant}` : ''}:queued`;
        by[k] = (by[k] ?? 0) + 1;
      }
      const sunk = (s.events ?? []).filter((e) => e.kind === 'unitLost' && e.players.includes(s.humanId)).map((e) => e.message).slice(-5);
      const mines = s.players.filter((p) => p.id && p.alive && p.techs.includes('navalMines')).reduce((n, p) => n + [...s.buildings.values()].filter((b) => b.owner === p.id && b.type === 'port' && b.buildLeft <= 0).length, 0);
      return { by, sunk, reveals: s.arsenal?.reveals?.length ?? 0, revealOwners: (s.arsenal?.reveals ?? []).map((r) => r.owner ?? r.viewer), recon: s.arsenal?.reconReady?.length ?? 0, mines };
    });
    log('game 2 units', JSON.stringify(units));
    const aId = (await me(A.page)).id;
    const has = (k) => Object.keys(units.by).some((x) => x.startsWith(`${aId}:`) && x.includes(k));
    if (!has('/carrier') && !seenA.has('carrier')) fail('A never had a carrier');
    if (!has('/submarine') && !seenA.has('submarine')) fail('A never had a submarine');
    if (!has('/submarine')) log('A submarine lost after it was built', JSON.stringify(units.sunk));
    if (!has('tankDivision')) fail('A has no tank division');
    if (units.mines < 1) fail('no minefield (port of a Naval Mines holder)');
    await shot(A.page, 'g2-a');
    await shot(B.page, 'g2-b');
    await shot(C.page, 'g2-spectator');
    const common = await compareHashes([A.page, B.page, C.page], 10);
    log(`game 2: hashes agree on ${common.length} turns (${common[0]}..${common[common.length - 1]})`);
    await turnsLater(A.page, 150);
    const common2 = await compareHashes([A.page, B.page, C.page], 10);
    if (common2[common2.length - 1] <= common[common.length - 1]) fail('no new common hashes');
    const desync = await Promise.all([A.page, B.page, C.page].map((p) => p.evaluate(() => window.__borderfall.mp().desync)));
    if (desync.some(Boolean)) fail('game 2: a client was told it desynced');
    await closeAll([A, B, C]);
  }
  if (errors.length) fail(`console errors:\n${errors.join('\n')}`);
  log('PASS');
} catch (err) {
  console.error('FAIL:', err.message);
  exitCode = 1;
} finally {
  await browser.close();
  for (const s of servers) s.kill();
  process.exit(exitCode);
}
