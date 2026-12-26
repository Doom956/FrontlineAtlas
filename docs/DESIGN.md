# Frontline Atlas: game design and code contract

Frontline Atlas is a grand-scale territory-control strategy game in the browser: huge pixel maps (up to 2600x1600 tiles,
nearly 2 million land tiles), dozens of nations and hundreds of tribes, armies of millions, nations that grow by
pushing their whole borders, and one troop pool that regrows toward a cap. Strategy comes from many decisions that
matter: three land troop types with counters, terrain that favours some troops over others, supply lines, 16
levelled buildings, a research tree, navy, air power, missiles, paratroopers, artillery barrages and diplomacy.

Design direction: **simple surface, deep options.** The default screen reads like a classic territory game (solid
nation colours, names with army sizes, a troop bar and an attack slider); everything else is one click away,
explained in plain words, and the advisor (`suggestions`, section 3) points at the next useful thing to do.

All balance numbers live in `src/sim/config.ts`. This document explains them; if the two disagree, config wins.

## 1. Architecture

```
src/sim/      deterministic simulation, no DOM, no Math.random (use state.rng), no Date
  types.ts      all shared types (GameState, Player, Attack, Unit, Action ...)
  config.ts     all balance data (terrain, troops, buildings, techs, units)
  rng.ts        seeded RNG (mulberry32)
  fmath.ts      deterministic exp / log / pow (no Math.exp etc. in the sim)
  hash.ts       hashState(state): FNV-1a hash of the state for desync detection
  grid.ts       tile index helpers, neighbours, distance fields, water bodies and ship routes (A*)
  setup.ts      the options chosen before a game (GameSetup): defaults, presets, validation, modifier labels
  rules.ts      modifiers and teams in play: refusals with reasons, rate multipliers, peace time (section 12)
  mapgen.ts     procedural maps (terrain + resources)
  worldmaps.ts  real-world maps (docs/MAPS.md): list, load (async), compact version
  state.ts      createGame(settings, map?, opts?), spawning, setOwner (the single way to change a tile's owner)
  territory.ts  per-player data kept by setOwner: border sets, land weights, coast/deposit lists, block counts
  changes.ts    tile change feed for the renderer (recordTileChange / drainTileChanges)
  economy.ts    the troop pool (cap, growth), gold, iron, oil, science, upkeep, army mix conversion
  buildings.ts  build orders (resolveBuildTarget: upgrade or snap), levels and level-scaled effects, lookups
                (defence at a tile, supply sources, intel, armyTotalOf ...)
  tech.ts       research
  combat.ts     attacks on an owner: whole-border fronts, odds, supply (incl. beachheads), losses, retreat,
                counter-attacks, boats across water, collapse
  endgame.ts    enclave annexation (pockets surrounded by one nation), staggered per player
  advisor.ts    army mix and research advice (AI and players on auto), plain-language hints (suggestions)
  units.ts      mobile units: transports, warships, trade ships, bombers, fighters, missiles, cargo planes
                (paratroopers)
  airstrike.ts  one strike rule for bombers (manual bombs = wing sorties), smart aim / re-aim, salvos, rocket
                auto-fire, strike previews and each airfield's last result
  barrage.ts    artillery barrages (telegraphed shelling near your border)
  diplomacy.ts  alliances, requests, betrayal, AI opinion
  ai.ts         AI nations (produce Actions, never touch state directly except via applyAction)
  actions.ts    validate + apply player/AI actions
  victory.ts    win / lose detection, scores
  sim.ts        tick(state): runs every system in a fixed order
src/client/   browser only
  main.ts       boot, main menu, game loop (fixed 10 ticks/s sim, render every animation frame); loads a world map
                before createGame; online sessions (lockstep runner instead of the fixed-step loop)
  mpgame.ts     online lockstep runner: turns from the server, intents out, hashes, catch-up (docs/MULTIPLAYER.md)
  lobby.ts      Multiplayer pages: public lobby list, join by code, private lobby (the setup screen in lobby mode)
  menu.ts       title screen, how to play; setupScreen.ts the New game screen; mapThumbs.ts map previews
  renderer.ts   map renderer (WebGL2 map layer + Canvas2D overlay), see "Map rendering" in section 11
  render/       renderer parts: tiles.ts (change feed mirror), glmap.ts + shaders.ts (WebGL2 map), map2d.ts
                (Canvas2D fallback), terrain.ts, buildings.ts, deposits.ts, units.ts, fronts.ts, names.ts,
                overlays.ts, minimap.ts
  icons.ts      pictogram library: detailed icons and simplified map markers (incl. the cargo plane)
  hud/          HUD parts: command bar, standings, cluster, drawers, nation card, map tooltip, toasts, advisor,
                radial menu contents, glyphs (inline SVG pictograms), plain-word texts
  guide/        in-game guide: engine.ts (opening steps, one-time tips, prefs), steps.ts (content), bar.ts (the bar
                + spotlight), guide.ts (wired into the HUD); tutorial/ = Tutorial mode (one quick practice game), spotlight.ts shared
  simx.ts       client helpers over sim features: build targets, levels, public armies, advice, paradrop, barrage
  fonts.ts      bundled fonts (FontFace API)
  camera.ts     pan / zoom / screen<->tile
  input.ts      mouse + keyboard -> Actions / UI state
  hud.ts        DOM HUD: wires the parts in hud/ (command bar, standings, cluster, drawers, toasts, advisor)
  styles.css
src/net/      protocol.ts (wire protocol, shared with server/), client.ts (WebSocket connection, reconnects, ping)
tests/        vitest unit tests for the sim
scripts/headless.ts   run an AI-only game without a browser and print stats (balance checks)
scripts/batch.ts      many AI-only games in parallel: winners, game length, mixes, buildings, snowball, ms/tick
scripts/profile.ts    per-system tick timing and percentiles (--size huge --ai 50 --tribes 300)
```

Rules for the sim:
- Pure TypeScript, no DOM. Deterministic given `settings.seed` and the action list. Use `state.rng()` only.
- Bit-identical in every browser (lockstep multiplayer): no `Math.sin/cos/tan/exp/log/log10/log2/pow/atan2/cbrt/
  hypot` and no `**` with a non-integer exponent in `src/sim` (their last bit differs between engines). Use
  `fmath.ts` (`expDet`, `logDet`, `powDet`, `powInt`). `+ - * /`, `Math.sqrt`, `floor/round/ceil/abs/min/max/imul`
  are exactly specified and fine.
- No module-level caches that outlive a game or are shared between two `GameState`s (the menu runs a background
  game next to the real one): derived data lives in a `WeakMap` keyed by the `GameState` (or by an object that
  belongs to one game, like an `Attack`). Pure scratch buffers that carry nothing between calls are allowed.
- `hashState(state)` (hash.ts) covers tick, RNG state, phase and spawn time, tile owners, players' stocks, troops and
  barrage reload, research (current tech, progress, techs), auto flags, traitor time and embargoes, alliances and
  alliance requests, attacks, units (incl. troops aboard), pending barrages and buildings (level, timers, hp), and the
  fog of war vision bitsets when that rule is on (`hashFog`, nothing without it); tests check that two games fed the same actions hash the same, also with another game ticking in
  between.
- No TypeScript `enum`s or namespaces (keep syntax erasable). Use `as const` objects and string unions.
- Tick = 100 ms of game time (`TICK_SECONDS = 0.1`). All rates in config are per second; multiply by `TICK_SECONDS`.
- Map: `width * height` tiles, index `i = y * width + x`. Typed arrays in `GameState.map`.
- Owner 0 = nobody. Players have ids 1..N. `state.players[id]` (index 0 is a placeholder neutral entry).
- Several humans (online): ids 1..H, then the AI nations, then the tribes. Every human is treated alike;
  `state.humanId` is a client-side notion (which nation this client shows and controls, 0 = spectator) that the sim
  never reads, so clients controlling different players stay in lockstep.
- Systems communicate only through `GameState`. The client reads `GameState` and sends `Action`s through
  `applyAction(state, playerId, action)`. Same path for AI.
- Events for the UI (captures, buildings destroyed, alliance requests, research done, eliminated ...) are pushed to
  `state.events` (the client drains it every frame; the sim caps it at 200).

## 2. Map and terrain

Tile terrain: deep water, shallow water (coast), plains, forest, hills, mountains, desert, swamp, tundra.
Water is impassable for land attacks; only transports cross it.

| Terrain   | pop/tile | defence x | attack speed x | infantry atk | armor atk | artillery atk | build |
|-----------|---------:|----------:|---------------:|-------------:|----------:|--------------:|-------|
| Plains    | 30 | 1.0 | 1.0 | 1.0 | 1.3 | 1.0 | all |
| Forest    | 20 | 1.4 | 0.7 | 1.15 | 0.6 | 0.8 | all |
| Hills     | 15 | 1.6 | 0.6 | 1.1 | 0.8 | 1.2 | all |
| Mountains | 5  | 2.5 | 0.35 | 1.2 | 0.35 | 0.6 | not Farm/Airfield |
| Desert    | 6  | 0.9 | 0.9 | 0.85 | 1.2 | 1.0 | not Farm |
| Swamp     | 8  | 1.3 | 0.5 | 1.0 | 0.4 | 0.6 | not Farm/Airfield/Silo |
| Tundra    | 8  | 1.1 | 0.8 | 0.9 | 0.9 | 1.0 | not Farm |

pop/tile / 30 is the tile's **land weight** (plains 1, mountains 0.17): it feeds the troop cap and gold (section 3).

Resources (a tile may hold one): Iron (hills/mountains), Oil (desert/swamp/tundra), Fertile (plains near water).
Mines / Oil Wells must be built within 2 tiles of a matching deposit they own; Farms on Fertile tiles count double.

**Grand scale.** Map sizes (`MAP_SIZES`): small 900x560, medium 1400x880, large 2000x1250, huge 2600x1600 (about
0.2M / 0.55M / 1.1M / 1.85M land tiles). Map types: continents, pangaea, archipelago, highlands. Generation
(mapgen.ts, deterministic arithmetic only) takes under 2 s for a huge map in Node:
1. Landmass layout per type (groups of soft blobs; island chains on archipelago), domain-warped continental noise on
   a coarse grid (a node every 2..5 tiles) upsampled bilinearly, so every field is smooth at the scale of the map.
2. Sea level from the type's land share, inland lakes carved, a few long mountain ranges walked across the land
   (with passes: chokepoints and natural borders) plus ridged hill belts.
3. **Fractal coasts**: the shore is moved by a displacement whose octaves have an amplitude proportional to their
   wavelength (S/5 down to a few tiles; rough or smooth stretches along the coast) for bays, peninsulas, capes and
   offshore islets, plus narrow ridged-noise channels (fjord-like inlets) on mountain and high-latitude coasts. New
   land that would join two landmasses is turned back into water, so straits stay open.
4. Climate (latitude, moisture, distance to the coast, lowland) gives big forests, deserts in the hot dry belts,
   tundra at high latitudes, swamps in low wet land. Cleanup filters (majority, small regions merged, speckle)
   keep terrain regions large and coherent (under 0.1% speckled tiles).
5. Resources as deposits of 3-12 tiles in fields of a few deposits, seeded on a stratified grid so every region with
   suitable terrain gets some.

Static derived data per map, computed once in `createGame`: landmass ids (`territory.landComponents`), water bodies
and a coarse 8x8 routing grid for ship paths (`grid.prepareWater`).

## 3. Economy: one troop pool

Each player has ONE troop pool (`Player.troops`: infantry, armor and artillery at home; troops in attacks and on
transports are out of it), gold, iron, oil, science. There are no workers and no army ratio.

- **Troop cap** (`Player.maxPop`) = `TROOP_CAP_BASE` (60k) + `TROOP_CAP_LAND` (2000) x (land weight)^0.6 +
  `CITY_TROOP_CAP` (60k) per city level + `CAPITAL_TROOP_CAP` (40k) + `FARM_TROOP_CAP` (12k) per farm (x2 on
  Fertile). Land weight = sum of pop/tile / 30 over owned land, fallout tiles 0 (kept up to date by setOwner,
  territory.ts; pow via `powDet`). About 130k at the start, 430k at 5 000 plains tiles, 0.86M at 20 000, 1.25M at
  40 000: early land is worth a lot and a huge empire's last tiles little, so cities are the scaling lever. Tribes
  x`TRIBE_CAP_FACTOR` (1/3).
- **Growth**/s = (`TROOP_GROWTH_BASE` 60 + `TROOP_GROWTH_K` 1.5 x troops^0.73) x (1 - troops / cap), new troops
  joining as infantry. It peaks at about 42% of the cap (`growthPeak`): a full bar barely grows, so troops are meant
  to be spent (the AI keeps itself near the peak). Above the cap (land lost) the same formula is negative and the
  pool shrinks back to the cap, every type alike. Bonuses on positive growth: farms +4% each (x2 Fertile,
  Agriculture x1.5, at most 12 counted), barracks +10% each (3 counted), Medicine x1.2; tribes x0.5.
  `Player.income.pop` is the growth per second.
- Gold/s = (`GOLD_BASE` 8 + `GOLD_LAND` 0.45 x (land weight)^0.6 + `CITY_GOLD` 5 per city level) x (1 + markets
  + Banking + doctrine gold, added up): markets +12% each (x1.25 with Banking, +15% with Merchant), all markets
  together at most +80%; Banking +30%; Merchant +8%; tribes x0.5; plus trade ship deliveries and loot.
- Iron/s = mines * `IRON_PER_MINE` (Metallurgy x1.5). Oil/s = wells * `OIL_PER_WELL`. Industrialization x1.25.
- Science/s = `BASE_SCIENCE` 2 (was 0.5 before the Arsenal shop, 3 in its first round) + labs * `SCIENCE_PER_LAB`. Science only pays for
  the Research tab; Arsenal items are bought with gold + iron / oil (section 6, procurement).
- Upkeep: armor burns oil (`ARMOR_OIL_UPKEEP` per unit/s: one well feeds about 600k armor). With no oil, armor
  fights at 50%. Aircraft burn oil too. Negative stocks are clamped to 0.
- **Army mix** (target shares for armor and artillery, rest infantry). Factories convert infantry to armor and
  Arsenals to artillery automatically, per building at `max(CONVERT_RATE, army x CONVERT_ARMY_SHARE)` per s, paying
  gold + iron per unit (`CONVERT_COST`, small next to army sizes), until the target shares are met.
  Industrialization doubles the rate.
- **Hospitals** return `HOSPITAL_RECOVERY` (15%) of attack losses each (2 counted) to the pool at home.
- **Auto-manage** (`Player.auto`, advisor.ts): with `auto.mix` the sim sets the army mix every
  `AUTO_MANAGE_SECONDS` to counter the main foe (the target of your biggest attack, else whoever attacks you
  hardest, else the neighbour with the biggest army, read from your border set): armor for open fronts and against
  artillery, artillery against infantry and forts, limited by your oil and needing a factory / arsenal. With
  `auto.research` it starts the next tech of `DEFAULT_TECH_ORDER` when idle and gold >= 1.5x its price. Humans
  start with both on, AIs have their own logic. `setAuto` toggles; a manual `setArmyMix` or `research` turns the
  matching flag off.
- **Hints** (`suggestions(state, playerId)`, advisor.ts): up to `MAX_SUGGESTIONS` (5) plain-language next steps
  `{ id, text, tile?, building?, priority }`, most urgent first (ties by id). Pure and deterministic (reads the
  state only, no RNG), cheap enough for ~1 call per second. They cover: an attacker to hit back, an alliance request
  to answer, troops nearly full (expand / attack the weakest neighbour), a weak tribe next door, cities (none yet,
  another one, an upgrade), farms (on Fertile land when we own some), a Mine / Oil Well on owned deposits, Market and
  Lab, the main foe (lots of armor -> forts on hills or infantry in forests; forts -> an Arsenal; bombers / silos ->
  a SAM Site), a front beyond supply (a Fort near it: forts are supply sources), a fort or SAM to shell with a barrage, ready
  paratroopers (or "silence the SAM first"), research when auto research is off, and friendly neighbours to ally
  with (especially ones fighting our enemy). `tile` is where to look or click (for buildings: the spot
  resolveBuildTarget would pick), `building` lets the client preselect the building.

## 4. Land troops and combat

Three troop types, all drawn from the one pool.

| Type | attack | defence | speed bonus | notes |
|------|-------:|--------:|------------:|-------|
| Infantry | 1.0 | 1.0 | 0 | the pool grows as infantry; best in forest/hills/mountains |
| Armor | 2.2 | 1.5 | +60% x share | converted by factories, burns oil; strong on plains/desert, poor in rough terrain |
| Artillery | 1.8 | 1.0 | -15% x share | converted by arsenals; siege: x3 vs fort-covered tiles (part of it under a watchtower) and breaches the fort slowdown; fragile if unescorted |

Matchups (attacker type vs defender type multiplier):

|            | vs Infantry | vs Armor | vs Artillery |
|------------|-----:|-----:|-----:|
| Infantry   | 1.0 | 0.8 | 1.3 |
| Armor      | 1.4 | 1.0 | 1.6 |
| Artillery  | 1.3 | 0.7 | 1.0 |

**Attacks pick an owner, not a point.** A click on a tile picks the TARGET OWNER (a nation, a tribe, or 0 =
wilderness) and sends a share of the army (attack panel composition). The clicked tile is only kept as a UI anchor
(`Attack.focusTile`, for labels): the **whole shared border** with that owner advances. Clicking the same target
again merges the new troops into the running attack. Troops sent against a nation that is attacking us first
cancel its attack troop for troop (by power, fought where the fronts meet: each side's terrain attack, matchups,
forts, supply); what is left attacks. Land you can't reach by land (another landmass, `needsBoat`) gets a
transport instead: `applyAction 'attack'` launches one from your nearest suitable coast with the same troops to the
nearest coastal tile of that owner (`boatLandingTile`); the explicit `transport` action stays. `retreat` returns the
troops minus `RETREAT_LOSS` (25%) against a nation, all of them from the wilderness.

*Fronts* (combat.ts). An attack's frontier is a flat binary heap (typed arrays) of target tiles touching the
attacker, built at launch from the attacker's **border set** (territory.ts) and updated on every capture (no map
scans). Each tick the attack gets a budget of `(front tiles) x rate x 0.1 s` tiles (at least `FRONT_MIN_TILES`;
`MAX_TILES_PER_TICK` is only a performance guard), so speed is linear in the front length:
- wilderness: rate = `NEUTRAL_FRONT_RATE` (20) / clamp(`NEUTRAL_SPEED_TROOPS` (33000) / troops, 5, 100): about
  0.3 x the front per tick with 5 000 troops, at most 0.4 (a flood fill), more troops faster;
- nations: rate = `NATION_FRONT_RATE` (5.2) x `oddsSpeedFactor(odds)`: an even fight on plains takes about half the
  front per tick; outnumbered = 1 / clamp(1 / odds, 1, 7.5) (hopeless odds crawl); outnumbering speeds it up modestly
  along the force-limit curve (x1.2 at 2:1, x1.24 at 3:1, never more than x1.25); / the defender's last-stand slowdown;
- x (1 + armor share x `ARMOR_SPEED_BONUS`) x (1 - artillery share x `ARTILLERY_SLOW` (0.15)) x Logistics x1.15,
  traitor targets x1.25.
A tile uses `(1 / terrain speed) x fort slow / (0.5 + 0.5 x supply)` of the budget; fort slow = 1 + (`FORT_SLOW` x
fort multiplier / `FORT_DEFENSE` - 1) x max(0, 1 - artillery share x `ARTILLERY_FORT_BREACH` (2)): guns breach the
fort's slowdown, all of it at 50% artillery. Tiles are taken in
priority order: `tick queued + jitter(8..18) x (1 - 0.25 x attacker 4-neighbours + 0.5 x (1 / terrain speed - 1))`,
so tiles the attacker already half surrounds go first (smooth, blobby fronts, notches fill), easy ground goes
first, and otherwise it is roughly first in, first out (rings). The neighbour weight is kept low on purpose: at 0.5 a
tile with two owned neighbours went at once, so diagonal growth matched straight growth and every early nation was a
perfect square; at 0.25 with the wider jitter a free expansion grows a round, slightly ragged blob.

*Costs* per tile taken:
- Wilderness: the attacker loses `NEUTRAL_LOSS_PER_TILE` (16) x terrain defence / attack power per unit (tribes
  expanding pay x0.5).
- Nations: **odds** = attack strength (troops x type attack x matchup vs the defender's mix, no terrain) / the
  defender's home army defence power. The attacker loses `ATTACK_LOSS_BASE` (200) x terrain defence x forts
  x loss factor (**send more, lose less**: clamp(1 / odds) up to x2 when outnumbered; x0.69 at 3:2, x0.61 at 2:1,
  x0.54 at 3:1, never under `OUTNUMBER_LOSS[0]` 0.52: force limit below) x heartland x last stand x (`LOSS_FLAT` + `LOSS_DENSITY` x
  defender density) / attack power per unit, where density = the defender's home troops per tile; x0.6 against a
  traitor, x0.7 against a tribe, x0.85 where the defender is out of supply. The defender loses its density per
  tile (`DEFENDER_LOSS_PER_TILE`), split by composition.
- Attack power per unit = composition-weighted (type attack x terrain attack x matchup x artillery siege bonus)
  x supply efficiency x combined arms (1 for plain infantry on supplied plains). Siege bonus
  (`artillerySiegeBonus`) = 1 + (`ARTILLERY_FORT_BONUS` (3) - 1) x min(1, (fort multiplier - 1) / (`FORT_DEFENSE` - 1)):
  x3 under a fort, x1.4 under a lone watchtower, x1 in the open. Losses are split by
  vulnerability (infantry 1.0, armor 0.6, artillery 1.0 or 1.8 when over 40% of the force), barracks cut infantry
  losses.
- `estimateAttack(state, id, tile, troops, frontTiles?)` returns `odds`, `lossFactor`, `lossPerTile`,
  `tilesPerSecond` (for the front length: given, the running attack's, or the whole current shared border) and
  `frontTiles` for the UI and the AI.
- An attack ends when its troops run out or it has no frontier left; leftover troops go home.
- Capturing a tile with a building captures the building (missile silos, SAMs, airfields are destroyed instead).
- Taking a player's capital: -30% of their gold, their capital moves to their biggest city (or the nearest own tile).
  The gold penalty applies at most once per 30 s.
- **Fast cleanup**: a nation hit while under `ENDGAME_SMALL_TILES` (150) tiles (a tribe: `TRIBE_ANNEX_TILES`, 250)
  collapses: the attacker takes all of its land at once. **Enclaves** (endgame.ts): each player is checked every
  `ENCLAVE_CHECK_SECONDS`, staggered by a hash of its id and only when land changed hands on or next to its land;
  the check floods its pieces next to those changes (an open piece or one over `POCKET_MAX_TILES` stops early). A
  piece fully surrounded by one hostile nation (no water, no neutral land; the map edge doesn't count) that is under
  half of the player's land is annexed by it; a small nation's main body too. Allies keep their pockets.
  **Human grace**: a human nation neither collapses nor has its main body absorbed in its first
  `HUMAN_GRACE_SECONDS` (180) of game time, 6 min on Normal and 10 min on Easy (`HUMAN_GRACE_BY_DIFFICULTY`,
  `combat.humanGraceSeconds`; its 81-tile start is under the threshold, and before this an idle new player was
  absorbed at 3-5 min by the AI that had walled it in, without any attack); while walled in it gets a
  `surrounded` event (a red toast, at most every 20 s) telling it to expand or attack out.

**Big nations are favoured, not unstoppable** (combat.ts, numbers in config.ts):
- **Force limit**: odds past `FORCE_LIMIT_ODDS` (3) count with strongly diminishing returns (`forceLimitedOdds`:
  e = K + K x `FORCE_LIMIT_TAIL` (0.25) x x / (x + K), x = odds - K, a soft ceiling at 3.75), and speed and losses
  follow smooth curves of e (`ODDS_SPEED_GAIN` / `_HALF`, `OUTNUMBER_LOSS_GAIN` / `_HALF`), so a 10:1 attack loses
  per tile what a 3:1 one does. Total land taken still grows with the troops sent; what raw size no longer buys is
  speed and cheap tiles.
- **Heartland** (the area around the CAPITAL only, not other cities): tiles of the owner within
  `heartlandRadius` = `HEARTLAND_RADIUS_BASE` (9) + 0.12 x sqrt(tiles) + 1.5 x the capital's city level (at most 30) of
  `Player.heartTile` cost attackers x (1 + `HEARTLAND_DEFENSE` x f) and take x (1 + `HEARTLAND_SLOW` x f) of the
  budget, f = 1 at the centre fading linearly to 0 at the edge. `coreDefenseAt(state, pid, tile)` gives the loss
  multiplier for the UI (`heartlandOf` the centre and radius). The heartland is set at spawn; when the capital falls
  it stays where it was and moves to the new capital `HEARTLAND_MOVE_SECONDS` (30) later (`Player.heartMoveTick`,
  `updateHeartlands`). Tribes have none.
- **Last stand**: a nation much smaller than its attacker (gap = max(whole army ratio, land ratio), whole army =
  home + attacks + transports, `wholeArmy`) defends better everywhere: b = `LAST_STAND_MAX` (1) x clamp((gap -
  `LAST_STAND_START` (2)) / (`LAST_STAND_FULL` (8) - 2), 0, 1); attacker losses x (1 + b), front pace / (1 +
  `LAST_STAND_SLOW` x b). `lastStandFactor(state, defender, attacker)` = 1 + b for the UI. Tribes neither get nor
  trigger it. Heartland x last stand is capped at `DEFENSE_BONUS_CAP` (3.5) for losses and slowdown.
- Measured (`scripts/fight.ts`, a 1600-tile nation against an AI warlord with 5x its land and army, 2026-10):
  passive, it lost half its land after 121 s (before: 2 s), its capital after 365 s (137 s) and died after 385 s
  (161 s): it holds its core for minutes but still falls without help. Hitting back blindly with 60% of its army every
  5 s: dead after 137 s (before: 3 s). There is deliberately no overextension or war-weariness rule.

**Army sizes are public.** Everyone sees every nation's army total (`armyTotalOf(state, id)`, buildings.ts: home +
attacks + transports + cargo planes), like name labels show it. Intel (`hasIntel(viewer, target)`) only gates the
troop **composition** (infantry / armor / artillery split): self, allies, or a watchtower of the viewer in range of
the target's capital, buildings or land (`watchtowerRadiusOf`, + `WATCHTOWER_LEVEL_RADIUS` per level, Radar x2).

### Dug-in borders (src/sim/trenches.ts, config TRENCH)

One line for players: **borders between nations dig in over time; artillery, barrages, planes and warships flatten
trenches, and landings go around them.** Automatic for everyone (no action), drawn on the map, taught by the guide's
`trench` tip.

- Where: a nation's own inland land within `TRENCH.band` (3) tiles of a land border with a non-allied nation
  (Fortress: `fortressBand` 5). Tribes, the wilderness and water never cause digging; tribes never dig; coastal tiles
  never dig, so landings meet undug ground.
- Digging: `state.trench.dig` holds 0..200 dig points per tile (one byte, hashed after the owner array); level =
  points / 50. A pass per player every 5 s of game time (staggered by id, x `progressRate`) adds 6 points x
  `trenchDigMul` (Fortress `digSpeed`, Trench Warfare x1.5, the runaway coalition leader x1/3) to every band tile:
  level 1 after ~42 s, level 2 after ~85 s. Max level 2, +1 Fortress (`trenchLevels`), +1 Trench Warfare. Tiles that
  leave the band lose 6 points a pass; a tile that changes hands starts at 0 (`setOwner`).
- Combat (`combat.ts tileCost`): effective level = level x the artillery breach x the heavy-tank breach; attacker
  losses x (1 + 0.15 x it) and front budget x (1 + 0.15 x it), inside `DEFENSE_BONUS_CAP` with heartland and last
  stand. `frontPriority` adds 3 ticks per level, so pushes take thin or flattened stretches first.
  `AttackEstimate.trench` / `trenchPct` give the client the breached level.
- Flattening: a barrage removes 100 points in its disc, an atom bomb all; in the owner's pass, every live air-support
  zone of a nation at war with it removes 40 points (x Air `airFlatten`) and every bombarding warship at war 50 (x
  the Naval level-3 shelling perk) in reach.
- AI: war-target scores / (1 + 0.15 x mean front level); +0.10 artillery share, a barrage on the deepest tile with
  half the guns, warships on bombard and landing scores x1.5 against a front averaging level 1.5+; air support aims
  weigh a tile's distance by 1 / (1 + level).
- Reads for the client (pure, no cache writes; listed in tests/hudReads.ts): `trenchLevel`, `trenchMaxLevel`,
  `trenchInfoAt`, `frontTrench` (<= 32 strided border samples), `drainTrenchChanges` (tiles whose level changed in a
  tick, for the trench texture). Batch baseline: `--rule trenches=0` (`setTrenchesOffByDefault`, script-only).
- Air cover (Air doctrine signature, `airwings.ts`, config `AIR_COVER`): once a second, an Air holder's idle airfields
  with bombers fly a free support sortie at its attack on a nation whose front averages level 1+ or that took fewer
  than max(2, 15% of the front) tiles in the last 10 s, aimed at that front's deepest tile in reach; at most 6
  airfields cooling down at once; the zone lasts 2x as long. Manual missions override it (the panel shows idle as
  "Auto cover"; a player's airfields start on Support, so cover flies those set to Idle). The AI Air holder leaves the airfield nearest such a front idle so Air cover flies it.
- Measured (fresh seeds 17001+ / 18001+, against live main and with each mechanic switched off): trenches lift the
  land and armor specialists (0.68 / 0.62 with trenches off -> 1.04 / 0.92) and make the AI's doctrine choice
  depend on dug lines; they add ~15-20% to tick p99. Air cover has no measured gain so far (air specialist 0.64 off
  vs 0.61 on): a candidate to simplify. Full table: ROADMAP.md, "Balance pass 4".

### Special land abilities

**Paratroopers** (`Action { type: 'paradrop'; airfield; tile; troops }`, units.ts). Needs Flight and a finished own
Airfield. The tile must be enemy or neutral land (not allied) within `paradropRange` = `PARADROP_RANGE` (80) +
`PARADROP_RANGE_PER_LEVEL` (20) per airfield level above 1. `troops` infantry leave the pool at once (at least
`PARADROP_MIN_TROOPS`, at most `paradropMaxTroops` = level x max(`PARADROP_TROOPS_PER_LEVEL` 15k,
`PARADROP_ARMY_SHARE_PER_LEVEL` 5% of the whole army)); a drop costs `UNITS.transportPlane` (gold, oil) and the
airfield waits `PARADROP_COOLDOWN` (30 s, `Building.dropCooldown`) for the next one. A `transportPlane` unit flies
straight there at bomber speed and is intercepted like a bomber (SAMs, then fighters; troops aboard die). On
arrival: own or allied land (taken meanwhile) -> the troops come home; otherwise `launchAttack(..., amphibious)`
from that tile: the tile is captured first (paid like any tile; if they can't pay, the drop is wiped out), then the
front grows from inside (merging into a running attack on that owner); the drop tile is a beachhead supply source
for `BEACHHEAD_SUPPLY_SECONDS`.
A sea or air force that can't go ashore at all (`landingBlock`, combat.ts: the land is held by a blitz, or the nation
is protected by god mode or the tutorial's last tiles) does no fighting: its troops (those left after flak) come home
and an event says why. Uses: capital strikes, cutting off pockets (enclaves get annexed), second fronts.
Events: `'paradrop'` to the target at launch ("X is dropping N paratroopers on Y") and on landing.
`canParadrop(state, id, airfield, tile, troops)` is the preview check.

**Artillery barrage** (`Action { type: 'barrage'; tile }`, barrage.ts). Needs at least `BARRAGE_MIN_ARTILLERY`
(2000) artillery (`artilleryOf`: home + attacks). The tile must be land of a living, non-allied nation or tribe
within `barrageRange` = `BARRAGE_RANGE` (20; Ballistics x1.5) of your own land, and it costs `BARRAGE_GOLD`. The
order is telegraphed: a `Barrage { id, owner, tile, target, artillery, hitTick }` waits in `state.barrages` for
`BARRAGE_DELAY` (2 s; the client draws the warning circle and countdown). Then, on a disc of `BARRAGE_RADIUS` (6):
- hostile owners lose home troops: `barrageKill(artillery)` = `BARRAGE_KILL_MAX` (300k) x a / (a +
  `BARRAGE_KILL_HALF` 2M) in all (about 15% of the guns for a small battery, 100k for 1M guns, diminishing),
  split by their share of the disc, each capped at `BARRAGE_KILL_ARMY_SHARE` (8%) of its home army;
- hostile **forts and SAM sites** lose `BARRAGE_BUILDING_DAMAGE` (0.25) hp (0 = destroyed; buildings repair
  `BUILDING_REPAIR_PER_S`) and are knocked out until `Building.disabledUntil` (`BARRAGE_DISABLE_SECONDS`, 20 s): a
  disabled fort gives no bonus (fortMultiplierAt / isFortified skip it), a disabled SAM can't fire. Shells are not
  aircraft: SAMs never intercept them. This is the counter to SAM cover near a front. Repair (0.01 hp/s) undoes
  about 0.15 hp between two barrages of one shooter, so one shooter wears a fort down slowly (about 10 barrages,
  2.5 min); focused fire (several shooters, Ballistics) destroys it much sooner;
- other hostile buildings are destroyed with `BARRAGE_DESTROY_CHANCE` (10%, state.rng in tile order).
The front does not move. One barrage per player every `BARRAGE_COOLDOWN` (15 s; Ballistics 10 s;
`Player.barrageReadyTick`). Effect `'barrage'` (radius `BARRAGE_RADIUS`) when the shells land; events `'barrage'` to
the target at launch and to everyone hit on impact. `canBarrage(state, id, tile)` is the preview check.

**Balance intent.** SAM cover is strong but counterable, and no single tool beats everything: SAMs hold only one shot
per level (saturation: send more threats than they can load), barrages silence SAMs and forts near the front but
only within 20-30 tiles of your border and only one spot every 14-20 s, capturing a SAM's land destroys it, and
paratroopers can land outside SAM range (and need SAM cover gone to survive inside it). Barrages kill a few percent
of an army at most, so defence (forts out of reach, depth, numbers) still matters.

**Supply.** Supply sources: capital, finished cities and finished forts, and for `BEACHHEAD_SUPPLY_SECONDS` the
landing tile of an invasion. A tile's supply distance is the straight-line distance to the player's nearest source
(sources cached per player, rebuilt when its buildings, capital, beachheads or cut list change). Within
`SUPPLY_RANGE` (110 tiles, Logistics +50%) efficiency is 1, falling linearly to `MIN_SUPPLY_EFF` at 3x range. It
scales attack power and front speed; defenders out of supply defend at x0.85.

**Supply lines** (`supplylines.ts`, numbers in `SUPPLY_LINES`). Forts and beachheads only supply while the nation's
network reaches them from the capital.
- Hubs: the capital, finished cities, factories, ports and forts, and live beachheads. Each hub lays a rail to its 3
  nearest own hubs within 120 tiles that a route over its own land reaches (the next nearest when one cannot, two
  more tries). The route search is an integer A* in a box 14 tiles round the two hubs: flat land is cheap, hills cost
  more, mountains and swamps a lot (the rail goes round them where it can), up to 3 water tiles are bridged. A hub
  where 3 or more rails meet is a junction (a rail yard on the map).
- Thinning: then the rails other rails stand in for are dropped, so the map shows a railway, not a web. A rail goes
  when a line over shorter rails runs on through hubs that lie on its way (within 12 tiles of the straight line) and
  is at most 1.15 times as long (a hit on such a hub now cuts what lies beyond it), or when shorter rails still go
  round it with any one other hub out, each way round at most twice as long (so a hit on one hub cuts off nothing
  more than before). The network stays connected; join rails are never dropped.
- Sea lanes: a port links by convoy to its nearest own port or beachhead on another landmass of the same sea (400
  tiles at most); a beachhead no port picked gets a lane from its nearest port.
- Join: a hub cluster the nearest-hub rails leave apart from the capital's network gets a rail to the nearest joined
  hub (within 120 tiles), else a rail along own dry land at any distance (a flood over own land; a cluster no flood
  can join is flooded again after 5 s). So a fort on own land that touches the capital's land is always linked: only
  enemy land between, a damaged hub on the only route or a cut sea lane cuts it.
- Connected: a walk from the capital over open links that never goes on past a damaged hub (the damaged hub itself
  keeps its supply). A fort it does not reach is cut and is no source. A beachhead is cut only when it has a convoy
  lane and every lane to it is closed; without a lane it supplies for its window as before. Hubs on a landmass none
  of the capital's hubs is on, with no lane, have no network and are never cut. Cities stay sources (they feed
  themselves). The capital is never damaged or cut. When another route goes round a damaged hub, nothing is cut.
- When: every nation's network is checked once a second (staggered). Rails are laid again when its hubs change, when
  land under a rail is lost (the stored route is checked tile by tile) and every 20 s while a rail could not be laid;
  the walk runs again after that, and whenever a hub is damaged or repaired or a lane opens or closes.
- Damage: a bomb (raid or support strike), a barrage or any other blast on a hub damages it (rockets and cruise
  missiles destroy the building outright, which also takes it out of the network). Repair takes 45 s, 30 s with
  Logistics, 10 s less when a working own SAM site or flak site (Flak Guns) covers the hub (once, no stacking). A hit
  on a damaged hub does nothing; after the repair the hub is guarded for 30 s. Plain track is never a target.
- Convoys: a convoy leaves on every lane every 30 s and sails for 10 s. An enemy warship or submarine (at war) within
  10 tiles of the lane while it sails sinks it: the lane is cut until the next convoy leaves. A blockade of either
  port closes the lane while it holds.
- Events: `supplyHubDamaged`, `supplyHubRepaired`, `convoySunk`, `supplyCut`, `supplyRestored`, to both sides where
  there is an attacker, with `GameEvent.supply` (owner, by, hub tile and kind, seconds, the sources cut or restored,
  their compass direction from the capital) for the client's own wording. `scripts/batch.ts` prints a "Supply:" line
  (hubs damaged and cuts per game, the share of cuts while an attack on that nation ran, seconds with a source cut,
  convoys sunk).
- Strikes: a strategic wing whose side is pushing into a nation sends its first bomber at that nation's hub whose damage
  cuts the most sources within 160 tiles of the front (`bestSupplyHub`); otherwise the old raid targets. Support wings
  are unchanged. `hubCutValue` tells the UI how many sources a hit would cut.
- AI (Normal up): during a push, or against its main war target, its manual bombs and one rocket of a salvo go for that
  hub. When one of its own hubs carries most of its supply (`supplyRiskOf`), it builds a fort that adds a second route
  (`secondRouteSpots`) and, with Radar, a SAM by that hub. The advisor says "Your eastern front hangs on one hub: build a
  fort to add a second route".
- State: damage and guard timers, sunk convoys and cut lists are in `GameState.supplyNet` (hashed). Rails and lanes are
  derived data built only inside `tick` (client reads never rebuild them); their ends are hashed too.

**Elimination.** A player with no tiles is eliminated; their units and attacks vanish, and the nation that took the
last tile gets their gold (half of a human's). A tribe's elimination is only announced to the nations involved.

**Incremental territory data** (territory.ts, maintained by `setOwner` and the fallout code): per-player border
sets (dense list + per-tile index), land weights, coast / iron / oil counts and lazy lists, tile counts per 16x16
block (watchtower intel), recent change tiles (enclave checks). Fronts, neighbourhoods, intel and the economy read
these instead of scanning the map.

**Tile change feed** (changes.ts, for the renderer): `setOwner` and fallout start / end call
`recordTileChange(state, tile)`; `drainTileChanges(state)` returns `{ tiles, count, overflow }` and clears the list
(capacity `1 << 18`; when full `overflow` is set and nothing more is recorded until the next drain: refresh
everything). Headless games never drain (overflow just stays set). `GameState.buildingsVersion` is bumped whenever a
building is added, removed, upgraded, finished or changes owner.

## 5. Buildings

Buildings are **few and levelled**: fewer markers, each one easy to read, every one worth upgrading.

**Build orders** (`resolveBuildTarget(state, playerId, type, tile)`, buildings.ts; `build` and `canBuild` use it, the
client previews with it). For an order of `type` at tile T:
1. **Upgrade**: if an own building of the same type (finished or not) is within `BUILDING_UPGRADE_RADIUS` (12) of T,
   the nearest one (ties: lower id) is the target. Still under construction or already upgrading -> error; below its
   `maxLevel` -> upgrade (level + 1); at its top level -> a new building may still go elsewhere (step 2; if there is
   no room, the error says it is at its highest level).
2. **Snap**: otherwise the sim tries T, then every tile within `BUILDING_SNAP_RADIUS` (10) by distance, then row, then
   column, and builds on the first valid one: own land, not water, no fallout, terrain allows the type, coast for
   ports, an owned deposit within 2 tiles for mines / oil wells, an empty tile at least the map size's spacing from
   EVERY building (anyone's, cities included): `BUILDING_MIN_SPACING_BY_SIZE` small 10 / medium 12 / large 14 /
   huge 15 tiles, straight line (`buildingSpacing(state)`). With no valid tile the error is T's own problem.
3. The result is `{ tile, upgrade, cost, level, buildingId, affordable, reason? }` (the order is possible; `affordable`
   false with `reason` "Not enough gold / iron") or `{ error }`. Tech is checked first ("Needs research: Medicine").

**Levels.** `Building.level` 1..`BUILDINGS[type].maxLevel`: city 6, barracks 3, watchtower 3,
hospital 2, airfield 3, SAM 3, silo 3, everything else 5. An upgrade costs the same as a new building and takes the
type's `buildTime`; meanwhile the building keeps working at its old level (`Building.upgradeLeft` counts down, then
the level goes up, `buildingDone` event "... upgraded to level N"). **Price** of the next level, new or upgrade:
base x (1 + `costGrowth` x levels of that type owned, incl. unfinished buildings and running upgrades).

**Every effect scales with the level.** `countBuildings(state, id, type, includeUnfinished?)` returns the **sum of
levels** (`countSites` counts separate buildings), so every "per building" rule below is per level: city cap and gold
per level, farm cap and growth per level (x2 on Fertile), +12% gold per market level, iron / oil / science per mine /
well / lab level, barracks and hospital levels up to their caps, conversion per factory / arsenal level, +2 transports
at sea per port level. Spatial effects grow modestly:
- Fort: radius `fortRadius` = 20 (Fortification 28) + `FORT_LEVEL_RADIUS` (3) per level above 1, defence
  `fortDefense` = x2 (Fortification x2.5) + `FORT_LEVEL_DEFENSE` (0.25) per level; the strongest working fort counts.
- Watchtower: intel radius 80 + `WATCHTOWER_LEVEL_RADIUS` (20) per level (Radar x2).
- Airfield: fighter cover 80 + `AIRFIELD_LEVEL_RADIUS` (15) per level, `aircraftCap` = 6 per level, paradrop range
  and size per level (section 4).
- SAM site: radius 60 + `SAM_LEVEL_RADIUS` (10) per level and **L shots** per salvo; silo: **L launch slots**.
  `Building.cooldown` is a reload debt in seconds: a shot / launch adds `SAM_COOLDOWN` / `SILO_COOLDOWN`, the debt
  drains L s per second, and firing needs debt <= (L - 1) reloads. So a salvo of L, then one more every reload / L;
  `chargesReady(b)` and `nextChargeIn(b)` read it for the UI.
- Port: trade ship gold x (1 + `PORT_LEVEL_TRADE` 0.5 x (level - 1)).

Construction takes `buildTime` seconds; an unfinished building does nothing. Some need a tech. Buildings hit by a
barrage lose hp and repair at `BUILDING_REPAIR_PER_S`; forts and SAMs are knocked out until `disabledUntil`.

| Building | Effect per level | Max | Needs |
|----------|------------------|----:|-------|
| City | +60k troop cap, +5 gold/s; supply source | 6 | |
| Farm | +12k troop cap and +4% troop growth (x2 on Fertile) | 5 | not on mountains/desert/swamp/tundra |
| Market | +12% gold (all together max +80%) | 5 | |
| Mine | +iron; within 2 tiles of owned Iron | 5 | |
| Oil Well | +oil; within 2 tiles of owned Oil | 5 | |
| Barracks | +10% troop growth, -5% infantry losses (3 levels count) | 3 | |
| Factory | converts troops -> armor | 5 | |
| Arsenal | converts troops -> artillery | 5 | |
| Fort | attackers lose x2 and move half as fast within 20 tiles; wider and stronger per level; supply source | 5 | |
| Watchtower | shows enemy troop mix within 80 tiles (+20 per level), +20% def within 12, early warning of bombers, cargo planes and transports | 3 | |
| Port | coastal; trade ships, faster free transports, warships | 5 | coast |
| Research Lab | +1 science/s | 5 | |
| Hospital | 15% of attack losses come back as troops (2 levels count) | 2 | Medicine |
| Airfield | bombers / fighters (6 per level), fighter cover 80 (+15), paratroopers | 3 | Flight |
| SAM Site | shoots down missiles / aircraft within 60 (+10); one shot per level per salvo | 3 | Radar |
| Missile Silo | rockets and atom bombs; one launch slot per level | 3 | Rocketry |

The building index (buildings.ts) is kept up to date incrementally (add, remove, capture, finish, upgrade), with
per-player sums of levels cached until that player's buildings change.

## 6. Research

Science accumulates; the player picks one tech at a time (also pays gold to start). Only the Research tab works this
way: Arsenal items (navy, armor and air rows, below) are bought (procurement.ts). Science costs since the Arsenal shop
(2026-11-01): tier 1 150 (unchanged), tier 2 300 (was 600), tier 3 1300 (was 2200), tier 4 Nuclear Fission 14000
science + 3000 gold (was 3500 / 1500) and Industrial Boom 4000 (was 5000), tier 5 12000 (was 8000); other gold costs
unchanged. Faster mostly at the start: with `BASE_SCIENCE` 2 a nation owns about 28% of the Research tab at 10 min,
52% at 20 min and 63% at 30 min (48 medium seeds; was 6% / 10% / 20%), while Nuclear Fission stays a late goal (first
nation 27.5 min, was 37.3; 2100 science in the first shop round gave 18.3 min and 65 atom bombs in 37 of 48 games).
Tree:

- Tier 1: Agriculture, Metallurgy, Logistics, Fortification, Navigation
- Tier 2: Banking (Agriculture), Medicine (Agriculture), Mechanization (Metallurgy), Ballistics (Metallurgy),
  Flight (Logistics)
- Tier 3: Industrialization (Mechanization), Combined Arms (Mechanization + Ballistics), Radar (Flight),
  Rocketry (Ballistics)
- Tier 4: Nuclear Fission (Rocketry + Industrialization; 14000 science, 3000 gold; was 5000 / 2000, then 3500 / 1500)

Effects in config (`TECHS`).

### Branches and exclusive choices (src/sim/techtree.ts)

Branch techs (tiers 2-5) add real choices: a tech with `TechInfo.exclusiveGroup` belongs to a fork, and researching
(or starting) one member locks the others for the rest of the game (`techStatus` = 'locked-choice', canResearch:
"You chose Free Trade; Stock Exchange is locked"). Switching an unfinished choice away frees the fork again.
`TechInfo.requiresAny`: a tech after a fork needs either branch. Numbers: config `TECH_EFFECTS`; the sim systems call
the small helpers in techtree.ts (economy, combat, buildings, units, allies).

- Propaganda (Agriculture): attacks on you cost 12% more. Railways (Logistics): supply range +25%, fronts +10%.
- Finance (Banking): Stock Exchange (interest on a gold reserve, up to +20% income) | Free Trade (trade ships +60%,
  markets -30% cost) -> Industrial Boom (gold, iron, oil +12%) -> National effort: Mass Mobilization (cap +12%,
  attacks +6%) | Automation (buildings 35% faster, 10% cheaper).
- Land doctrine (Mechanization): Blitz Tactics (armor-heavy fronts up to +30% speed; tank divisions faster/deeper)
  | Trench Warfare (your land +15% defence, enemy fronts -15% speed, forts -25% cost).
- Navy path and Air path: now the Arsenal forks (below); Carriers, Submarines, Jet Engines and Strategic Bombing
  became steps on them.
- Statecraft (Propaganda): Diplomatic Corps (allies trust you 15 points sooner, aid +40%, asks twice as often) |
  Conscription (cap +5%, growth +6%, mercenaries -25%).

AIs commit to one member per fork (aispending.ts: personality lean + a per-game hash, so both get played) and merge
the branches into their research order right after the prerequisites.

### Arsenal: vehicle variants (src/sim/arsenal.ts, variants.ts, variantsAI.ts, config ARSENAL)
The Research panel's second tab. Techs in `TECHS` (owned in Player.techs like any tech), but BOUGHT, not researched;
`arsenal.ARSENAL_ROWS` groups them in one row per pillar (tier 1 unlock, tier 2 fork root, tier 3 upgrade / special,
tier 4 mastery); `isArsenalTech` keeps them out of the Research tab.

Procurement (src/sim/procurement.ts, config `ARSENAL_PRICES`, Action `procure {tech}`): paid in full when ordered
(no cancel, no refund), delivered after a timer (`Player.procuring: { tech, readyTick }[]`, hashed; updateProcurement
each tick pushes the tech to Player.techs with a 'researchDone' event "Delivered: <name>"). Several items can be on
order at once. Prices by column: unlock 1500 gold + 300 iron, 20 s; path root / shared 3600 + 1200, 25 s; upgrade /
special 9000 + 3500, 35 s; mastery 25000 + 10000, 45 s (first shop round: 3000 + 1000, 5000 + 2000, 15000 + 6000). The resource amount is iron for armor and 30% iron + 70% oil
for navy and air; the three unlocks (Navigation, Mechanization, Flight) are iron only. Each pillar's items need a
finished own building: navy a Port, armor a Factory, air an Airfield, except an item that unlocks that building or
leads to it (Flight unlocks the Airfield: none) and Early Warning (Radar's special: none). The tree rules stay:
prerequisites delivered, ordering one fork root locks the other at once, an order counts toward the mastery cap.
Action `research` on an Arsenal item is refused ("... is not researched: buy it in the Arsenal tab ..."). The admin
'finishResearch' and the tutorial deliver orders at once (deliverAllOrders). AIs (arsenalAI.ts) order the next item
of their order (their committed pillar's path at once), at most `aiMaxOrders` 2 on order, keeping `aiIronReserve` /
`aiOilReserve`.
Result (48 medium seeds, before the shop -> first shop round -> pacing round with the prices above): Arsenal items
owned at 20 min 3.2 -> 6.6 -> 5.1; first path per nation 12.5 -> 7.8 -> 8.3 min (first in a game 10.3 -> 4.6 -> 4.6);
first special per nation 23.8 -> 12.7 -> 18.3; first mastery in a game 27.5 -> 19.3 -> 26.2; first Nuclear Fission
37.3 -> 18.3 -> 27.5 min (atom bombs 11 in 9 games -> 65 in 37 -> 26 in 19, first use median 39.6 -> 24.0 -> 31.4);
median game 35.8 -> 29.0 -> 30.3 min; nations alive at 20 min 80% -> 60% -> 62%. Game length and early eliminations
(10-20 min) barely move with science or Arsenal prices: they come from elsewhere in the shop round. A fork is an exclusive group on its two roots; `techtree.choiceLockedBy` follows `requires`, so the
other root and everything after it lock together ("You chose Destroyers; Carriers is locked").
- Navy (Navigation; group navalDoctrine "Navy path"): Surface fleet = Destroyers (fast, cheap, sonar reveals
  submarines within `destroyerSonar`, x3 damage to them) -> Battleships (tough, slow, x1.8 price, shells from twice
  as far and harder, long naval support) | Silent service = Submarines (hidden: `unitVisibleTo`, fired at only within
  `subTargetRange` unless a destroyer or recon sees them; x2.5 vs trade ships and transports, longer blockades,
  richer captures, no shelling or support; with Naval Mastery it fires cruise missiles and is then seen by all for
  `CRUISE.subRevealSeconds`) -> Carriers (a moving airfield: wings strike anything within
  `carrierAirRange` of one, bombers launch from it; its fighters shoot down planes nearby). Per ship: Unit.variant,
  chosen with `buildWarship.variant` (default: the path's first ship; none before a path = the standard warship).
- Armor (Mechanization; armorPath): Light Tanks (cheaper, faster, deeper, a 1-tile band, reveal ahead while
  spearheading; rough ground and forts cost more; weaker holding) -> Deep Raids | Heavy Tanks (dearer, slower;
  through forts and mountains without artillery at lower loss; stronger holding) -> Siege Tanks (forts passed are
  knocked out for `siegeFortSeconds` within `siegeFortReach` tiles of the breached tile; a knocked-out fort is switched
  off for Flak Guns, Tank Traps, Coastal Batteries and the fort bonus alike). Per player: every division of the owner is its path's variant.
- Air (Flight; airDoctrine "Air path"): Ground-attack Planes (support strikes x1.6, raids x0.6) -> Jet Engines |
  Heavy Bombers (raids x1.7, reach x1.5, +1 hp, support x0.7) -> Strategic Bombing. Per player; bombers are stamped.
- Shared: Mechanized Infantry (spearheads lose 15% less; the land a spearhead took holds: attacks on it cost
  `mechHoldDefense` x for `mechHoldSeconds`), Recon Planes (Action `reconFlight {airfield | -1, tile}`: a plane flies
  out, reveals a `reconRadius` circle for `reconSeconds`: intel on every nation with land or a capital in it
  (buildings.hasIntel) and its submarines there; `reconCooldown` per airfield; gold + oil per flight). On its way out
  a recon plane is a fighter target (types.isFighterTarget): airfield fighter cover, carriers and superiority patrols
  shoot it down by the bomber rule (protocol 21); one shot down reveals nothing (all or nothing reads clearer than a
  half circle where it fell, and the alert says so: "...shot down your recon plane before it got there: nothing
  revealed"). SAMs let it pass (fighters are the answer to recon); on its way home it is let go.
- Defense (src/sim/defense.ts, config `DEFENSE`; protocol 22): no unlock of its own, the row opens with Fortification
  (Research tab), and every item needs a finished own Fort ("Needs a finished Fort"). Fork `defenseDoctrine`
  ("Defense lane"): Flak Guns -> Tracking Radar (anti-air lane) | Tank Traps -> Coastal Batteries (barriers lane);
  Defense Mastery (tier 4) after either lane's upgrade. Roots cost 3600 gold + 1200 iron (iron only, `ironOnlyRoots`); the
  upgrades (tier 3) 9000 gold + 2800 iron + 700 oil, 35 s delivery.
  - Flak Guns: every finished, working own Fort (radius 14, +2 per level) and City (10, +1) is a flak site. Every
    `flakCheckTicks` (5) a hostile bomber, ground-attack plane, cargo plane or stealth bomber flying OUT gains wear
    (Unit.flakWear, hashed) = tiles flown x the sum of the strongest `flakMaxZones` (2) zones holding it (0.025 per
    tile, +0.004 per site level above 1), x1.3 ground-attack, x0.7 heavy, x1 stealth (not radar aimed). The stretch
    flown is sampled every tile from a cached site grid (rebuilt on buildingsVersion). At wear 0.8 before release it
    turns home with its bombs (cargo planes bring the troops back). On arrival kills, zone strength, raid cut,
    buildings hit and gold burn are x (1 - wear), then x the air superiority cut, never below 35% (`flakCut`);
    paratroopers landing x (1 - wear). Rockets, cruise missiles, atom bombs and recon are ignored. Flak runs after
    the planes move and before SAMs, fighters, carriers and patrols, which are unchanged. A level-1 fort's centre
    costs a bomber about 35% of its effect, two overlapping level-1 forts about 70%.
  - Tank Traps: trap land is own land within `trapReach` (the fort's radius + `trapBelt` 20 tiles: 48 at level 1
    with Fortification) of a finished, working own Fort (defense.trapStrength; derived, not stored). Strength 1 on
    dug land (trench level 1+), `trapPlain` 0.7 on undug land; barrages and atom bombs flatten the trench (the land
    drops to 0.7), a knocked-out fort lays none. A hostile spearhead head entering trap land moves at 1 - 0.6 x
    strength x factor of its speed (40% on dug land, 58% undug), and its division loses 2% x strength x factor of its
    start strength per trap tile taken, at most 25% per spearhead (Unit.trapLoss, hashed, reset per spearhead).
    Factor: light tanks x1.3, heavy x0.7, Siege Tanks x0; artillery support halves it; a Breakthrough's surge
    (BLITZ.speedMul - 1) is halved there. A fort's own radius still stops a division without artillery or heavy
    tanks, so the belt is where most spearheads meet the traps (balance round: traps that needed a trench inside the
    radius slowed 1% of spearheads, the AI never drives into fort land). Trap holders facing a neighbour with tank
    divisions want one fort more than their cap (placed ~8 tiles behind that border). The preview warns "Tank traps
    ahead: tanks slow to 40% here"; the fort card says "Tank traps: land within 48 tiles slows enemy tanks to 58%,
    dug-in land to 40%"; hedgehogs stand on every third dug tile and every sixth undug one.
  - Tracking Radar (after Flak Guns; needs Radar): every finished, working own SAM site tracks a hostile stealth
    bomber inside `radarReach` (0.5) x its SAM reach (x Early Warning; 30 tiles at level 1). The ticks inside add up
    per SAM site and bomber over the whole flight (`Unit.radarLock`, hashed; not reset on leaving); from
    `radarLockSeconds` (3) on, the bomber is revealed to that side (and its allies) while it is inside a locked circle
    (`Unit.radarSeen`, hashed), and both sides are told once ("...'s Tracking Radar spotted a stealth bomber"). A
    knocked-out SAM site tracks nothing. At speed 30 a level-1 circle takes 2 s to cross, so one pass is not enough:
    the lock mostly completes on the way home past the same radars, while the SAM hunter has silenced the ones near the
    target. Shown: a radar dish and a slow green sweep on SAM art, green lock brackets on a spotted bomber, the SAM
    card line "Tracking Radar: spots stealth bombers within 30 tiles after 3 s", and, aiming a stealth strike, the
    enemy radar circles you have seen (green) with the seconds the round trip spends inside them.
  - Coastal Batteries (after Tank Traps): finished own Ports, and finished Forts within `batteryCoast` (4) tiles of
    water, fire every `batteryFireSeconds` (2 s, staggered by building id) while working (not knocked out, hp at least
    `batteryFireHp` 0.5) at one hostile ship of a nation at war with them (naval2.atWar; never in peace) within
    `batteryRange` 30 (+3 per level, at most `batteryRangeMax` 33: battleship shelling reaches 35). Target order: a
    warship that fired a cruise missile in the last 30 s, then warships whose shelling reaches the battery, then
    other warships (nearest, then id); hidden submarines are not seen. A warship loses `batteryDamage` 0.4 hp (of 3).
    Shore fire on transports (every tick, defense.updateShoreFire): a sailing transport inside the range of a working
    battery of a nation at war with it, or of the nation it sails to invade (the landing starts the war, so the old
    war rule let every first landing through), loses `batteryTransportPerTile` 1.2% of its troops per tile sailed
    there, x (1 + `batteryTransportExtra` 0.5) per further covering battery (at most `batteryTransportStack` 3
    counted), at most `batteryTransportMaxLoss` 40% per voyage (`Unit.shoreLoss`, hashed); never sunk. Crossing one
    battery's full reach costs about 30%. (Before, a transport got one 6% shot at most: they sail 10 to 20 tiles/s
    and came third in the 2 s target order, and the batch showed 0% lost.) Invasions are worn down, never stopped. Silencing: AI warships, and a player's on Auto or Bombard, shell the nearest working
    hostile battery in their reach before the coast (`shellBatteryTarget`): `batteryShellDamage` 0.05 x their
    shelling x s off its hp, never below 0.1; under 0.5 it is silent until it mends (0.01 hp/s). AI landings: score x
    0.6 per working battery covering the landing tile (x 0.85 with an own warship there). Shown: big gun casemates on
    Port and coastal Fort art, a muzzle flash, shell arc and splash with a hit spark, a steel-blue arc over the water
    (selected own battery, or enemy ones near your warships), and the card line.
  - AI: Defense is a second interest next to the committed pillar (aiDefenseCommitted, never at Easy): turtles,
    nations facing a threatening neighbour with 1.8x their army, or threatening neighbours with 10+ bombers (balance round: the old 1.5x and 6 put Defense in 40 to 60% of nations). A neighbour threatens when it fights the nation now (an attack either way) or holds `aiThreatBorder` (25%) of its land border; far rivals and short borders no longer count (on the World map every rival's bombers and every short border did, and 60% of nations took Defense). On the World map (many neighbours, long wars) the bar is higher: `aiStrongerNeighbourWorld` 2.4x or `aiEnemyBombersWorld` 16 bombers, and each trigger takes only the nations whose per-game hash is above `aiWorldPass` (about 35%). Fork lean: enemy tank divisions
    toward Tank Traps, enemy bombers toward Flak Guns, plus the per-game hash. Flak holders put forts next to cities
    enemy bombs hit in the last 60 s; trap holders face the neighbour with the most tank divisions (forts ~8 tiles
    behind that border). A Defense AI buys its lane's upgrade when it can (Tracking Radar needs Radar).
  - Defense Mastery (part 3; src/sim/counter.ts, config `COUNTER`; tier 4, 25000 gold + 8000 iron + 2000 oil, 45 s,
    counts toward `MASTERY_CAP`; needs Tracking Radar or Coastal Batteries) = Counteroffensive + Hardened shelters.
    Counteroffensive: every troop an enemy attack (combat.ts stepAttack) or spearhead (tanks.ts) loses taking a tile
    a working Fort of yours covers (`buildings.isFortified`) fills `Player.counterMeter` (hashed) by loss / max(`fillMin`
    4000, `fillShare` 0.4 x your whole army); one that runs dry or is stopped by a fort there adds `failBonus` 0.2. The
    nation that bled last is `Player.counterFoe` (hashed). A launched push stays on its nation
    (`Player.counterPushFoe`, hashed) until it ends: no refill from that nation meanwhile, others still fill the meter
    and name the next target. Full: Action
    `counteroffensive {}` (Counter in the bottom bar, Counteroffensive on Fort cards; disabled with the reason, e.g.
    "Meter 60%: it fills when enemy attacks bleed on your fortified land") sends `troopShare` 0.4 of every troop type
    at home as an ordinary attack at that nation, focused on its border tile nearest to one of your working Forts, and
    drives your idle tank divisions within fort radius + `divisionReach` 4 of a Fort into a spearhead there. For
    `seconds` 30 (`Player.counterUntil`, hashed) your attacks and spearheads on that nation run `speedMul` 1.6 x faster
    (front rate, spearhead head speed) and lose `lossMul` 0.6 x (fightCtx loss factor), spearheads `depthMul` 1.4 x
    deeper. The meter empties. Shown: the meter as a top-right chip ("Counter 60%", brass fill; "Counter ready") and a
    line on Fort cards; a wide brass arrow sweeps from the Fort with dust (`counterPush` effect, fx/counterFx.ts).
    AI (`aiCounter`, every decision): strikes back when full, keeping `aiKeepHome` 0.15 of its cap at home; never at a
    human at Easy. Hardened shelters: an atom bomb on land a working Fort of its owner (with the mastery) covers,
    judged before the blast: troop loss counts those tiles x `shelterMul` 0.5, buildings there lose 0.5 hp and are
    knocked out `shelterKnockSeconds` 30 s instead of destroyed (a second bomb finishes them), and sheltered core land
    stays its owner's (irradiated). The atom aiming preview shades sheltered land blue with the line "Hardened
    shelters: Azuria's forts cover 140 tiles here: 50% troop losses, 3 buildings take 50% damage"; a pale blue dome
    ring flashes over the blast (`shelter` effect).
- Mastery (tier 4) in at most `MASTERY_CAP` = 2 of the 4 mastery pillars per game (`masteryLocked`: 'locked-choice',
  "Mastery 2 of 2 used (Navy, Air)"): Naval (veterancy xp x2, bombardment / support reach x1.3, +2 warships, cruise missiles from warships, destroyers, battleships and submarines: section 7), Armor (pockets up to x3
  bigger collapse, x1.5 troops lost in them), Air (every wing x1.5 bombers, and the stealth strike: section 7).
AIs (variantsAI.ts): a fork by the map and personality (enemy trade and ports -> silent service; forts and mountains
-> heavy tanks; enemy cities and factories -> heavy bombers; plus a per-game hash), the committed pillar's path right
after its prerequisites and its mastery only there; one battleship in three, one carrier in four; recon over the
enemy it fights.

### Special upgrades (src/sim/specials.ts, config SPECIALS)
Arsenal items (bought: Action procure) that change behaviour, not stats; listed in the Arsenal tab (arsenal.ts, kind 'special').
- Amphibious Tanks (Mechanization + Navigation): divisions wade across water at most `amphibMaxWater` tiles wide on a
  straight line (moves: tanks.ownLandPath with specials.narrowWater; spearheads cross instead of stopping at the coast,
  launch reach + `amphibLaunchReach`). Each landing costs `amphibLandingLoss`. Counters: hostile warships within
  WARSHIP_RANGE and mines bleed a wading division; a holding division left in the water falls back home.
- Early Warning (Radar): own SAM radius and airfield fighter cover x `ewRadiusMul`; enemy submarines seen x
  `ewSubRangeMul` farther from own coast / ships and within `ewSubSiteRange` of own SAMs / airfields / watchtowers;
  watchtower warnings farther; night bombers dodge it only `nightDodgeVsRadar`.
- Naval Mines (Navigation + Fortification): water within `mineRadius` (+ per level) of own finished ports. Hostile
  warships there lose `mineDamagePerS` hp/s; invasions lose `mineTransportLossPerTile` of their troops per mined route
  tile (cap `mineTransportMaxLoss`; x `mineEscortMul` with an own warship within `mineSweepRadius`, none with a
  destroyer); destroyers are immune; own / allied ships and trade ships are safe. Counters: escorts, destroyers,
  taking or bombing the port, landing elsewhere.
- Drop Tanks (Flight): air-wing reach x `dropTanksRange`, paradrops x `dropTanksParadrop`, superiority patrols x
  `dropTanksPatrol` (airWingRange / airPatrolRadius / paradropRange take the state for it).
- Night Bombing (Flight): every SAM shot and fighter pass (airfields, carriers, patrols) at its bombers misses with
  `nightDodge` (state.rng); bombs scatter up to `nightScatter` tiles, radius x `nightRadius`, damage / support kills /
  raid cut x `nightEffect`. Counter: Early Warning.
AIs (arsenalAI.ts, from ai.ts nextTech): one special per few techs (none before 6 techs) and, except Early Warning,
only once the committed pillar's fork root is in: Early Warning against a large air force among its neighbours /
wars (Radar first), Night Bombing for air nations with bombers against strong SAM / fighter cover (not against Early
Warning), Drop Tanks for air nations with 2+ airfields, Naval Mines for admirals / navies with a port while rivals
sail, Amphibious Tanks for warlords / armor nations whose coast faces narrow water. With Amphibious Tanks, a division
with no land front strikes across the strait (aiAmphibTarget) and support-mode route checks may wade. The committed
pillar sticks once a mastery or path upgrade is in; a mastery only jumps the research queue from
`ARSENAL.aiMasteryMinTechs` techs; carriers only for nations with an airfield.

### Gold uses (src/sim/spending.ts) and bulk orders (src/sim/bulkbuild.ts)

- `hireMercenaries { amount }`: instant infantry; the price per troop rises with game time and with every hire in a
  60 s window (integrated over the amount) and with the buyer's land share (mercenaries prefer underdogs), at most 15% of the cap per window, home troops at most 10% over the cap.
  AIs hire when losing at home, when a big attack runs while the bar is under half full, or during any war against
  another AI nation while the bar is under 65% (wars on a human keep only the first two), with at least
  `AI_MERC_MIN_GOLD_SECONDS` (4) of gold income saved, spending up to 60% of their gold (75% when losing; x1.3 warlord,
  x0.8 merchant and turtle), at most every 12 s (aispending.ts).
- `fundAlly { ally, gold }`: gold to an ally, which likes you more, needs less trust and strength to join your wars
  and attacks nations at war with you up to +20% harder for 90 s (`GameState.allyFunds`).
- `warBonds`: +15% attack for 40 s, 150 s cooldown, price max(1 500, 45 s of gold income).
- `buildMany { building, tile, count 1..5 }`: places (or picks the own building of that type nearby) and queues up
  to count levels; `upgradeArea { tile, radius, building?, levels }`: queues levels for every own building in the
  area, cheapest first. Every level is paid up front at its normal price (each makes the next of the type dearer) and
  built one after another with its normal time (`Building.queuedLevels` / `queuedPaid`); short of money the order
  queues what it can pay. `cancelQueuedLevels { tile }` refunds the queue; demolishing refunds it in full; a capture
  drops it. Previews for the client: `buildManyPreview`, `upgradeAreaPreview`, `mercenaryPrice`, `fundAllyEffect`,
  `warBondsInfo`.
- `upgradeBuildings { tiles (1..200), levels 1 | 3 | 5 }`: the same queueing for a list of own buildings (the
  client's Shift+drag box selection; tiles without a building of yours are skipped, the order fails only when none is
  yours), cheapest level first as far as the money goes; preview `upgradeBuildingsPreview` (cost, shortBy, seconds
  until the slowest building is done). The client has no circle tool any more (`upgradeArea` stays for the AI): the
  box selects your buildings, chips filter them by type, the bar orders Upgrade x1 / x3 / x5 (U, Shift+U cycles).

## 7. Navy, air, missiles (mobile units)

`Unit` objects with float positions, moving each tick.
- **Transport**: launched from your coast (a Port is +60% faster and costs no gold) to a target coastal land tile,
  also by an attack click on land across water. Carries troops (composition as sent). The launch site is the
  nearest own coast on the same sea (straight line, ports count as closer); the route is `grid.waterPath`: water
  bodies are labelled once, so a route to another sea fails at once; long routes are short A* legs between
  waypoints of a coarse 8x8-block route (weighted A*, Chebyshev heuristic), with a search budget per launch
  (AIs smaller than humans). On arrival it becomes an `Attack` from a 1-tile beachhead (the landing tile is captured
  first, paid like any tile); at blitz-held land or a protected nation the troops come home instead (`landingBlock`,
  see Paratroopers), before any mine losses. Can be sunk. Max 3 at sea per player (+2 per Port, +1 Navigation).
- **Warship** (Port, Navigation): patrols near its port or a set point; attacks enemy ships within `WARSHIP_RANGE`
  (35) tiles; bombards enemy coastal troops within half of it (battleships x2; target search and shots every 5 ticks
  per ship, staggered).
  Ordered on a clicked water tile (`buildWarship {port, tile}`, src/sim/navy.ts): any water of a sea an own finished
  Port touches, however far from it (`warshipSpawnable`, `warshipSpawnSeas`; port -1 = the sim picks the nearest such
  port; a lake or another ocean no port of yours touches is refused); paid at once, it appears there after
  `WARSHIP_BUILD_SECONDS` (6, x build speed, faster at higher port levels) in `state.unitQueue`. The old form without
  `tile` places it next to the port. **Auto-intercept**: a patrolling warship (state 0) scans every
  `WARSHIP_SCAN_TICKS` for hostile ships of its sea within `WARSHIP_DETECT_RANGE` (3 x range): transports first, then
  warships, then trade ships of nations it is at war with; it chases (state 2, `Unit.chase`) and shoots its quarry
  first, and sails back to its post (`cargo`) when the target is gone, out of sight for `WARSHIP_CHASE_GIVE_UP` s, or
  beyond `WARSHIP_LEASH` (100) tiles from the post. A patrolling ship more than 2 x `WARSHIP_PATROL_RADIUS` from its
  post (a chase or a trip cut short) patrols where it is (its post moves there). Ships under orders (state 1) don't divert. **Groups**: `moveWarships
  {unitIds, tile}` (own warships only, at most `MAX_GROUP_UNITS`) sends each to its own slot of a formation 2 tiles
  apart around the click (`navy.formationTiles`).
- **Tank division** (Factory, Mechanization; src/sim/tanks.ts): `buildTankDivision {tile}` at an own finished
  Factory (one per Factory level) costs gold, iron, oil and `TANK_DIVISION_TROOPS` from the pool (armor first, with
  an infantry and artillery escort) and appears after `TANK_BUILD_SECONDS`. `moveTankDivision {unitIds, tile}`: own
  land = drive there over own land (8-neighbour A*, formation) by rail: `UNITS.tankDivision.speed` (20) tiles/s, x
  `TANK_MOBILITY.railways` with Railways, wading at most `TANK_MOBILITY.wadeSpeed` (`divisionDriveSpeed`,
  `divisionMoveTime`); enemy or neutral land within `TANK_LAUNCH_REACH` (12) of own land = drive to the nearest own
  tile whose straight line to the click crosses no water (narrow water with Amphibious Tanks), then a **spearhead**
  along the line through the click (at the border the line picks the direction that runs furthest through that
  owner's land): a band `TANK_SPEARHEAD_WIDTH` wide, `TANK_SPEARHEAD_SPEED` (8) tiles/s on plains (x
  `TANK_TERRAIN_SPEED`), at most `TANK_SPEARHEAD_MAX_DEPTH` (60) deep, each tile costing a normal attack's losses x
  `TANK_SPEARHEAD_LOSS` x terrain x (1 + 1.5 x the defender's armor share). Mountains and forts stop it unless the
  division carries `TANK_ARTILLERY_SUPPORT` artillery; water, a third nation, `TANK_SPEARHEAD_MAX_DEPTH` or falling
  under `TANK_SPEARHEAD_MIN_SHARE` of its strength end it (`spearheadEnded`: tiles taken, losses). A spent division
  disbands (troops go home); a holding division gives own land within `TANK_DEFENSE_RADIUS` +35% defence; bombers
  hurt divisions on the move; a division not attacking whose ground is taken falls back to the nearest own land
  within `TANK_FALLBACK_RADIUS` (losing `TANK_FALLBACK_LOSS` of its troops; automatic drives back to the front wait
  `TANK_FALLBACK_PAUSE` s) while it holds `TANK_FALLBACK_MIN_SHARE` of a full division, else it is overrun and its
  troops go home. `spearheadPreview` gives the line, the
  expected depth and warnings without changing anything. AIs build divisions whenever a Factory, armor and the price
  allow (`TANK_MOBILITY.aiGold` / `aiMaterials` / `aiArmor`; up to 3, turtles and merchants 2, or half their factory
  capacity when that is more, at most 6; warlords up to their capacity, at most 6) and
  spearhead into their main war, or else into the nation attacking them hardest, once the preview expects at least 3
  tiles (`aiTankDivisions`, through applyAction).
- **Warship stances, shore bombardment, blockades** (src/sim/naval2.ts; `setUnitStance {unitIds, stance}`):
  `auto` (default: intercepts near its post and, while its owner is at war, roams: takes up station off enemy coast
  anywhere in its sea (Follow my war: the war target's coast nearest the main front; else near the ship, then
  anywhere; fronts first; stations `NAVY_REACH.crowdRadius` apart) and its post moves with it; after the war it
  patrols where it is), `hunt` (intercepts any hostile ship within `NAVY_HUNT_DETECT` and ships of nations at war
  anywhere in its sea, no leash; patrols where the chase ended), `hold` (intercepts near its post, never roams);
  `auto` / `hunt` ships under `NAVY_REACH.repairBelow` of their hp sail to the nearest own Port of their sea (if
  there is one) and stay there until mended; a coast search that finds nothing waits `NAVY_REACH.retrySeconds`
  and a station / Port trip whose route search fails waits `NAVY_REACH.sailRetry` (45 s) (`Unit.retryTick`); `escort` (sticks to own transports, then trade ships; an escorted ship takes
  x `NAVY_ESCORT_DAMAGE` damage; escorts sail x2), `bombard` (parks off enemy coast, shells x
  `NAVY_BOMBARD_STANCE_KILL`; near it first, else anywhere in its sea; home after the war), `blockade` (parks off
  an enemy port anywhere in its sea). State 3 = on station (`Unit.station` = the coast
  or port tile), 4 = escorting (`station` = the ship's id). "At war" = an attack running between the two, or within
  `NAVY_WAR_MEMORY` s (`state.warMemory`). Fronts: enemy land within `NAVY_SUPPORT_RANGE` of own warships costs
  defence / (1 + bonus) and advances faster (bonus 0.45 for the first ship, x0.75 for each further one, cap 1.4) and
  counts as supplied; a landing next to own warships pays x `NAVY_BEACHHEAD_LOSS` and its beachhead supplies twice as
  long. A port within `NAVY_BLOCKADE_RANGE` of a warship at war with its owner is blockaded: its trade pays x 0.25,
  its owner's land within `NAVY_BLOCKADE_SUPPLY_RADIUS` is badly supplied (attacks) and unsupplied (defence), and the
  blockader's warships capture its trade ships (cargo x `NAVY_CAPTURE_GOLD` to them). Veterancy (sinking, shelling):
  +1 max hp and +20% damage per level; ships near an own port mend. Fleet cap `NAVY_CAP_BASE` + 3 per port level;
  higher ports build faster. Carriers: support range x1.5; Submarines: blockade range and captured gold x1.5. AIs
  (`aiNavy`): at war, fixed roles per ship (blockade / bombard / auto, admirals also hunt; damaged ships mend first),
  escorts for transports
  (their auto ships roam to the enemy's coast by themselves); coastal AIs research Navigation once boxed in or at 5 techs.
- **Each warship type's job** (src/sim/navalroles.ts, config `NAVAL_ROLES`; hooks in navy.interceptStep, units.updateWarship,
  naval2.warshipThink): for every player's ships (gunnery and chases on any stance, the jobs on `auto`; a move order or
  another stance is never overridden) and AI ships from Normal up (`rolesOn`; Easy keeps the old habits, gunnery aside).
  Gunnery (`gunRank`): in range, a submarine shoots transports, then trade ships, then warships, destroyers last; a
  destroyer shoots a submarine it can target first; other ships the nearest, as before. Chases (`roleRank`, `chaseAim`):
  a chase of a transport or trade ship sails to the first tile of its route it can reach in gun range no later than the
  ship does (an intercept, not a tail chase); a submarine chases transports, then trade ships of nations at war (on
  `auto` and `hunt` anywhere in its sea, `preyAnywhere`), and a warship only when it is soft (under `softHp` of its hp,
  or no other warship of its side within `loneRadius`), never a destroyer, prey a hostile destroyer is near
  (`destroyerSonar` + `destroyerPad`) or prey inside a hostile minefield, and it holds at `standoff` x `WARSHIP_RANGE`
  from its prey (others fire back only within `subTargetRange`); a destroyer chases a submarine its sonar finds first;
  a carrier chases no whole warship. Submarines dive away (`subThreat`, `evade`; AI on any stance, a player's on `auto`):
  with a hostile destroyer within its sonar range + `destroyerPad`, or hostile guns that can fire at them and outweigh
  their hp (any such gun when under half hp), they sail `evadeDist` straight away (else turning by 45 degrees) and keep
  off stations for `evadeSeconds`. A warship hit by a submarine it cannot see (damaged, with a hostile submarine in gun
  range it cannot target; `unseenAttacker`; AI on any stance, a player's on `auto`) runs to the nearest other own
  warship within 2 x `loneRadius` (with company it is no soft prey, `friendTile`), else sails away the same way; a
  destroyer heads for it instead (its sonar finds it there). A submarine blockades (stance `blockade`, and `auto` at war: it has no shelling to do
  off a coast) a port of the nation it aims at that no hostile destroyer guards (`portGuarded`), from a spot inside its
  blockade range less `blockadeInset`, outside hostile minefields, farther than the port owner's reveal range from its
  land when the sea allows (`subStationWater`); with no port to blockade an `auto` one patrols and hunts. A destroyer on
  `auto` at war (`destroyerJob`): escorts an own transport at sea that has no escort, else sails to an own blockaded Port
  of its sea (its sonar finds the raider), else, when a nation at war with its owner has Submarines, escorts an own trade
  ship (at most `tradeEscortShare` of the owner's auto destroyers). Landings (`coverLanding`): an own transport bound for
  a nation's coast with no own supporting warship near the landing tile gets the nearest free `auto` ship that supports
  (AI: also `bombard`) within `landingReach`; it sails off the landing tile. AI nations from Normal up: transport
  escorts are destroyers when one is in reach (`aiNavy`), submarines blockade only a port of the foe on their own sea
  (else they hunt), against a foe with Submarines every other destroyer stays on `auto`, and landings go in under the
  guns: a coast within support range of an own warship scores `AI_LANDING_FLEET_BONUS` more (ai.ts `landingTarget`;
  such a beachhead costs a fifth), and from Hard up (`AI_LANDING_UNDER_GUNS`) the coasts their warships are stationed
  off are landing candidates too (at Normal that made World games end 2 to 3 minutes sooner).
- **Divisions, part two** (src/sim/armor2.ts; `setDivisionMode {unitIds, mode, front?}`): a spearhead no longer
  spends a division (it disbands only under `TANK_DISBAND_SHARE`); holding divisions refit from the pool
  (`ARMOR_REFIT_FACTORY` per s near an own Factory, `ARMOR_REFIT_FIELD` elsewhere). Spearheads of 8+ tiles give
  veterancy (`ARMOR_VET_XP`): +12% speed and depth, -8% losses per level. Encirclement: every `ARMOR_POCKET_EVERY`
  tiles and at the end, pieces of the target's land next to the line closed by the attacker's / allied land, water
  and the map edge (no capital, under half its land, at most `ARMOR_POCKET_MAX_TILES`) collapse to the attacker,
  killing that share x `ARMOR_POCKET_KILL` of its army. Modes: `hold`; `support` (holds behind `front`, every
  `ARMOR_SUPPORT_SCAN_SECONDS` strikes the best of 8 border tiles of nations at war within `ARMOR_SUPPORT_RADIUS` by
  expected depth + `ARMOR_CUT_BONUS` for a line that crosses their land, when at `ARMOR_SUPPORT_READY` strength;
  drives to a Factory to refit under `ARMOR_SUPPORT_REFIT`); `refit` (to the nearest Factory, then hold). Cap: one
  per Factory level, + one per 2 levels with Railways. A support division whose front is more than
  `ARMOR_SUPPORT_RADIUS` + 12 tiles away jumps there by rail (route search `TANK_MOBILITY.jumpBudget`). AIs put their
  divisions on `support` at the main war's front: the foe's border tile nearest the focus of the biggest attack between
  them (`aiDivisionModes`); warlords field up to 6.
- **Breakthrough** (code name blitz) (src/sim/blitz.ts, config `BLITZ`; the name the player reads is `BLITZ_NAME`, one constant, so a rename is
  one line; Action `blitz {unitId, tile}`, protocol 21): with Armor Mastery (which keeps its bigger encirclements) a
  tank division can blitz: it pops a smoke screen at its launch tile (Effect `smokeScreen`) and surges into a spearhead
  at `BLITZ.speedMul` (2) x the head speed and `BLITZ.depthMul` (1.5) x the depth, a band `BLITZ.width` (5) tiles wide,
  losses x `BLITZ.lossMul` (0.6); every tile it takes holds for `BLITZ.holdSeconds` (20) (`state.blitzHolds`, triples
  tile, owner, until tick, hashed; `heldBy`): attacks don't take it (it is no front tile), landings can't land on it (the troops come home),
  other spearheads stop at it and encirclements leave it. Checks (`blitzBlock`, plain reasons for the button): own
  division not in a spearhead, Armor Mastery, recharged (`Unit.blitzReady`, `BLITZ.cooldownSeconds` 120, hashed),
  `BLITZ.minShare` (50%) strength, `BLITZ.oil` (100) oil; the target as for a spearhead (`blitzPreview`). `Unit.blitz`
  (hashed) marks the spearhead; a fall-back on the way, or a new order, calls it off (the cooldown stays). AI from
  Normal up (armor2.ts `aiMayBlitz`, keeping 2x the oil): a ready division blitzes a strike that cuts the enemy's
  land, and breaks a stalemate (no strike worth it near its front) when a blitz would get 12+ tiles deep; never into a
  player's land at Easy or Normal; Easy AIs never blitz. A player's divisions never blitz by themselves. Client
  (client/blitzUi.ts, render/blitzOverlay.ts): a Breakthrough button on the division's orders bar (icon and name, or the name
  and why it can't go: "Recharging 40 s", "Needs Armor Mastery"), a target mode (ui.mode `blitz`) with the wedge
  preview, the push arrow and the held land (hatched, "Holds N s") on the map, the smoke screen and dust trails (fx),
  a card line, sounds from the existing ids, How to play and a guide tip. Its spearhead fires visibly like any other
  (client/fx/tankFire.ts), `BLITZ_FIRE_MUL` (0.7) x the time between shots, so a little more often.
- **Smarter armour** (armor2.ts, `armorLevel`: a player's divisions on their automatic modes count as Normal at every
  difficulty; AI divisions follow `AI_ATTACK_LEVEL`, Easy keeps the old habits). A player's own move orders and
  modes are never overridden (a drive the player orders clears `Unit.ended`, so the division stays where it was sent).
  - Strikes (`bestStrike`, a division that finds none looks again after 4 s): besides 6 border tiles (Easy 8, as before), the best 3 (Hard up 4) lines that **cut** (`cutClicks`): from our land
    across 3 to 24 tiles of a nation at war with us and out onto our or allied land or water (a thin strip, a bulge,
    an enemy spearhead's band, the way back from a tip, the way to their coast), each scored by the piece it should
    close off (`pocketBeside`: a flood of their land beside the line of at most 400 tiles that runs out without the
    capital; a tenth of its tiles, at most 30, on top of `ARMOR_CUT_BONUS`); the base of an enemy spearhead running
    into our land scores `ARMOR_CUT_BONUS` more. A straight line expected to bleed the division under 30% (it would end worn on a
    thin tip, where most overrun divisions were caught) scores x0.6 - 4; from Hard up the strength left counts (x6).
  - A straight strike (no cut) needs 70% of a full division (a cut: `ARMOR_SUPPORT_READY`); a division under 70%
    drives to a Factory within 48 tiles and refits there to 85%.
  - **Together**: the ready divisions on support within `ARMOR_SUPPORT_RADIUS` + 12 tiles of the strike go in with it,
    side by side (at most 3, one order); from Hard up an AI division alone waits while another on support drives up
    (not for a cut).
  - **Off a thin tip**: a division standing where own land runs under 3 tiles deep (an AI one on support or hold any
    time, a player's on support for 60 s after its spearhead ended, `Unit.ended`, hashed) acts at once (every tick for
    1 s after the spearhead, then every second while `ended` lasts, else every 3 s): ready and just after a spearhead,
    it strikes on along a cut from there; else it drives back to solid ground behind its front (looked for up to 40
    tiles out), over a flood of our land when the quick search fails. Drives away from the fighting (off a tip, to
    refit) don't wait out the pause after falling back.
  - **Cut off** (its own land around it a piece of under 60 tiles; a player's support division too): it breaks out
    along the shortest line across the enemy's land back onto ours it has the strength for, at any strength (a spent
    division's troops go home; overrun, a quarter would be lost).
  - **Near the enemy** (land of a nation at war with us within `TANK_FALLBACK_RADIUS`; a player's division only while
    `ended` lasts) it holds where own land runs 6 tiles out all round (3 when there is none such near the front), even
    during the pause after falling back.
  - **Fair to a new player**: a Normal AI looks for no cut lines into a player's land (straight strikes only, as
    before), needs 80% for one and sends its divisions one at a time (`softOn`; wars between AIs and Hard up keep the
    full habits).
  - Work budgets for all divisions together (`spend`; over budget waits for a later think): 1 strike scan a tick, 1
    land flood of an AI drive every 5 ticks; cut lines are looked for within 16 tiles of the front at Normal, 20 from
    Hard up.
  - Routes: a drive the quick search gives up on floods our land (as for a player's following divisions); an AI
    division whose front can't be reached over our land supports one it can reach for `DETOUR_SECONDS`.
- **Auto for every vehicle** (protocol 16; src/sim/warTarget.ts and the vehicle files): what a new player's vehicles do
  with no clicks. A player's **war target** (`updateFollow`): the nation it attacks with the most troops; with no
  attack on a nation of its own, the last target while that war is live (an attack either way within
  `NAVY_WAR_MEMORY` s: a short poke by another nation between two of our waves doesn't swing the units), else the
  nation attacking it hardest (defence is a war too; a nation before a tribe it attacks); the last target stays
  `FOLLOW_MEMORY_SECONDS` after its war ends. AI players keep their own front anchor (their attack, else capital). Defaults for a player's new units (AI units unchanged):
  divisions start on `support`, following (`tanks.makeDivision`); an airfield with no wing gets the player's last
  "every airfield" choice (`setAirMission` with airfield -1 stores it in `AirState.defaults`, hashed; a picked target
  out of reach: the same mission following), else Support following (`airwings.autoWings`, once a second); silos
  auto-fire (above); warships stay `auto`. Reach: a following support wing whose main front is beyond its reach bombs
  the target's border tile in reach nearest the main front, else (overseas) the target's coast nearest the airfield,
  else the border of another nation we fight (`supportInReach`); a following strategic wing with nothing of the
  target in reach raids another nation we fight. Divisions: a drive the quick search gives up on floods the
  player's land (`landFlood`) and drives that route; when the main front can't be reached over own land (found by
  that flood, or near the front when the strike's launch tile can't be reached), a following division supports the target's border it can reach (or another war's) for `DETOUR_SECONDS` (60, `Unit.detour`,
  hashed); with no land border to the target at all it supports the nearest front of another war, else holds.
  Superiority wings (following) patrol where hostile bombers aim at our land now (`airwings.patrolCentre`: the aims of
  hostile bombers in the air and of hostile support / strategic wings, weighted by their stored bombers; the candidate
  in the patrol centre's reach whose circle holds the most), else over our side of the main front.
  Warships: a player's `auto` ship doesn't start or keep a chase where hostile warships within
  `NAVY_REACH.oddsRadius` (50) of the target outnumber its own warships near it (`navy.outnumbered`), falls back to
  the nearest own Port of its sea when they outnumber it where it is (then waits `NAVY_REACH.regroupSeconds`, 20,
  before its next coast search) and skips coasts watched by more enemy warships than own ones (other stances score
  such a coast `dangerPenalty`, 60 tiles, worse per ship short). The cards say
  what auto does in one line (`client/follow.ts`: `unitAutoLine`, `airAutoLine`, `siloAutoLine`, e.g. "Auto:
  supporting the front with Azuria", "Auto: no war, waiting").
- **Trade ship**: each Port periodically sends one to one of a stable handful of partner ports on its sea (a pair
  hash picks them) of players not at war with it (allies weighted x2), so routes stay cached. Delivered gold goes to
  both owners (scaled by path length). Enemy warships sink them.
- **Bomber** (Airfield, Flight): flies to a target tile within its airfield's reach (`airWingRange`); on arrival a
  front strike or a raid, by the same rule as a wing sortie (below); then flies home. SAMs and enemy fighters in
  range can shoot it down.
- **Cargo plane** (`transportPlane`, Airfield, Flight): carries paratroopers straight to their drop tile (section
  4, Special land abilities); intercepted like a bomber.
- **Fighter** (Airfield): stationed; intercepts enemy bombers, cargo planes and outbound recon planes within its
  airfield's radius (80, +15 per level).
- **Air superiority** (protocol 21; airwings.ts `airSuperiorityAt`, config AIR `superiority*`): a nation's side
  (itself and its allies) guards a tile with the fighters of every finished, working airfield whose cover circle
  (`airfieldRadius` x Early Warning) or superiority patrol circle holds it, plus `carrierFighters` (2) per carrier
  within `carrierRadius`. It holds the sky there when that count is at least `superiorityMinFighters` (2) and more than
  the bombing side's own count at the same tile. Enemy bombs landing on a guarded tile do `superiorityBombCut` (40%)
  less: support strike kills and the zone strength they add (so the defence cut and bleed), the raid income cut,
  buildings hit, troops killed and Strategic Bombing burn. No dice and no state of its own: it is read at arrival from
  the airfields, wings and carriers. Bombers still fly and still face interception; the attacker takes the sky back by
  matching the fighters there (a patrol over its own side of the front). Shown on the airfield card ("Air
  superiority: enemy bombing within 80 tiles does 40% less, while their fighters there are fewer"), as the selected
  airfield's fighter cover ring and its patrol ring on the map (labelled "enemy bombs -40%"), in the strike preview,
  in the bombing alerts ("(air superiority: 40% less)") and in the airfield's last result (`AirResult.guarded`,
  hashed).
  AIs: from Normal up an airfield keeps `aiFightersBase` (2) fighters plus one per `aiFightersPerBombers` (4) bombers of
  the nations it fights in reach of it, plus one while enemy bombers or recon planes fly at its land (at most
  `aiFightersMax` 5, half the room); bombed by 4+ bombers where no fighters of its own guard the aim
  (`aiUnguardedBombing`), it wants an airfield facing that nation (priority 5, within its 3 airfields); the airfield
  nearest its main attack (or its only one) patrols instead when 4+ enemy bombers aim inside its patrol and no other
  patrol reaches them (its bombers still fly manual strikes); a second patrol (3+ airfields) where 6+ enemy bombers
  aim; when the foe holds the sky over the AI's main front, its patrol flies over its own side of that front; recon never flies through known
  enemy fighter cover (`fighterCoverOnRoute`), it tries other aims and airfields; strategic raids weigh guarded targets
  40% less. A player's Auto does the same without overriding orders: auto recon flies around fighter cover (the front
  instead of deeper, else it waits: "Auto recon: waiting, enemy fighters guard X"), strategic wings weigh guarded
  targets less.
- **Rocket** (Silo, Rocketry): fast missile, radius 7: destroys buildings, kills troops. A level-L silo has L launch
  slots (one reload `SILO_COOLDOWN` = 30 s each, reloading L times as fast; an atom bomb uses `ATOM_SILO_SLOTS` = 2 slots, so a silo
  cannot spam nukes). Can fire by itself (auto-fire, below).
- **Cruise missile** (Naval Mastery; units.ts `launchCruise`, cruise.ts, config `CRUISE` and `UNITS.cruiseMissile`;
  Action `cruiseMissile {ship, tile}`, protocol 21; anti-ship and sea-skimming protocol 22): a small rocket fired from a warship, destroyer, battleship
  or submarine (not carriers: "Carriers carry no cruise missiles") of a nation with Naval Mastery, at land within `CRUISE.reach` (50 tiles, a deep coastal
  belt, beyond a warship's own `WARSHIP_RANGE` 35) of the ship. Radius
  `CRUISE.radius` 6 (a rocket's is 7): hostile buildings in it destroyed, troops killed by the rocket rule
  (`ROCKET_TROOP_KILL` x the army share living there, at least `CRUISE.killMin` 12000). 700 gold + 60 oil per
  missile; each ship reloads its cell for `CRUISE.reloadSeconds` (20 s, `Unit.cruiseReady`, hashed). A submarine
  that fires is revealed to every nation for `CRUISE.subRevealSeconds` (8 s, `Unit.revealedUntil`, hashed;
  variants.subFiredReveal inside subRevealedTo, so the map, fog.unitSeen, navalCanTarget, batteries and anti-ship
  missiles all see it and fire at it like any ship), then hides again (so the Submarine path, which reaches the
  mastery through Carriers, gets use of it). It flies straight
  from the ship at 35 tiles/s (a rocket flies 55) and SAMs shoot it down like a rocket: 1 hp, the rockets' place in
  the interception order. Validated like a rocket: not own land, not an ally, no peace time; noNukes does not touch it;
  under fog of war a player may fire at land out of sight (the sim judges by the real owner), the AI only at buildings
  it knows. The target nation gets a 'missile' event ("X launched a cruise missile at Y", alert "Cruise missile
  incoming"). AI (`aiCruise`, every air turn): a nation with the mastery at war picks the best known building of a foe
  in reach of its loaded ships (SAMs, silos and airfields first, more so within `aiLandingNear` 30 tiles of a landing
  of its own on the way; then factories, forts, ports, arsenals, cities and the rest), fires a salvo one larger than
  the ready SAM shots covering the route and target, never into more than `aiMaxCover` (2) of them, and keeps
  `aiReserve` (2) missile prices in gold; surface ships fire before submarines (a salvo uses a submarine only when
  no surface ship in reach is left, and a player's click does the same); Easy AIs fire one at a time, only with no SAM cover, and never at a human.
  A human's ships never fire by themselves: the Cruise button of the bottom bar (next to Rocket and Atom bomb; the ship
  card and the orders bar have it too) enters a target mode; the click fires from the nearest loaded ship in reach.
  Sea-skimming (Defense part 3): on its way only SAM sites within `CRUISE.skimRadius` (15) tiles of the target can
  shoot it (units.ts interceptThreats; `samCoverOnRoute(..., skim)` counts only those for the preview and the AI),
  so a SAM wall on the route no longer stops it, only the SAMs guarding the target. Anti-ship: a click on water
  within `CRUISE.shipPick` (3) tiles of a hostile warship or transport the player can see (fog.unitSeen; hidden
  submarines are not seen) aims at it (units.ts `cruiseShipTarget`; `Unit.chase` = the ship, its aim follows the
  ship). A hit within `shipHit` (2) tiles takes `shipDamage` 1.5 hp off a warship (3 hp; battleships more) or sinks a
  transport with its troops (the ship sink effects and events; veterancy for the firing ship). If peace, a pact or an
  alliance with that owner is in force when it arrives, it falls into the sea and the ship is untouched. The preview brackets
  the ship ("Anti-ship cruise missile: -1.5 hp"). AI: fleets and carriers of the nations it fights score next to the
  buildings (carrier 58, battleship 48, warship 34, destroyer 30, submarine 26, a transport with troops 40), two
  missiles at a warship a hit would not sink, one at a transport; never at a human at Easy.
- **Stealth strike** (Air Mastery; units.ts `launchStealth`, stealth.ts, stealthSight.ts, config `STEALTH` and
  `UNITS.stealthBomber`; Action `stealthStrike {airfield | -1, tile}`, protocol 21): the counter to a SAM wall. A
  nation with Air Mastery sends its one stealth bomber (a flying wing) from an own finished airfield (-1 = the nearest
  with the target in reach) at a target up to `airWingRange` x `STEALTH.reachMul` (1.25: 188 tiles from a level-1
  airfield) away, at bomber speed (`UNITS.stealthBomber.speed` 30, x Jet Engines). 1,200 gold + 100 oil per strike,
  nothing stored at the airfield. One at a time: while it is out or on its way home the button says "Stealth bomber
  in the air"; it recharges `STEALTH.cooldownSeconds` (45 s) from launch (`Player.stealthReady`, hashed: "Recharging
  45 s"). Validated like a bomb: land, not own land, not an ally, no peace time; neutral land is allowed (nothing is
  hit there). SAM sites and fighters (airfield cover, carriers, superiority patrols) engage it only while it is
  revealed to their side (`stealthSight.stealthRevealedTo`: a Defense Tracking Radar lock, `Unit.radarSeen`), then by
  the bomber rule; it has 2 hp, and one shot down means its owner's next one waits `STEALTH.lostCooldownSeconds`
  (180 s) from the loss. On arrival it drops a heavy raid, not a support strike, because its job is the high-value buildings
  behind a SAM wall (a front strike is what ordinary bombers already do well): the income raid of
  `STEALTH.raidBombers` (2) bombers on the nation hit, then `dropBombs` with radius x `STEALTH.radiusMul` (1.8: 9 tiles,
  wider with Strategic Bombing) and `STEALTH.payload` (2) x the building hit chance
  and the troop kills (0.6 x 2: every hostile building in the blast). It is also a SAM hunter (`stealthHuntSams`): first,
  every hostile SAM site in the blast is destroyed whatever the dice and the fighters say, and every other hostile SAM
  site within `STEALTH.silenceRadius` (20) tiles of the impact is knocked out for `STEALTH.silenceSeconds` (20 s,
  `Building.disabledUntil` as a barrage does), which opens the sky for bombers and rockets that follow ('bombing'
  event "The stealth bomber of X opened the sky: 1 SAM site destroyed, 2 silenced for 20 s"). No re-aim and no Night Bombing scatter. Air
  superiority cuts it like any bombing (enemy fighters guarding the target: 40% less, so a 60% chance per building):
  fighters cannot catch what they cannot see, but they make any bomber over a guarded sky drop worse, and it keeps
  one rule for every bomb; it also leaves the defender a real answer (fighters) while SAMs are blind. Flak does not
  exist. Sight (techtree.unitVisibleTo -> stealthSight.stealthShownTo, so the fog of war, the renderer, the incoming
  list and the AI all follow it): its owner and allies always, spectators always; the nation it flies at only from
  `STEALTH.revealSeconds` (2 s) of flight before the bombs fall, when that nation gets the warning (a 'bombing' event
  "A stealth bomber of X is over Y: its bombs fall in 2 s", the alert "Stealth bomber of X over your land: bombs in
  2 s" and the air-raid siren; `Unit.cargo` = 1 from then); hidden again on its way home. Telling the target a few
  seconds early is the fair middle: no warning at all makes a blast from nowhere that a new player cannot read, and
  a long warning would let it react to a strike nothing can stop. The result is a 'bombing' event "Stealth strike by X
  on Y: 3 buildings destroyed, 16000 troops killed". AI (`aiStealth`, every air turn after its recon): a nation with
  Air Mastery at war, its bomber home and recharged `aiGapSeconds` (60 s) ago (about one strike every 105 s at war)
  and `aiReserve` (1) strike price in gold to spare, picks the best known building of a nation it fights within reach
  of one of its airfields that SAM sites it knows of cover (route or target; reloading ones count): one
  (`aiMinCoverKey`) for SAM sites, silos and airfields, `aiMinCover` (2) for the rest (elsewhere bombers and rockets do
  the job; balance round: the old 2 ready shots kept the bomber home, about one strike per holder every 9 minutes): silos, airfields, factories,
  SAMs, arsenals, ports, cities first, +6 for each other building in the blast, +3 per covering shot (up to 8), +30
  for SAMs, silos and airfields within `aiLandingNear` (30) of a landing of its own on the way (+10 for others), x 0.6
  where the target's fighters hold the sky. Easy AIs never send it at a human. A human's bomber flies only when
  ordered: the Stealth button of the bottom bar (any airfield in reach flies; the airfield card has the same button; icon, the
  word, the price, the reason when off) enters a target mode that shows the reach ring, the route, the blast disc, the SAM rings in grey and the preview ("Wrecks about 3 of
  3 buildings of Azuria within 5.8 tiles", "3 SAM sites on the way: they cannot see the stealth bomber").
  Result (AI only, seeds 7001+, 48 medium / 24 World games per difficulty, before -> after): win times unchanged on
  medium (Easy 46.2, Normal 32.9, Hard 29.3, Brutal 26.7 min) and within half a minute on World (Hard 35.5 -> 36.0,
  Brutal 34.8 -> 35.5); Air Mastery owned by 1% (Easy) to 6% (Brutal) of medium nations, the same before and after;
  stealth strikes per game 0 (Easy), 0.2 (Normal), 0.2 (Hard), 0.4 (Brutal) on medium, up to 1.3 on World Brutal,
  about 0.9 buildings destroyed each, none shot down. The human bench (Easy, Normal) is unchanged: the mastery comes
  late (median minute 33) and Easy AIs never aim it at a human.
  New niche (Defense part 3; stealth = the nuke counter + surgical): silo hunter (units.ts `stealthHunt`, after the SAM
  hunter): every hostile Missile Silo in the blast is destroyed with the atom bombs loaded in it (the event counts
  them: floor(ready slots / `ATOM_SILO_SLOTS`) with Nuclear Fission), and every other hostile silo within
  `STEALTH.siloSilenceRadius` 25 tiles is knocked out for `siloSilenceSeconds` 30 s (a knocked-out silo cannot launch:
  "The silo is knocked out: 30 s"). Clean: `dropBombs` makes no fallout and no neutral land, so the land can be taken
  right after. Multi-target: Action `stealthStrike {airfield, tile, tile2?, tile3?}`: up to `multiMax` 3 aim points,
  each within `multiSpread` 25 tiles of every other and in the airfield's reach (`stealthAimsReason`), flown in order
  (`Unit.aims`, hashed) with a blast of `multiRadius` 6 tiles each (x Strategic / Night Bombing), the SAM and silo
  hunt at each, the income raid once. One click is still one strike at one target; "Add target" in the aiming chip
  switches to picking (a click adds a point, a click on one removes it), "Launch" sends; the preview draws the route
  through every point and every blast. AI (`aiStealthCluster`): a pick on a SAM site or silo is split over the SAM
  sites and silos within the spread (nearest first, outside the other blasts); silos of a nation with Nuclear
  Fission score +20. Tracking Radar interplay unchanged (2 hp, 180 s rebuild after a loss).
- **Anti-radar missile** (Defense part 3; an Air special in the Arsenal, tier 3, `antiRadar`, needs Flight;
  src/sim/antiRadar.ts, config `ANTI_RADAR` and `UNITS.antiRadarMissile` 500 gold + 50 oil; protocol 22). A special,
  not a ground-attack upgrade, so every air player (either path) has an answer to deep SAM walls, as the owner asked;
  the fork's tier 3 slots already hold Jet Engines and Strategic Bombing. A SAM site's radar is on for
  `radarOnSeconds` 10 after it fires (`Building.firedAt` / `firedOn`, hashed). Action `antiRadar {airfield | -1, sam}`
  (the airfield card's "Anti-radar strike", then a click on an enemy SAM): a seen hostile SAM site within the
  airfield's air-wing reach x `reachMul` 1 whose radar is on, else "SAM radar is off: wait until it fires"; the
  airfield reloads `cooldownSeconds` 12 (`Building.seadReady`, hashed). It flies at 40 tiles/s, 1 hp, and SAMs shoot it
  like a rocket (same interception place), except the SAM it homes on (`Unit.chase`): a measured loaded level 2 or 3
  SAM always shot a lone missile down while a level 1 SAM never did, so the lock now blinds its own target and only
  neighbouring SAM sites can stop it. A hit: the barrage knock-out, `damage` 0.25 hp and `knockSeconds` 30 off.
  Escort mode (Action `setAntiRadarEscort {on}`, `Player.antiRadarEscort`, off by default, a toggle on airfield
  cards): once a second each hostile SAM that fired at this player's planes or missiles in the last second draws one
  missile from the nearest ready airfield in reach (paid). Aiming shows the reach ring and every seen enemy SAM in it:
  a green ring with "Radar on 7 s" or grey "Radar off". AI (`aiAntiRadar`, from Normal up, before each manual raid):
  with 2+ stored bombers it fires at the radar-on SAM sites it knows that cover the raid target, strongest first,
  keeping 3 missile prices; it buys the special when it is air-minded with 2+ bombers facing 4+ enemy SAM sites. And,
  from Normal up, an AI holder answers like escort mode (updateAntiRadar): each SAM site that just shot at its planes
  or missiles draws one missile while it keeps 3 missile prices, so the next wave meets an open wall (balance round:
  the raid-time check alone fired 0.02 missiles per game, a SAM's radar is on only 10 s after it fires; now about 1 to
  3 per two minutes a holder is at war). Easy AIs never fire them.
  Art: the anti-radar missile is drawn by the missile looks (art/detailed/missiles.ts `drawAntiRadar`).
- **Atom bomb** (Silo, Nuclear Fission): radius 35: destroys buildings, kills 60-90% of the army share in the area,
  turns tiles neutral with fallout within 14. Every AI that sees a nuke drops opinion of the launcher sharply.
- **Interception is deterministic** (`RULES_TEXT.interception` in config is the help text): threats are handled atom
  bombs first, then rockets and cruise missiles, bombers, cargo planes (then by id). Every hostile SAM with a shot loaded
  (`chargesReady`), not knocked out by a barrage and with the threat inside its `samRadius` (60, +10 per level)
  fires once: a sure hit for 1 hp. A level-L SAM holds L shots and reloads one every `SAM_COOLDOWN` (4 s) / L.
  Planes, rockets and cruise missiles have 1 hp, atom bombs 2, so an atom bomb needs two shots. A bomber or cargo plane still flying
  then meets the first ready hostile airfield with fighters in range: shot down, and that airfield needs
  `FIGHTER_COOLDOWN / fighters` seconds to be ready again. Recon planes on their way out come last in the threat order
  and meet only fighters (airfields, carriers, patrols), never SAMs. A stealth bomber (with the bombers in the order)
  meets no SAM ever, and fighters only where it is revealed (stealthSight.ts). No dice anywhere, so players can plan their cover, and
  attackers can plan saturation (more threats than shots) or silence SAMs with a barrage first.

### Strikes: one rule, smart aim, salvos, auto-fire (src/sim/airstrike.ts, config STRIKE)

- **One strike rule.** A manual bomb (`bomb`) and a wing sortie run the same code on arrival (`bomberArrived`). Role
  (`strikeRole`): a finished hostile building (not a fort) within `buildingPick` (3) of the aim makes it a raid;
  else own / allied land within `frontReach` (4) makes it a front strike (`supportStrike`: support zone, defence cut,
  trench flattening, kills x Ground-attack / heavy); else a raid (income cut plus `dropBombs`: buildings, troops,
  Strategic Bombing gold / iron burn). Heavy Bombers drop a wider, bigger load on raids (radius x `heavyRadius`
  1.15, payload x `heavyPayload` 1.25, raid strength x1.7, reach x1.5); Night Bombing, Drop Tanks, carriers and the
  doctrine levers apply to both. Manual bombs now need the airfield's reach (`airWingRange`, the gold rings).
- **Smart aim** (`leadAim`): a front strike aims past the clicked front tile by the push's depth speed (tiles taken
  per second / border length) x flight time x `leadMul` (1.2), at most `leadMax` (14), plus `leadMargin` (2), on the
  foe's land, then the best tile within `leadPick` (3) (dug-in tiles and forts first). Support missions and Air cover
  aim the same way, re-aimed every sortie. **Re-aim on arrival** (`reaim`): an aim no longer hostile takes the
  nearest hostile tile within `reaimRadius` (14) (the old nation first; front strikes `reaimDeeper` 2 past it, a
  strategic sortie a raid building within `raidReaim` 10); none: the bomber flies home with its bombs (no refund,
  the bomber is kept).
- **Strategic missions** pick the most valuable building of the Follow-my-war nation in reach (factories, cities,
  airfields, SAMs on the route), never a wrecked one. **Last result** per airfield (`AirState.results`, hashed;
  arrivals within `resultMergeSeconds` add up; `wingLastResult` for the client): "Last raid: 3 buildings hit in X",
  "Support: hit 2.1k troops ahead of your push", "came back with their bombs". Re-buy losses works on every mission.
- **Salvos** (`bombSalvo`, `missileSalvo`; protocol 14): `bomb` / `launchMissile` take `count` (absent 1, 0 = every
  ready one, at most `maxSalvo` 64) and a site of -1 = every own site; bombers come from every ready airfield in
  reach, nearest first; rockets from every loaded silo. Prices per missile unchanged. `strikePreview` (pure read)
  gives the client the role, aim, radius, how many fly and the expected kills / wrecks / cuts.
- **Rocket auto-fire** (`setAutoFire {silo | -1, on}`, `FollowState.fire` / `fireAll`, hashed): once per
  `fireSeconds` per player, loaded silos with it on fire a rocket at the Follow-my-war nation: forts within
  `fireFortReach` (30) of the main front and SAMs whose cover reaches it first, then cities within `fireCityReach`
  (40); a war overseas (no shared border) aims around the target's coast nearest the war (`warTarget.warAim`); it
  keeps `fireReserve` (2) rocket prices in gold. On by default for every player's silos (`makeGameState` puts the
  humans in `fireAll`; Auto-fire all off stops it, later silos included); atom bombs never fire by themselves. The AI
  does not use it (it fires its silos itself).

## 8. Diplomacy

- Alliances: request -> other side accepts/rejects (AI decides from opinion and threat; tribes accept everything but a
  traitor). In the first 3 game minutes an AI accepts a human only out of opinion (no fear or timid alliances), so
  allying with every nation at once is no free shield.
  Allies cannot attack each other, share intel, may trade. Alliances last `ALLIANCE_DURATION` s. **Renewal**: in
  the last `ALLIANCE_RENEW_WINDOW` (60) s either side may request again; the alliance is extended only when the
  other side accepts (both agree), else it expires.
- Starting an attack on a nation cancels pending alliance requests between the two (event) and makes the victim
  embargo the attacker for `AUTO_EMBARGO_SECONDS` (lifted automatically once the time is up and they no longer fight,
  unless the victim toggled the embargo by hand).
- Breaking an alliance (`breakAlliance`, or attacking an ally after breaking) marks you **traitor** for
  `TRAITOR_DURATION` (45) s: a short, sharp window in which attackers lose x`TRAITOR_DEFENSE` (0.6) against you and
  move faster, and every AI's opinion of you drops (the betrayed side by 50, everyone else by 25).
- AI opinion -100..100 per pair: long shared borders (from the border sets, one slice of the players per second),
  attacks, gifts, betrayal, relative size.
- `gift` gold or troops to a player raises their opinion.
- `embargo` stops trade ships between you and them.
- **Allies that do things** (allies.ts, AI side in ai.ts; numbers `ALLY_*` in config.ts):
  - Actions `requestAllyAttack {ally, target}` and `requestAllyAid {ally}`: allies only, one request per player every
    `ALLY_REQUEST_COOLDOWN` (15) s, one pending request per ally (`state.allyRequests`, expires after 20 s with a
    "no answer" refusal). An AI ally answers on its next decision: yes = it really attacks the target's shared border
    with a share of its spare troops (`ALLY_JOIN_SHARE` x personality `ALLY_WILLINGNESS`) and pledges to keep that
    war going for `ALLY_PLEDGE_SECONDS` (90) (`state.allyPledges`; pledged wars rank first in its war choice), or
    sends troops (gold for merchants or when it has no troops to spare; it keeps half its cap); no = an
    `allyRefused` event with the reason (does not trust you enough, fighting for its own survival, no troops to
    spare, no border with the target, too weak to take it on, allied / on good terms with it, peace time, you have
    enough troops, will not attack that human yet (difficulty protections)). Each yes costs a little goodwill
    (`ALLY_ASK_OPINION_COST`). A human ally only gets an info event.
  - On their own (at most once per `ALLY_HELP_COOLDOWN` (45) s, only for allies they like enough, never while
    fighting for their own survival): AI allies counter-attack a nation attacking their ally when they border it,
    share targets (attack a nation their ally fights when they border it and are clearly strong enough), and send
    troops to an ally that is losing badly (incoming > `ALLY_AID_DANGER` x its home army). They never attack allies.
  - Events `allyJoined` ("Valoria joins your war against Tarsis"), `allyAid` ("Valoria sent you 120k troops"),
    `allyRefused` ("Valoria refused: <reason>"). `allyStatus(state, pid, ally)` = {opinion, atWarWith, willHelp,
    reason, askReadyIn} for the UI. Trade between allies pays x(1 + `ALLY_TRADE_BONUS`) (0.25) to both.
- **Peace deals and non-aggression pacts** (treaty.ts, AI side in ai.ts; numbers `TREATY_*`, `PEACE_*`, `PACT_*`,
  `AI_PEACE_*` / `AI_PACT_*` in config.ts). Not with tribes, allies or teammates, not in team games (the teams are
  fixed sides) or games without diplomacy, not when only 2 nations are left, and nobody makes one with the overtime
  leader. An offer waits `TREATY_OFFER_TIMEOUT` (30) s; a refusal stops the offerer offering that nation again for
  `TREATY_REFUSAL_COOLDOWN` (60) s.
  - Peace deal (`offerPeace {to, theyGive, youGive}`): only between nations with a land attack either way in the
    last `TREATY_FIGHT_WINDOW` (60) s (`state.fights`). Each side pays one term at signing, worked out then: none,
    10% or 30% of its gold, or land: its tiles within 2 (5) tiles of the shared border, nearest first, at most 5%
    (15%) of its land, never its capital; buildings there change hands as in a capture. On signing every attack
    between them ends (troops home), landings on the way turn back on arrival, missiles already flying still fall.
    Then `PEACE_DURATION` (180) s with nothing hostile either way; it can't be broken.
  - Pact (`offerPact {to, seconds}`, 180 or 360 s): only between nations not fighting; renewable in its last 60 s
    (a peace deal may be followed by one the same way). Nothing hostile either way while it runs; trade, gifts and
    embargoes are untouched. `breakPact {with}`: the pact still holds `PACT_BREAK_DELAY` (15) s (the victim is
    warned), then ends; the victim's opinion of the breaker drops 30, everyone else's 15, and the breaker is marked
    a pact breaker for 120 s (AIs refuse it every treaty and alliance). No defence penalty.
  - One choke point: `rules.atPeace` / `peaceReason` also cover treaties ("Peace with Valoria: 1 min 40 s left",
    "Pact with Valoria: 3 min 12 s left"), and every attack, strike, shelling, landing and weapon asks them.
  - UI reads: `canOfferPeace` / `canOfferPact` ({ok} or a plain reason), `previewTerms` (gold, tiles, buildings),
    `activeTreaties`, `treatyOffersOf`. Events `treatyOffer`, `treatyAccepted`, `treatyRefused`,
    `treatyOfferExpired`, `treatyEnded`, `pactBreakWarning`, `pactBroken`.
  - AI: losing a fight (army below 0.35x the foe's, or 20% of its land lost in the last minute) it offers peace,
    paying 10% gold first and border land on a later try. A nation that is not losing never accepts peace. It offers
    a 360 s pact to a neighbour 1.5x stronger that it is not targeting, but never holds more than one pact, never
    pacts with a nation holding 20% of the land or more (or is one), and rests 6 minutes after a pact before a new
    one with the same nation (no renewals); it refuses a pact from its next target. At most one offer per nation
    every 5 minutes, and no new peace offer for 25 minutes after a peace deal with that nation. Warlords may break a
    pact with a much weaker next target (the same 25% roll as betrayal).
- **Coalitions against a runaway leader**: `runawayLeader(state)` = the nation with the most land once it holds
  `COALITION_LAND_SHARE` (20%) and `COALITION_LEAD` (1.4) x the next nation's land (a human too). Nations that border
  it (everyone once it holds `COALITION_ALL_SHARE` 30%) are in the coalition (`inCoalition`): AIs refuse the
  leader's alliance requests and don't renew alliances with it, ally with fellow members and with whoever fights
  the leader (humans included), need x`COALITION_NEED` (0.5) the strength to attack it (no pile-on rule against the
  leader), rank wars on it x`COALITION_FOCUS` (2) and wars on fellow members x`COALITION_OTHER_WARS` (0.5).
  Difficulty protections for humans (grace, war count, force cap) still apply.

Online pause (server, protocol 6): only the host of a private game may pause (`setPause`); the server stops sending
turns so every client freezes in sync and broadcasts `pauseState {paused, by, host}` (spectators too, and to anyone
joining while paused). Public games can't be paused. If the host stays disconnected for 60 s the host role passes to
the next connected player and a paused game resumes on its own; a pause lasts at most 15 minutes.

## 9. Victory

Win by owning `settings.victoryLandShare` (default `VICTORY_LAND_SHARE` 75%; the setup offers 60-90%) of all land
tiles, or by being the last nation (tribes don't count and never win). In a teams game a team wins together: its
members' land added up, or as the last team standing (`state.winner` = its best-scoring member, `state.winnerTeam`
= the team; `victory.humanWon`). Lose when your territory is gone. The game ends when every human is out (single
player: the one human); online, an eliminated player watches while the others play on. **Overtime**: after `OVERTIME_MINUTES` (25) the needed land
share drops by `OVERTIME_DROP_PER_MINUTE` (1%) per full minute, down to `OVERTIME_MIN_SHARE` (50%), so games end
on the map (`victoryShareNow(state)` for the UI). Optional time limit: highest score wins. Score = tiles +
troops/100 + buildings*50. **Continue playing**: after the end, `continueGame` (single player: the human, also
when eliminated; online only the private lobby's host, checked by the server) sets phase back to 'playing' and
`state.continued`: winner, team and stats stay as recorded, and victory, overtime and the time limit no longer end
the game. AI-only games end with a winner in about 20-35 game minutes on medium to huge maps (median 24.5 / 26.5 / 31 min, 4 seeds each, 2026-10)
(`scripts/batch.ts`).

## 10. AI nations and tribes

Personalities change weights: Warlord (attack early, armor heavy), Turtle (forts, artillery, counter-attacks),
Merchant (markets, ports, trade, labs), Admiral (ports, warships, invasions), Balanced.
Difficulty (Easy / Normal / Hard / Brutal, see **Difficulty** below) sets the AI nations' economy, decision speed,
how well they read the matchups and how they treat a human. AIs act via `applyAction` only. Nothing scans the map:
each AI reads its **neighbourhood** (border lengths per neighbour, samples of the tiles on both sides of each
border) built from its border set and cached for a few ticks; owned tiles are sampled in its bounding box, coasts
and deposits come from territory's lists.

Pacing follows the troop curve: every troop above a small personal reserve (`expandReserve`, 8-25% of the cap) goes
into the wilderness while there is any (the flood is cheap; troops are the limit). New wars start once the troops at
home reach a personal trigger share of the cap (`trigger`, 45-65%), sending everything above a reserve (`reserve`,
25-42%), so a nation hovers near the growth peak; careful AIs top a war up toward odds 1.2 (send more, lose less).
Targets: neighbours we outnumber enough (`strengthNeeded` by personality, much more while wilderness is left, less
against traitors, grudges, runaway leaders and when attacked); no pile-on (a nation already attacked by two others is
left alone unless it attacks us); tribes whenever we outnumber them 2:1 (they are food). How hard the AI nations go
after a human depends on the difficulty (below). A boxed-in nation grows
impatient (need falls 10% per idle minute) and one with a nearly full bar attacks its weakest neighbour rather than
sit idle; boxed-in nations also land by sea. They build economy first, then military buildings by personality, keep
an army mix that counters the main foe, research, ally with strong neighbours they fear, use bombers and missiles,
and retreat attacks that bleed without taking land. Every build order goes through `resolveBuildTarget` (the same
rule as a click): economic types prefer upgrading the building they have (fewer, bigger buildings), cities are
upgraded to level 3 before another is founded (unless a front lacks supply), forts and towers upgrade the one that
already covers a spot, and a main front mostly beyond supply gets a fort behind it (forts are supply sources; the
spot farthest from our other sources wins). With artillery they **barrage** forts and SAM sites near the fronts of nations they fight or
are about to attack (SAMs first; with lots of artillery and nothing to silence, the main front itself), and
sometimes (40% of the air turns with a ready airfield) **drop paratroopers** on a capital or city of a nation they
clearly outnumber (careful AIs avoid SAM cover), else about 30 tiles behind the main front toward its capital.
**How AIs fight with warships, tank divisions and bombers** (`src/sim/aiattack.ts` and the AI parts of naval2.ts,
armor2.ts, airwings.ts, ai.ts; checked with the attack probe of `scripts/batch.ts`, `scripts/attackprobe.ts`). AI
land attacks come in waves of about a second some 20 s apart, so "the war is live" (an attack either way within
`NAVY_WAR_MEMORY` s) is what the units key off between waves. At every difficulty: badly damaged AI warships of any job go and mend at a Port
of their sea (`aiNeedsRepair`), and worn-out holding divisions (under 40%) and pressed ones under 60% drive back to
refit at a Factory. From Normal up (`AI_ATTACK_LEVEL`; Easy keeps the old habits):
- warships keep shelling enemy coast next to our own land (aiming them at the main attack's front instead was tried
  and put fewer of them on a front: attacks are too short to steer by); auto ships weigh the odds like a player's, by hp (a damaged ship doesn't take on a whole
  one; the enemy must be a quarter stronger to count); no landing while enemy warships near its start or landing
  tile outnumber ours (`seaContested`);
- a holding division with land of a nation attacking it within 8 tiles strikes back into it when at half strength or
  more: the best line near it first (a cut through the push's flank or across an enemy spearhead's base), else
  straight into the attacker's land when that looks worth it, with the ready divisions near it; turtles only cut.
  The support front counts our own attacks double a defence, and a division more than 60 tiles from the main front
  supports the foe's border tile nearest it (often the only stretch it can reach over its own land); a division on a
  spearhead's thin tip pulls back to a hold tile at once (any difficulty);
- tank divisions keep their front between attack waves: with no attack running the war is still on (`atWar`), so
  they stay on support at the front of the war their fronts are on (`liveFoe`) instead of standing down to hold
  wherever they are (holding away from the front was 69% of their war time); when the war fought hardest has no land front (landings
  only) they support a war fought over land; they strike only through the support mode (the old lone launches into
  the nearest border tile are Easy only) and use the smarter armour of section 7 (cuts, strikes together, off thin
  tips, refit nearby, deeper holds under a push, routes by flood);
- air wings keep their support and strategic missions while the war is live (`aiKeepsFlying`), so a support zone
  is laid between waves for the next one; manual strikes go out as one salvo of every bomber stored at the airfield, skip targets under
  working SAM cover and prefer targets within 30 tiles of the border with their owner;
- each warship type does its job (section 7, "Each warship type's job"): submarines raid trade and landings from
  hiding and dive away from destroyers, destroyers escort landings and sweep for submarines, the nearest free ship
  covers a landing on a nation;
- home waters (`aiHomeDefence`, naval2.ts): enemy surface warships within `AI_HOME_WATERS` (40) tiles of one of our
  finished Ports, on that Port's sea (a ship across land is no threat), are met by our free surface warships on that
  sea within `AI_HOME_RECALL` tiles of them (Normal 480, about a minute of sailing; Hard up the whole sea; never
  carriers), nearest first until their strength (hp x damage against warships) matches the enemy's there, one ship
  more from Hard up. When the ships in recall are weaker than the enemy, none go. The fleet gathers before the fight:
  picked ships further than `NAVY_HUNT_DETECT` sail on 'hold' to a point 140 tiles short of the nearest enemy ship
  (out of reach of its guns and of a 'hold' chase), and the near ones keep their jobs until the picked ships within
  `NAVY_HUNT_DETECT` match the enemy; then they all go 'hunt', each chasing the enemy ship there nearest it (not a
  transport elsewhere on the sea), so ships don't arrive one by one into a stronger fleet. While ships gather, an enemy
  up to 80 tiles from a Port still counts (no flip-flop at the edge of home waters). Ships hunting there keep the job
  through the fight, and 'hunt' or 'auto' ships chasing an enemy warship within 80 tiles of a Port keep chasing. A
  damaged ship at its Port with at least half its hp guards it: it stays on 'auto' at the Port (mending) and chases an
  enemy surface warship within 50 tiles on its sea only when our ships there, it included, match that enemy's
  strength; outnumbered it keeps mending. A Port blockaded by ships it can't see (submarines) gets the nearest free
  destroyer on its sea on 'auto' (its sonar sweep finds them).
  While such a fleet is there the AI keeps up to 1 (Normal) or 3 (Hard up) more warships than its usual fleet
  (`AI_HOME_FLEET_EXTRA`) and, without Navigation, researches it first (`aiHomeIntruders`). New warships are ordered
  where they can't be chased down by a stronger fleet (`aiWarshipPorts`): per Port, the enemy surface warships within
  105 tiles on its sea against our surface ships within 50 tiles of it plus the new one (ships further away can't
  join in time). On the enemy fleet's sea a Port with no enemy that near, else one where we match them; else any such
  Port on another sea; with none, no order. On the enemy's sea a destroyer or battleship rather than a submarine or
  carrier when it can pay for one. Easy keeps the old behaviour (none of this);
- route floods for every division: when an AI drive's quick route search gives up, a flood of its land finds the
  route. At most one flood a tick, on one tick in 5, and the allowed phase moves on every think period (2 s), so every
  division gets its turn (`floodTick`). The old fixed every-fifth-tick gate met only divisions whose id is a multiple of
  5 (they think on a fixed phase of the tick), so on big maps the others waited on a route all war far from the front.
  A drive the flood budget turned away tries again at its next think that may flood, not after the full wait of a
  failed route;
- turtles keep their divisions holding, but while nations attack them up to `AI_GUARD_GROUP` (3) divisions in all
  guard those pushes (`turtleGuard`): ready divisions holding far from every push drive to hold just behind the front
  of the biggest, nearest first, where the push presses them and they cut its spearheads. Divisions already near a
  push or driving to one count as guards and stay; a guard goes back to refit only when worn (under 60% strength);
- with two divisions and every war it fights overseas (no land border with any nation it is at war with, counting the
  recent-war memory, on a landmass with one of its Factories; no Amphibious Tanks) an AI builds no more divisions
  (`aiWarsOverseas`): the gold and oil go to the fleet and the landings.
Air defence: with enemy bombers about and 4+ techs an AI researches Flight and Radar next (`AI_RADAR_VS_AIR`) and
puts SAM sites about `SAM_FRONT_DEPTH` (24) tiles behind its border with the nation that threatens it most, not
stacked under another SAM. From Normal up the patrolling airfield is the one (of those not flying support at the main
front, with 2+ fighters) whose patrol would catch the most enemy bombers, and it patrols where they aim
(`airwings.patrolCentre`, kept while it still covers them) instead of over itself. Airfields flying heavy bombers raid cities (all but the one nearest the main attack) and
fall back to front support when no city is in reach (`AI_HEAVY_RAIDS`, airwings.ts). Manual AI bombs only go to
targets in the airfield's reach; with no raid target in reach, an AI airfield bombs the main front of a nation it
fights instead (a front strike, led ahead of its push). An AI keeps at most
`AI_MAX_AIRFIELDS` (3) airfields: a nation with more than `AIR.massFree` (2) airfields on support / strategic missions
flies each of them `AIR.massCooldown` (+50%) slower per extra one (`massCooldownMul`), so mass airfields no longer
multiply sorties. A sortie sends every bomber stored at the airfield (`airwings.airSortieSize`; the wing size `airWingSize`
(3 + 2 per level above 1, +1 Jet Engines, +1 Air doctrine) is only the stock a refill wing re-buys up to), so a reserve never sits idle. A support mission's strikes leave a support zone of radius `AIR.supportRadius` (11, +2 per airfield
level above 1) for `AIR.supportSeconds` (24) s. Atom bombs: an AI in the
coalition against a runaway leader researches its way to Nuclear Fission first (`NUKE_PATH`) and nukes the leader
it borders or fights; any AI nukes a bordering / attacking nation above max(`NUKE_LEADER_FLOOR`, win share -
`NUKE_LEADER_MARGIN`) of the land, or its main attacker once it has lost half its peak land.

**Difficulty** (`settings.difficulty`, part of the setup so every client simulates the same game). Economy is
config `AI_ECONOMY` (troop growth / income (gold, iron, oil) / troop cap of AI nations; Easy and Normal leave tribes
alone, Hard and Brutal boost every AI player), decision speed `AI_DECISION_SECONDS`, the rest is `DIFFICULTY` in
ai.ts. The human's own economy never changes.

| | Easy | Normal (default) | Hard | Brutal |
|---|---|---|---|---|
| AI growth / income / cap | x0.5 / x0.6 / x0.5 | x0.88 / x0.88 / x1 | x1.075 / x1.15 / x1 | x1.15 / x1.3 / x1.1 |
| decides every | 5 s | 3 s | 2 s | 1.5 s |
| troop shares sent | x0.7 | x0.9 | x1.1 | x1.2 |
| reads matchups, SAMs (`careful`) / joins allies' wars / atom bombs | no / no / no | yes / no / yes | yes | yes |
| warships, divisions and bombers weigh odds, follow the waves of their attacks, skip SAM cover (`AI_ATTACK_LEVEL`) | no (repairs only) | yes | yes | yes |
| human grace (no new war on a human that isn't attacking us) | 15 min | 9 min | 6 min | none |
| human can't collapse or be absorbed when walled in (`HUMAN_GRACE_BY_DIFFICULTY`) | 10 min | 6 min | 3 min | 3 min |
| AI starts keep x the usual spacing from a human start (`humanRoom`) | x2 | x1 | x1 | x1 |
| strength wanted vs a human (`humanNeed`) | x1.6 | x1.4 | x1 | x0.9 |
| AI nations at war with a human at once, first 10 min / later | 1 / 1 | 1 / 2 | 1 / any | any |
| attack on a human at most (x the human's whole army) | 0.75 | 0.8 | 1.2 | no limit |
| pause after attacking a human (x the usual 10-30 s) | x5 | x4 | x2 | x1 |
| counter-attacks a human's attack | no | yes | yes | yes |

A nation counts as at war with a human for `HUMAN_WAR_MEMORY_SECONDS` (90 s) after its last attack on it (attacks
stop and restart), so the limits hold across short raids, landings and barrages; hitting back at a human that
attacks us and topping up a running war are never blocked. The limits apply to land attacks, landings and
barrages; Brutal has none.

Measured with `scripts/humanbench.ts` (a scripted new player: expands into the wilderness and tribes with 25-35%
sends every 4-6 s, hits back at attackers, builds a few cities, farms and forts, no special abilities or
alliances, pokes its weakest neighbour once boxed in), default Classic setup, 12 seeds, 30-minute cap:

| map, difficulty | alive 10 / 20 min | land 10 / 20 min | rank at 20 | first AI attack | died (median min) | AI reached the win share |
|---|---|---|---|---|---|---|
| medium, Easy | 100% / 100% (before: 0% / 0%) | 9% / 9% | 5 of 9 | 15.0 min (5.9) | 0/12 (12/12 at 6.9) | 1/12 |
| medium, Normal | 100% / 100% (0% / 0%) | 4% / 1% | 5 | 9.0 min (4.9) | 2/12 at 21.9 (12/12 at 6.0) | 3/12 |
| medium, Hard | 100% / 75% (before the 2026-10-31 limits: 8% / 0%) | 5% / 0% | 7.5 | 6.7 min | 5/12 at 19.1 (12/12 at 6.8) | 3/12 |
| medium, Brutal | 0% / 0% | - | - | 4.5 min | 12/12 at 4.9 | - |
| World, Easy | 100% / 100% (8% / 0%) | 8% / 8% | 6 | 15.3 min (6.7) | 0/12 (12/12 at 8.2) | 0/12 |
| World, Normal | 100% / 100% (0% / 0%) | 5% / 3% | 5 | 9.3 min (6.2) | 0/12 (12/12 at 7.1) | 1/12 |
| World, Hard | 100% / 100% (25% / 0%) | 4% / 1% | 7 | 6.9 min | 3/12 at 27.4 (12/12 at 7.9) | 0/12 |
| World, Brutal | 0% / 0% | - | - | 5.1 min | 12/12 at 5.9 | - |

2026-11-01 (24 seeds, after the longer grace, Easy spawn room and Easy AI economy x0.5 / x0.6 / x0.5): rank at 20 min
on Easy medium 4, World 5 (before 6.5 / 6; fresh seeds 101-148: 7 / 7 -> 5 / 5), Easy and Normal alive at 20 min
100%, Hard and Brutal unchanged. An idle human (no clicks) is now alive at 12 min on Easy and Normal (before:
absorbed at 3-5 min in 8 of 12 seeds by the AI that walled it in). AI-only Easy games end more slowly (13% with a
winner within 50 min, before 58%).

The scripted player never wins at any difficulty: its 25-35% pokes at a nation take a few hundred tiles (a war
needs millions of troops), so it survives on Easy and Normal but does not conquer. AI-only games still always end
with a winner (`scripts/batch.ts`, medium and World, 8 seeds, median winner minute): Easy 30.8 / 33.9 (before
25.4 / 36.0), Normal 23.5 / 29.2 (21.3 / 33.6), Hard 22.5 / 35.0 (unchanged), Brutal 18.2 / 34.5.

**Tribes** (`Personality 'tribe'`, `isTribe(p)`): `settings.tribeCount` small AI players (negative = the default for
the land actually played, `setup.defaultTribeCount`: by size class small 120, medium 200, large and huge 300,
real-world maps 300, compact maps by their quarter of the land; at most `MAX_TRIBE_COUNT` 600). They are the main
thing to conquer: games have few nations and many tribes. Named
"Tribe of ...", with muted colours. They spawn in the leftover space when the spawn phase ends (radius 4, 40% of
the starting troops), have a third of the cap and half the growth and gold, take neutral land with their spare
troops up to `TRIBE_MAX_TILES` (900), never attack anyone, build and research nothing, and accept every alliance
(except from a traitor).
They decide every 4-8 s (`TRIBE_DECISION_SECONDS`, staggered). They are early food: nations eat them in the first
minutes, and one collapses when hit below `TRIBE_ANNEX_TILES`. A tribe of any size that one nation has walled in
completely (no water or free land around it) is absorbed by that nation (endgame.ts), so encircling tribes pays and
the nations don't fill up with tribe parcels.

**Player counts** (setup defaults, changeable): AI nations 8 in single player (`DEFAULT_SETUP.aiCount`,
`DEFAULT_AI_COUNT`), about 10 nations in all in multiplayer (`MULTIPLAYER_NATIONS`, humans included), at most
`MAX_AI_COUNT` 40. Default setup, AI only (`scripts/batch.ts`, 4 seeds each, 2026-10-30): small 25 min, medium 27,
large 25, the World map 35 (median winner minute); Quick Conquest 20. Nations spawn spread out (spawn score weighs distance to others as much as land
quality) with a start radius by map size (`SPAWN_RADIUS_BY_SIZE` 5 / 6 / 7 / 8) and at least `spawnMinDistance`
(3 x radius + 2) between capitals.

**Fog of war** (section 12): AI nations only aim at tiles they have explored (`fog.knownTile`): coasts of nations
and tribes for landings, strike, raid, barrage, paradrop, nuke and amphibious targets, recon toward a capital (else
one recon radius past a known edge of the foe's land), and hunting warships only chase ships in view. Land fronts,
defence, economy and coalitions are unchanged (they work on the border, which is always in view, and on public land
shares). Every gate is a no-op without the rule, so AI tests and balance runs are not affected.

**Performance budget** (huge map, 50 AIs, 300 tribes, 20 game minutes, Node, `scripts/profile.ts`): tick p50 under
4 ms, p95 under 8 ms, p99 under 15 ms. Periodic per-player work is staggered by a hash of the id; there are no
full-map scans after `createGame`.

## 11. Client

- Main menu: New game (the setup screen, setupScreen.ts) and How to play. The setup screen edits one `GameSetup`:
  presets as chips in the header (Classic, Quick Conquest, Grand War, Island Hopping, Chaos; "Custom" appears when
  the settings match none); left column: the map (Generated / Real world tabs, preview thumbnails drawn from the map
  data by mapThumbs.ts in the background, size for generated maps), AI nations and tribes sliders (tribes Auto = by
  land), difficulty, free for all or teams (2-6); right column: the modifiers in groups Economy, Combat and Rules,
  each with a one-line plain explanation (two columns on wide screens, scrolling with a faded edge on small ones);
  a summary line (map, nations, tribes, active modifiers); name, colour, seed and Start. Remembered in localStorage
  (`borderfall.setup.v2`, read through setup.sanitizeSetup). In the game the active modifiers show as chips under
  the top-right cluster (hud/modChips.ts, tooltips; peace time counts down); disabled buildings, warships, atom
  bombs and the Ally button disappear or say why.
- Trenches and Air cover (src/client/trench.ts, render/trenchFeed.ts): an R8 trench texture fed by
  `drainTrenchChanges` (dirty 64 x 64 blocks; full rebuild on load and rejoin). Dug tiles get a faint earth hatch;
  the edge facing another nation a dark line with short teeth toward the enemy (dashed at level 1, solid 2, double 3,
  heavier 4); far out only level 2+ as a darker border (the 2D fallback draws only that). Tooltip: "Trench 2 of 3:
  attackers lose 30% more and advance 30% slower here ..."; attack hover: "Dug in: +N%" (the front's average level
  after your breach) and, at 2+, "Bring artillery or a barrage first, or land behind the line."; front card: "Air
  cover: N airfields are bombing this line"; a plane glyph on covered troop pills; an Air holder's idle airfield
  reads "Auto cover". Guide tips `trench` (8 own level-2 border tiles, or an attack into a level-2 front) and
  `airCover` (first auto sortie).
- Save and continue, single player only (src/client/save/): a save is the game's settings (with the seed), the
  ordered log of the human's actions as `[tick, action]` (the tick = `state.tick` when dispatch applied it) and a few
  checkpoints `{t, n, h}` = `hashState` after `n` log entries at tick `t`, plus the unit groups (UI only, not
  hashed). main.ts records every dispatched action
  before applying it (a slider drag's army mix changes in one tick collapse to the last one) and writes the save to
  localStorage (`borderfall.save`, one slot) every 30 s, when the page is hidden or closed and when leaving to the
  menu; a finished game removes it (a continued one saves again). The tutorial and online games never save. Loading
  rebuilds the game with createGame and replays the log (save/replay.ts: before each tick, that tick's actions in
  order), comparing each checkpoint on the way, in ~90 ms slices with a progress bar and the time left. Why a replay
  and not a state snapshot: no snapshot serialisation exists (online catch-up also replays turns), GameState has
  typed arrays, maps and caches that would all need writing and reading back in step with every sim change, and a
  replay is only right when the sim is deterministic, which lockstep already requires and tests check. The cost is
  load time: about the game's length times the tick cost (some ms per tick on a medium map), so the start page says
  "Takes about N min to load" for long games. Versioning: each save carries `SAVE_FORMAT` and `clientBuildId()`
  (protocol version + balance data); any other value shows the card as "from an older version" with only Delete.
  Code changes that keep the balance data are caught by the checkpoints: the first different hash stops the load
  with "This save doesn't match this version" (Load anyway plays the rest without checks; Delete). Storage errors are
  caught everywhere; a full storage drops the old save and tries again (and puts it back if that fails too); saves
  over 3 M characters are not written (the player is told once; the last save stays for Continue, and is still
  removed when that game ends). A sim tick that throws while playing (the game pauses, the player can resume) is noted
  in the save (`tickErrors`: `[tick, log entries applied]`; checkpoints after it carry `e` = errors so far): the
  replay calls that tick at the same point, lets it fail the same way and goes on. A save loaded anyway that ends
  earlier in this version continues from the log entries the replay applied, not the whole log. Start page: the saved-game card above Play (map,
  minutes played, land share, saved time ago, Continue, Delete with an inline question); starting a new game asks
  "Replace your saved game?" first.
- Spawn phase (`SPAWN_SECONDS`): click a land tile to place your capital (else random); click again to move it.
  The `startNow` action ends the phase on the next tick once every human has picked (single player: you).
  `state.playStartTick` records the tick the phase ended; `gameSeconds(state)` (state.ts) counts from it and is the
  game time for the clock, the event log, overtime and the time limit.
- Map rendering (renderer.ts, render/*): two stacked canvases. The map itself is one WebGL2 fragment pass
  (shaders.ts) over textures uploaded once per game (terrain id + resource, water depth, mipmapped flat colours) and
  an R32UI owner texture (owner | fallout | capture flash kind and time) kept current from the sim's tile change
  feed (`drainTileChanges`, tiles.ts): changed tiles drip in over the frames of one tick, mark 64 x 64 blocks dirty,
  and only dirty row runs are re-uploaded (a full upload on `overflow` or a new game). Nations are one solid colour
  with the terrain only as soft luminance shading (tribes share one nearly grey wash, `tribeDisplayColor` in
  renderer.ts: a hint of their own hue and a small value step, so saturated colours mean nations; no capital stars;
  labels only from zoom 3.2 on (names.ts `TRIBE_LABEL_ZOOM`), just the army number below zoom 6
  (`TRIBE_NAME_ZOOM`), the full name when hovered), crisp borders where a neighbour has another owner (darker shade;
  yours white; allies light and dashed; traitors red; the hovered nation brighter, pulsing red when it looks easy),
  capture flashes along fronts (your gains yellow, your losses red), fort coverage hatch, fallout, supply / spawn /
  resource overlays. Terrain: one calm colour per type far out, a procedural pattern per type closer in (tree
  dots, hill domes, mountain peaks, sand stipple, swamp flecks, snow dots), soft shores. Without WebGL2 a Canvas2D
  path (map2d.ts) draws flat colours and borders. On top, a Canvas2D overlay: building markers (minimal at every zoom:
  a plate in the building's category colour (economy gold, production orange, defence blue, logistics green,
  advanced purple) with a white silhouette in a frame of the owner's colour, icons.ts marker mode, at least 16 px from
  FAR_ZOOM 1.7 on, the name underneath from zoom 8; farther out only cities and forts as small squares), deposit
  markers (fields, then clusters), units as tinted icon sprites with halo, shadow, wakes and contrails (at least
  16 px), name labels (largest inscribed rectangle on a coarse owner grid, a few players per frame; a label over
  building markers fades to half), your capital ringed in white and, while your land is under about 40 px on screen,
  a pulsing "YOU" locator around it, front troop
  pills (anchored on the latest captures from the change feed), reticles, effects. Minimap from the same feed.
  Spatial grids keyed by `buildingsVersion` cull buildings and deposits. Your own warships can be clicked to move
  them (`Renderer.ownWarshipAt`).
- Controls: left click enemy/neutral = attack with the attack share; left click own tile with a building
  selected = build (the ghost shows exactly what `resolveBuildTarget` will do: "Build here" in green on the snapped
  tile, "Upgrade to level N" in blue on the building it upgrades, or the reason in red; the price sits at the cursor;
  placement.ts / simx.ts); right click or long-press = radial menu (radial.ts: likely action in the centre, the rest on
  a ring, build list as a submenu, paratroopers / barrage / bomb / missiles on enemy land with their disabled reasons;
  Esc or a left click closes it without acting); drag or WASD/arrows = pan; wheel = zoom; Space = pause; 1-9/0/letters
  = building hotkeys; [ and ] = attack share; T research, U army, P diplomacy, J events, L map key, M minimap; Esc =
  cancel or close. In attack mode a badge by the cursor shows the odds in words (`estimateAttack().odds`: "You 2.3x
  stronger", "Even fight", "They are 3x stronger"; army sizes are public, so this needs no intel). Target modes: build, transport, bomb, missile, move warship, paradrop (dashed range ring of each airfield,
  drop disc), barrage (disc in green or red). Bomb and missile aims (client/strikes.ts, hud/salvoPicker.ts,
  salvoPrefs.ts): a Salvo bar (x1 / x3 / x5 / All, "N ready"; right-click a strike button cycles it) remembered per
  kind in localStorage (atom bombs are not remembered and start at x1; a salvo of them asks first); the tooltip shows the role
  ("Front strike: aims N tiles ahead ..." / "Raid"), how many fly from how many sites, and `strikePreview`'s radius
  and expected troops / buildings / cuts; the map marks the led aim and the blast disc. Forces (Y), Missiles:
  Auto-fire per silo and Auto-fire all; airfield rows and drawers show the last result line.
- Unit selection (selection.ts, render/selectionOverlay.ts): click one of your warships or tank divisions to select
  it, Shift+click to add / remove, Shift+drag a box to select all inside, Shift+W every warship, Shift+A every tank
  division, Esc clears; a chip says "3 warships selected". With a selection a click on water sends the warships (one
  `moveWarships`), on your land drives the divisions (`moveTankDivision`), on enemy / neutral land at your border shows
  `spearheadPreview` as a translucent arrow (solid as deep as expected, the first warning at its head) and a second
  click launches it. "Warship" (Forces drawer) enters a click-to-place mode with the reachable water shaded
  (`buildWarship {port, tile}`); "Tank division" (`enterTankDivisionBuildMode`) asks for a click on one of your
  factories. After a game ends, "Continue playing" / "Keep watching" (online only the private game's host) sends
  `continueGame`; a "Victory: <winner>" chip stays in the top-right cluster.
- Unit groups (unitGroups.ts, hud/groupsStrip.ts; client only, no action): the Forces drawer's Groups strip. "New
  group" saves the selected warships / tank divisions as a button "Fleet 1 · 8 ships" (Tanks 1 for divisions only,
  Group 1 when mixed: "3 ships, 2 divisions"). A click selects the group (the button lights while it is the
  selection), a second click renames it in place (Save and Cancel buttons next to the field; a group that became the
  selection without a click on it, such as one just made, needs one click first), the target icon centres the map on the member nearest its middle,
  + adds the selected units, x deletes it with an Undo for a few seconds. All buttons, no hotkeys. Units that are
  sunk, destroyed or captured drop out; a group with none left stays greyed with "0". At most 12 groups of up to
  MAX_GROUP_UNITS units; a unit can be in several. The groups live in UiState.groups (plain JSON, new per game);
  a single-player save stores them (SaveData.groups, optional, read with setUnitGroups after the replay; unit ids
  match because the replay is exact) and a group change alone saves again. Airfields are buildings, not units, so
  they are not in groups.
- Pillar controls (client/pillars.ts, hud/ordersBar.ts, hud/airPanel.ts, hud/pillarAdvice.ts,
  render/pillarOverlay.ts): with warships or tank divisions selected, an orders bar above the advisor line holds the
  stance (Auto / Hunt / Escort / Bombard / Blockade, `setUnitStance`) or mode (Hold / Support front / Refit,
  `setDivisionMode`) buttons with a one-line explanation, veterancy pips and a hull / strength meter. Bombard and
  Blockade are set at once and then take an optional click on an enemy coast / port (the ships sail there with
  `moveWarships`; Esc lets them pick the nearest); Support front waits for a click on the front (target mode
  `pillarPick`). Every finished airfield gets a mission selector (Support / Strategic / Superiority / Idle,
  `setAirMission`, a click for the target; re-buy losses toggle) in its building drawer and in the Forces drawer's Air
  group (header: "All: support" = airfield -1). The Forces drawer's rows show stance / mode / mission and a summary
  line per pillar. The map shows the shore-support range of selected warships, station lines and crosshairs, escort
  links, blockade rings on ports, supported fronts (dotted line + flag), live air-support zones and the superiority
  patrol circle. The spearhead preview hatches the pocket it would encircle (a client copy of armor2's pocket rule)
  and says "Encircles ~N tiles". The advisor suggests a pillar when it fits (coastal front: Bombard; open ground:
  Support front; dug-in front: air support; enemy planes: superiority).
- HUD (hud.ts + hud/*, "war room" style: near-opaque gunmetal panels, thin steel rules, brass for actions and key
  numbers; Barlow Condensed labels, IBM Plex Sans values, Saira Stencil One logo, all bundled in fonts.ts). The
  default screen has only three things: the bottom command bar (troops / cap with growth, trend arrow, a bar with the
  growth-peak marker and the troops out attacking; attack share with -/+ and a slider; gold and its rate, iron / oil /
  science chips once they matter; the build bar with Economy / Military / Defence / Special tabs, pictograms, costs and
  hotkeys, buildings hidden until their tech is close), the top-left standings (top 5 + you, top 3 on screens under 800 px tall; land % and
  public army, collapsible; a click centres and opens the nation card) and the top-right cluster (drawer buttons,
  named on screens 1600 px and wider; clock, pause and speed, sound, help, menu). Together about 7% of a 1920x1080
  and 12% of a 1280x720 screen; above about 1500 px wide the anchored HUD parts grow with the window (CSS `--ui`, up to
  x1.35). The camera glides to your capital (zoom 4.5) when you place your start and when the game starts. The help
  page pauses single player while it is open. Only when needed: toasts (top centre, 4 s;
  alliance requests stay with Accept / Decline), the advisor line above the command bar (`advisor.suggestions()`,
  cycling every 8 s, a button that acts, dismissible, can be switched off) or the guide bar (src/client/guide/: an
  opening of nine steps in a new player's first game, then one-time tips when they become useful; a brass ring and an
  arrow on the button or map tile; Next / Skip / Hide guide; never both lines at once), the spawn bar, the target-mode chip, the map tooltip (terrain with its effect in plain
  words, the resource and what to build on it, owner, relation and army, the building with its level and effect).
  One click away: drawers on the right (Army: mix + auto, what attacks send, active attacks, air and strikes;
  Research with auto; Diplomacy; Events history; Map key: every terrain with swatch and effect, resources, borders
  and marks, buildings (marker, hotkey, effect, the category colours), units, strikes, troop counters; the selected building with upgrade and actions; Menu: sound, advisor,
  guide on/off and Restart guide, minimap, leave), the nation card on the left (Ally / Accept / Break, Gift, Embargo, Attack), the help page.
  Destructive actions ask first (a warning toast with a confirm button: Demolish from the radial menu, Break an
  alliance); an alliance request, a gift and an AI's refusal get a toast.
- Alerts (client/alerts.ts, hud/alerts.ts): the big events about you as cards under the standings (on phones in the
  top-centre column between the mode chip and the toasts, so they never overlap; that column sits under an open
  drawer, the nation card and the bottom bars there), not toasts: a
  nation attacks you, your capital under attack (an attacker holds land within 5 tiles of it, again every 60 s while
  it lasts) or lost, land falling fast (30+ tiles and 8% of your land in 10 s), a port newly blockaded, a ship sunk, a
  tank division overrun or stranded, an atom bomb, rocket, bomber, landing or paratroopers on their way to your land,
  an ally asking for help. `alertFromEvent` reads sim events; `AlertWatch` compares the state between looks (~5 Hz)
  for what has no event (plain fields plus `blockadedPorts`, both safe between ticks; a warship gone without an event
  still counts). `AlertFeed` merges: the same story within 30 s raises a count ("x3"), another story of a kind within
  its gap (4-6 s) joins that card under a summary line, so no kind floods the screen. At most 3 cards, newest on top,
  7-9 s each with a draining hairline (held while the pointer is over them). Click or tap a card: the camera glides to
  the spot (zoom 4.5 or closer) and two rings ping it. The bell in the top-right cluster (red count of entries with
  news) opens the Alerts drawer: the last 20, same click to jump. No hotkey. Hidden for spectators; a catch-up replay
  takes stock again instead of alerting.
- Research panel (T; hud/researchTree.ts hosts it, hud/arsenalPage.ts draws a tab, hud/techRows.ts lays it out): two
  tabs, Tab or 1 / 2 switch while it is open. RESEARCH = every tech where `isArsenalTech` is false, in rows Economy,
  Land, Logistics, Influence; ARSENAL = `ARSENAL_ROWS` (Navy, Armor, Air, Shared; columns Unlock, Path, Path upgrade,
  Special, Mastery, the Mastery header is the "Mastery 1 of 2" counter). Both tabs share one column grid left to
  right by tier; a fork is a split (its branches in two lanes, an OR in the gap before them, a dashed rule between,
  "locks X" flagged on both roots before the pick; hovering one strikes through what it would lock; after the pick
  the other branch is struck, its lines cut). Lines are drawn only inside a row (through the gaps or a rail above
  the cards); a prerequisite in another row or tab shows as "+ Name". A Research card: science and gold, time at the
  current science rate, one-line effect; a click starts it. An Arsenal card (hud/procure.ts): gold + iron / oil, the
  delivery time, the building it needs, Special / Mastery tags; a click buys it, and the tab's header lists each order
  with a countdown bar; the next affordable card is flagged NEXT and the
  other tab gets a dot when something there is affordable. Filter chips show one row. Fits 1280x720 (tighter cards
  under 800 px height). Building panels offer the Arsenal: a Port one button per researched ship of the Navy path
  (TargetMode spawnWarship.variant), an Airfield the bomber type and "Recon flight" (TargetMode recon -> Action
  reconFlight), a Factory the division type (hud/variantOrders.ts).
  Pictograms: buildings and deposits use the map markers' silhouettes (icons.ts MARKER_DATA) as inline SVG in one
  colour (hud/glyph.ts), controls use thin line icons. Sound: audio.ts wired as docs/AUDIO.md describes (unlock on the
  first gesture, `update()` per frame, own build / launch / error sounds, UI clicks, volumes in the menu).
  Game over screen with stats.

## 12. Game setup, modifiers and teams

One options model for single player, the setup screen, the multiplayer lobby and the server (`types.ts` `GameSetup`,
`setup.ts`): `map` (`{ kind: 'generated', type, size }` or `{ kind: 'world', id }`), `aiCount`, `tribeCount` (-1 =
by land), `difficulty`, `mode` (`'ffa' | 'teams'`), `teamCount` (2-6), `timeLimit` (0 or 15/30/60 min in seconds),
`victoryLandShare` (0.6-0.9), `modifiers` and `preset` (a label). `GameSettings` = `GameSetup` + seed, player name and
colour, `humanPlayer`, and for online games `humans` (one `{name, color, team}` seat per player, ids 1..H;
`setup.humanSeats` reads either form, single player being one seat). The lobby's `LobbySettings` is `GameSetup` + `maxPlayers` (src/net/protocol.ts).
`validateSetup` is the strict check (server: unknown fields and bad values are errors), `sanitizeSetup` the lenient
one (saved settings), `mergeSetup` applies a partial patch (modifiers field by field), `applyPreset` /
`matchPreset` / `PRESETS`, `activeModifiers` / `modifierSummary` give plain-word labels. Chaos is rolled when the
preset is picked (the roll is not part of the settings, so every client gets the same values).

`createGame(settings, map?, { teams? })` stays synchronous: a world map is loaded first (`await loadWorldMap(id)`)
and passed in; with the compact modifier the game uses `compactWorldMap` (2 x 2 blocks, half the width and height).
On a world map AI nation k is the map's spawn k (`worldMapSpawns`, spread-out order) with its real name, and starts
at its capital (`state.spawnPoints`, or the nearest valid tile; ignored with random spawn). `state.mapClass` is the
map's size class (generated: its size; world or compact: by land) for the start radius, building spacing and default
tribes.

Modifiers (`types.Modifiers`), enforced in the sim (`rules.ts`; every refusal has a plain reason) and respected by
the AI (it never tries what is off) and the advisor (never suggests it):

| Modifier | Effect in the sim |
|---|---|
| `randomSpawn` | humans are placed on the first tick (`randomSpawnHumans`), `spawn` is refused; fixed world-map capitals are ignored |
| `compactMap` | generated: `MAP_SIZES` x `COMPACT_SCALE` (0.5) per side; world: `compactWorldMap`; tribes by the smaller land |
| `peaceMinutes` 0/2/4/6 | `atPeace(a, b)`: two nations or players (not tribes) can't attack, invade, bomb, shell, drop on, fire at or annex each other; warships hold fire; landings on their coast come home; `peaceReason` says how long is left; events at 1 minute left and at the end |
| `startingGold` | `STARTING_GOLD` normal 600 / high 5 000 / very high 20 000 for every player |
| `goldMultiplier` 0.5-3 | gold income x this (`goldRate`) |
| `troopGrowth` 0.5-2 | positive troop growth x this (`growthRate`) |
| `buildSpeed` | construction and upgrade time x 1 / 1/3 / one tick (`buildSeconds`) |
| `noAlliances` | `requestAlliance` / `answerAlliance` refused (teammates stay allied) |
| `noNukes` | `launchMissile` atom bomb refused (rockets stay) |
| `noAir` | airfields, aircraft and paratroopers refused |
| `noNavy` | `buildWarship` refused (transports and trade ships stay) |
| `noSams` | SAM sites refused |
| `research` | 'allUnlocked': every nation starts with every tech, research refused; 'off': research and every building that needs a tech refused. Labs (science only) are refused in both |
| `fastGame` | gold, iron, oil, science, troop growth and front speed x2, construction in half the time |
| `fogOfWar` | per-player vision (fog.ts, see Fog of war below); AI and auto units only aim at known tiles |
| `seasonEffects` (default on) | spring mud, autumn harvest, winter snow and sea ice (seasons.ts, see Seasons below); off = seasons only change the look |

Teams (`state.teams[playerId]`, 0 = none): from `createGame`'s `opts.teams` (the lobby), else `setup.assignTeams`:
the seats' chosen teams, then everyone else (auto humans, AI nations) to the smallest team, which is round-robin by
id when nobody chose (single player: the human, id 1, on team 1). AI nations fill the teams; tribes have none.
Teammates share a colour family (single player: team 1 keeps the human's colour; online the humans take the first
shades of their team's colour). `sameTeam` makes
`areAllied` true, so every "not an ally" rule applies; `breakAlliance` and `requestAlliance` between teammates are
refused. Victory: section 9.


### Fog of war (src/sim/fog.ts, src/client/fog/fogView.ts, config FOG)

A game rule (`Modifiers.fogOfWar`, off by default; a row in the setup's common rules, a chip in game and in the
lobby). You see only near your land, units and allies; dark land is unexplored, grey land is what you saw last.

**Vision (sim, lockstep).** One grid of `territory.BLOCK` x `BLOCK` (16 x 16) tile blocks. Per player three bitsets
in `GameState.fog`: `own` (what its own sources saw at its last refresh), `now` (blocks in view at the last refresh)
and `seen` (ever in view, explored). A block is in view
when its nearest point is within a source's radius (the rule of `territory.ownsNear`). `updateFog` runs in `tick()`
after `updateArsenal` and before the AI: humans every `FOG.humanTicks` (0.5 s), AI nations every `FOG.aiTicks` (1 s),
staggered by id; tribes have no vision. One full pass at the start of play. Allies and teammates share live vision
(each player's `now` is its own stamp OR'd with every living ally's last own stamp, at most `FOG.aiTicks` old, so a
bloc of k members costs k stamps a cycle, not k x k), and what an ally showed stays explored.
Created by `makeGameState` only with the rule; never by a reader. Hashed (`hashFog`). Integer math only.

| Source | Radius (tiles) |
|---|---|
| own land (every block holding an own tile) | `FOG.landBand` 24 past the block |
| warship / submarine / transport / trade ship | 30 / 18 / 12 / 10 |
| tank division / bomber / fighter / cargo plane / recon plane | 20 / 14 / 18 / 12 / 20 |
| rocket, atom bomb | none |
| finished Watchtower | `watchtowerRadiusOf` x 0.5 (40 at level 1, Radar doubles it) |
| finished Port | `FOG.portSea` 30 (spots landings) |
| recon reveals (recon flights, light-tank screens) | their circle while it lasts |
| aircraft and missiles only | SAM and airfield radar of you and your allies (Early Warning widens it) |

Fog is active only while playing: the whole map shows in the spawn phase (everyone picks a start), and it lifts at
the end and in a continued game. Spectators, a player eliminated in a free-for-all and owners with the console's
`revealIntel` see everything; a player eliminated in a teams game while the team lives sees what the team sees.
Watchtower intel (troop mix), plane and landing warnings, submarine hiding and missile launch events work as before
on top of it (warnings reach farther than vision on purpose).

**What a player sees (client view filter).** `fogView.ts` reads the bits for this seat and keeps what the player
remembers, which is not game state: the tile feed (render/tiles.ts) stops taking owner changes in blocks out of view,
so its mirror is the known map (last owner seen; 0 where never seen); a block that comes into view is caught up
without capture flashes. It also remembers buildings and capitals last seen and the nations met (land, a building,
a unit or a capital in view, an alliance request either way, an event addressed to you) and in sight now.
- Unexplored: terrain only, dark and grey (the shape of the map was public in the spawn phase); no nations, borders,
  buildings, units, deposits, trenches, fallout or effects.
- Explored, out of view: the last owners seen, greyed and darker; remembered buildings greyed without level badge.
- In view: live, as without fog.
The map shader reads a `bw` x `bh` R8 fog texture (one texel per block), decodes the explored and in-view bits of
the 4 nearest blocks and blends them, then smoothsteps each: the edges are soft, and each fade stays inside the
blocks that have the bit (never-seen land is dark right from its edge, so the owners kept for hidden land never show
at full light); a gentle value-noise wobble (up to ~3 tiles) keeps the edges from running straight along the grid. No border line is drawn across the edge of two blocks unless both are in view (owners from different
moments would draw straight fake borders there). The Canvas2D fallback draws the grid scaled with smoothing; the
minimap follows. Nations in sight are exact: any player holding a tile of a block in view (the territory index's
per-block counts), re-checked at least every 5 ticks.

**Leaks closed.** Standings rank every nation by land (land shares are public: victory and coalitions use them) but
show a nation you have not met as "Unknown" with a striped swatch and no army; a met nation's army shows only while it
is in sight, allied or under watchtower or recon intel ("?" otherwise). The nation card opens only for met nations
(a toast says why otherwise); Attack needs a shared border or a capital you have seen. Tooltip: "Unexplored" (terrain
only) or "Last seen: X" with the remembered building and no army or odds; strike previews show the blast but not what
it would hit out of view. Events: the fall of a nation you have not met reads "A nation you have not met has fallen",
other news for everyone (an atom bomb) names such nations "an unknown nation" and on land you never explored has no
map spot (no camera jump, no panned sound);
event and coalition clicks only jump to explored land or known capitals. Enemy units, telegraphs, barrages, effects,
fronts between others, SAM rings, labels' army line, sounds and battle effects only where you see. Incoming
transports, cargo planes and bombers count once seen (rocket and atom bomb launches keep their warning event).

**Auto units obey it like the AI.** Strategic air wings and rocket auto-fire only hit buildings you have seen (their
line says "no targets you have seen in reach. Scout first"); auto recon and hunting warships follow the AI rules.
Manual orders go by what you know: you may attack or land on land you can't see, and strikes (bombs, rockets, atom
bombs, barrages) need enemy land you have seen there (last seen counts). Their previews, the warship Bombard and
Blockade picks and the air mission picks never tell who holds hidden land; a click on land that changed while out of
sight can still fail (the sim decides with the real owner, like an attack).

**Lockstep and honesty.** Every client holds the full state, so a modified client could see through the fog: online
fog is honour based. Spectators and eliminated watchers may pass on what they see. After a reload or a rejoin, the
remembered owners of explored land out of view are those at load time (the memory is client side).

Performance (`npx vite-node scripts/fogbench.ts`: huge map 2600 x 1600, 40 AI nations, 300 tribes, 5 game minutes,
Node on a busy 4-core machine): a full vision pass for every player 8.7 ms (once, at the start of play); the
staggered refresh 0.7-1.1 ms per tick; `hashState` 21.8 ms with the fog bits against 20.7 ms without. A block whose
8 neighbours are all your land marks only itself (its land band is covered by the blocks around it), which keeps big
nations cheap. Teams and alliance blocs (same map, 2 teams or two blocs of 20, 300 ticks in): staggered refresh about
0.4 ms per tick, full pass 4.5 ms (each player's own stamp is made once and OR'd into its allies' views; before that
a bloc of k cost k x k stamps: 4.6 ms per tick, 72 ms full pass). Client: the fog texture and the minimap are rebuilt
only when the view's bits change.

### Seasons (src/sim/seasons.ts, config SEASON)

Spring, Summer, Autumn and Winter, 4 minutes of game time each, on the play clock (ticks since the spawn phase ended;
the spawn phase is the start of spring). Every game starts in spring. Seasons always run and the map shows them; the
game rule Season effects (`Modifiers.seasonEffects`, on by default, in the setup Rules list and the lobby; off shows a
"Seasons look only" chip) decides whether they change the game:

| Season | Effect (Season effects on) |
|---|---|
| Spring | mud: tank divisions x0.75 speed on plains and fertile land; an attack slows by its armor share (all armor x0.75) |
| Summer | none |
| Autumn | harvest: gold income +2% per farm unit (a farm level, twice on Fertile), at most +10% |
| Winter | snow: attacks through snow x0.75 speed (armor x0.6, tank divisions x0.6); sea ice stops ships |

Snow covers tundra in winter and a band from each pole: it grows from 0 to 22% of the map height over the first 60%
of winter, holds, and recedes over the first 40% of spring (melting snow still slows). Mud does not apply on snow.
Sea ice: in winter the water rows within 5% of the map height (at least 2 rows) of the top and bottom edge freeze. A
ship does not sail from open water onto ice: it waits at the ice edge, path kept, and sails on when the ice melts in
spring. A ship already in the ice when it froze may sail on and out (the simplest rule that never traps a ship).

Nothing is stored: the season, snow rows and ice rows are integer functions of the tick, `playStartTick` and the map
height (`seasonAt`, `snowRowsAt`, `iceBand`). `hashState` mixes the rule and `playStartTick`.

AI: the war trigger is x0.92 in summer and the first half of autumn (pushes sooner) and x1.08 in winter (holds and
builds longer, capped below a full bar). In spring and winter, with effects on, new attacks into mud or snow weigh
armor x0.5 in the troop mix, and AI tank divisions do not start support pushes or lone strikes into mud or snow (they
hold and refit); strikes back at an enemy push still go. The advisor mentions mud to a tank-heavy attacker and snow
in winter.

Client: the top bar season chip (`data-test="season-chip"`) shows the season icon, the word and the time left
("Winter: 1 min 20 s left"); a click opens one line (`season-line`) with what the season does, or "Season effects
are off in this game". 30 s before winter (effects on) a toast says "Winter is coming: snow will slow attacks". Day
and night are look only (`client/dayNight.ts`: `dayPhase(tick)`, a 2 minute day with 90 s of light, soft dawn and
dusk, 30 s of night); the sim never reads them. Pure helpers for the art: `seasonAt`, `seasonAtTick`,
`snowLineRows`, `isSnowTile`, `iceBand`, `isIcedTile`.

Map look (client only, `render/seasonView.ts`, the art lab's approved colours in `art/detailed/seasons.ts`): the map
shader draws the ground in each season's ramps (fresh spring with mud patches, straw summer, orange, red and gold
autumn crowns and golden fields, grey-brown winter); each season keeps its look for 60% of its time, then blends into
the next. Snow follows the sim's snow rows behind a soft, wandering, dithered edge, the tundra whitens in winter and
the polar sea freezes over the ice rows (both fade in and out over 5 s). Day and night: by night the ground, sea and
the world art (buildings, rails, trains, units) are about 28% darker with a cool blue tint, warm at dawn and dusk;
borders, nation bands, names, labels, troop pills, fronts and the HUD keep their day colours. Night lights: small
warm pixels on cities (more for bigger ones), ports, factories, forts, trains and ships; blasts glow, brighter at
night. Settings, Display: "Day and night" (on by default; Always day keeps it noon). Seasons always show.

## 13. Doctrines

A doctrine is a mid-game specialisation (`src/sim/doctrines.ts`, numbers in config `DOCTRINE_*`). Principles agreed
with the owner, so doctrines never make play linear:

- **Bonus only.** Every unit, building and strike stays open to everyone. A doctrine raises a few levers of one style
  (`DOCTRINE_LEVERS`, the full bonus as a fraction: +12% to +30%, mostly 25%) and forbids nothing.
- **Chosen mid-game.** Doctrines unlock `DOCTRINE_UNLOCK_SECONDS` (5:00) of game time after the start of play, so the
  choice answers the map, the neighbours and the economy (`recommendDoctrines` names the 3 that fit, with a plain
  reason). Tribes never get one.
- **Switchable.** The first choice is free and works at once. A switch costs `doctrineSwitchCost` gold (at least
  `DOCTRINE_SWITCH_GOLD`, or `DOCTRINE_SWITCH_INCOME_SECONDS` of gold income when that is more: about a quarter of a
  typical 10-minute gold stock), gives no doctrine bonus for `DOCTRINE_ADAPT_SECONDS` (45 s), and two choices are at
  least `DOCTRINE_SWITCH_COOLDOWN` (120 s) apart.
- **Grows.** Levels 1 / 2 / 3 at 0 / 6 / 14 minutes of holding the same doctrine (`DOCTRINE_LEVEL_SECONDS`; a switch
  starts again at level 1). Level 1 gives `DOCTRINE_LEVEL_STRENGTH[1]` (60%) of each lever, level 2 all of it, level 3
  adds one small signature perk (`DOCTRINE_PERKS`).

Every doctrine timer counts game time and runs twice as fast in a fast game (`rules.progressRate`, like construction
and research): the unlock is at 2:30 there.

| Doctrine | Levers (full bonus) | Level 3 perk |
| --- | --- | --- |
| Blitz | fronts cross undug plains and desert tiles +10% faster; armor conversion -10% gold and iron | armor ignores 30% of its terrain attack penalty |
| Fortress | the defence a fort adds +25%; forts -25% gold and iron; home troops lost when a tile falls -20%; borders dig 2x faster, one level deeper, 5 tiles deep | forts build and upgrade 4x faster, repair shell damage 3x faster |
| Siege | artillery attack +25% on dug-in or fortified tiles only; artillery's extra siege bonus +25%; barrage reload -25% | barrage disc +1 tile; forts and SAMs silenced 1.5x longer |
| Merchant | gold income +8%; trade gold received +25%; each market level +15% (the +80% limit stays) | +1.5% gold per own trade ship at sea (up to 10) |
| Naval | warships -35% price, +20% speed; transports +35% speed and +1 hp (twice as hard to sink); trade gold received +40% | warships repair at sea (0.05 hp/s); coastal shelling and trench flattening x1.5 |
| Air | Air cover (idle airfields bomb dug-in or stalled fronts by themselves); support zones flatten trenches 2x faster; bombers, fighters and paradrop planes -35% price; fighter and paradrop cooldowns -40%; paradrop range +25% | bombers survive one extra hit (SAM shot or fighters) |
| Expansion | losses attacking tribes and wilderness -30%; troop growth +30% while small (full under 6% of the land, none from 15%) | a tribe you eliminate pays 15 s of your gold income + 0.2 gold per tile it held at its peak |

Code contract:

- State: `Player.doctrine` `{ id, level, chosenTick, adaptUntilTick, lastSwitchTick }` (hashed). Changed only by the
  action `{ type: 'chooseDoctrine', doctrine }` (refusals: "Doctrines unlock at 5:00", "You can change doctrine
  again in 1:23", "Not enough gold (N)", "X is already your doctrine", "Tribes have no doctrines") and by
  `updateDoctrines` (levels), which runs first in each playing tick.
- Lookups the systems use: `doctrineLever(state, pid, lever)` (the bonus fraction now: 0 without that doctrine or
  while adapting), `doctrineMore` / `doctrineLess` (1 + / 1 - it), `doctrinePerk(state, pid, id)` (level 3 active).
  Hooks: `combat.ts` (artillery attack, siege bonus, open-ground front speed, wilderness / tribe losses, defender
  losses, armor terrain), `buildings.ts` (fort strength, price, build time, repair), `economy.ts` (gold, markets,
  trade routes, armor conversion price, small-nation growth), `barrage.ts` (`barrageCooldown(p, state)`,
  `barrageRadius`, `barrageDisableSeconds`; `Barrage.radius` is fixed when fired), `units.ts` (`unitCost`, warship
  and transport speed, transport hp, warship repair, shelling, trade gold, `paradropRange(b, state)`, airfield
  cooldowns, bomber hp), `state.ts` (the tribe bounty). Helpers that predate doctrines take `state` as an optional
  last argument (`convertCost`, `barrageCooldown`, `paradropRange`): without it they give the base value.
- Status for the UI: `doctrineUnlocked`, `doctrineActive`, `doctrineLevel`, `doctrineSwitchCost`,
  `doctrineCooldownLeft`, `doctrineAdaptLeft`, `doctrineNextLevelIn`, `doctrineUnlockSeconds`, `recommendDoctrines`
  (no RNG: safe to call from the client). Events: `doctrineUnlocked` (to the humans), `doctrineChosen` (to the
  chooser; as news to humans who border it, are allied or have watchtower intel), `doctrineLevelUp` (to the holder).
- AI (`ai.ts` `doctrine`): picks within 40 s of the unlock by `doctrineAdvice` (the same situation scores the UI
  shows; a dug-in enemy line raises Siege (+0.15 x its mean level, up to 0.4) and Air (+0.3 x, up to 0.5)) x a
  personality taste (`DOCTRINE_TASTE`, damped to 1 + 0.55 x (v - 1) within 0.8-1.25) x difficulty noise
  (`doctrineNoise`; Easy also picks at random `doctrineRandom` of the time). It reviews once a minute and switches only after holding a doctrine 8 minutes, when
  another one scores `DOCTRINE_SWITCH_MARGIN` (1.8, +0.25 per level it would lose) times better and it has twice the
  price in gold (a new sea war raises Naval, enemy forts raise Siege, a bigger neighbour raises Fortress). It leans
  into the held doctrine: build priorities (`DOCTRINE_BUILD`), army mix (`DOCTRINE_MIX`), a few more warships
  (Naval) and an extra airfield (Air).
- Balance: `scripts/batch.ts --doctrines ai|random|off` reports the doctrine each nation held longest, switches,
  and win share against pick share per doctrine. `random` gives every nation a random doctrine at the unlock (a fair
  strength test without personality bias: the batch also keeps them from switching), `off` keeps every bonus off
  (baseline). Besides wins it prints each doctrine's mean land share and survival at the end (more signal than
  wins in a few dozen games).

## 14. Owner console (src/sim/admin.ts)

A hidden console for the owner. One code everywhere, the relay server's `ADMIN_CODE` env var; no code or hash of it
is in the repository. Single player: the client sends the typed code to the server's `POST /api/admin-check`. Online:
the relay server checks `adminAuth {code}` against its `ADMIN_CODE` env var (constant time, 5 wrong tries per address per
hour, unset = off) and relays `admin` actions only from authenticated sessions (server/admin.ts). Every op is an
Action `{ type: 'admin', op, player?, other?, tile?, amount?, key?, flag?, troops? }` applied through applyAction on
every client (lockstep holds); `ADMIN_OPS` lists the fields each op needs. Ops: resources (set / add), troops (set /
add / fill to cap), research (unlock all, unlock / remove one, finish current), buildings (finish all, place any at
any level, delete, set level), units (warships at a port, aircraft at an airfield, reload a silo / SAM, spawn a
warship or a tank division), territory (paint / neutralize a disc, move a capital), diplomacy (force / break an
alliance, make an AI declare war, set opinion), AI (passive toward a player, freeze all, difficulty), player (god
mode, doctrine and level, eliminate, revive with troops), game (peace time, reveal intel). No op sends an event
naming the console. State: `state.admin` (aiPassive, godMode, aiFrozen, revealIntel), hashed.
Client (src/client/admin.ts, adminConsole.ts): no visible entry; "|" opens a bare "terminal line", the right code +
Enter opens the Command console (target picker or a click on a nation, tabs per area, map picks and a paint brush
through the `adminTile` target mode), a wrong code just clears the line. The unlock lasts for the browser session
(sessionStorage). Speed x8 / x16 and the debug overlay (fps, ms per tick, AI attacks) are client-only.
Online the console also has Games (every room on the server, Watch as a spectator, People with Message, Mute and
Remove), Announce (a banner for one game or every screen, a message for one player) and Effects (a ring with a label
on a tile, a countdown, confetti, fireworks, a screen shake, and screen pranks). These are server messages, not actions: they never touch
the game state (src/client/broadcast.ts shows them; docs/MULTIPLAYER.md has the messages).
Time and size rules: every owner effect ends by itself. Banner 6 s by default, 15 s at most (ANNOUNCE_SECONDS), a new
one replaces the old; a message for one player 5 s (NOTICE_SECONDS); countdown 3 to 15 s; each prank 2 to 10 s
(PRANK_SECONDS). The server refuses longer ones and the client clamps again. Banner text about twice the HUD text
(30 px; 21 px under 640 px wide or 500 px tall, so a phone held sideways too), at most 60% of the screen wide (90% on
phones) and 40% tall, never a takeover;
only the slip takes clicks. Screen pranks (PRANK_KINDS, values of `spectacle`, for a game, every screen or one
member): flip (upside down or mirrored), earthquake (wobble), disco (hue-shifted palette), ducks (unit glyphs as
rubber ducks, missiles excepted), fakeBomb (countdown at the capital ending in confetti and "Gotcha!"), fogPuff (a
CSS cloud), chase (the camera follows one of the player's units, then returns; a pan or zoom ends it). They live in
src/client/fx/prankView.ts (a warp of the map canvases, a hue, a ducks flag) read by renderer.ts, unitGlyphs.ts and
input.ts; nothing reaches the sim, the lockstep or the hash. Input during a flip or wobble: the pointer is mapped
back through the CSS transform (mapPointer), so clicks land on the tile the player sees; during the half-second turns
in and out map input is ignored (the map is mid-turn and a mirror passes through zero width), and a press held
while the map turns is let go (prankView.turns / mapSide). DOM markers over the map (unit card, alert ping, guide
ring) go through mapShown / mapPointOnPage so they follow the warp. With
prefers-reduced-motion: no flip, wobble or chase (skipped), disco holds one palette, the cloud only fades, ducks and
the pretend bomb show as usual with a tenth of the confetti. Frame cost: one 2D overlay canvas that runs only while
something moves, a CSS transform on the map canvases, a palette re-upload when the disco hue moves 6 degrees
(on the 2D fallback a CSS hue-rotate instead), and one path per owner for the ducks. A watching owner's
console actions come as player 0; the sim then needs an explicit nation for every op. Mute and Remove hold per room
for the member's clientId and for the address it joined from: a new clientId from that address (a private window)
starts muted or is refused; members already in the room from the same address are not touched, and the owner never is.

Chat (online lobbies and games, src/client/chat/, server/chat.ts) is not part of the game either: server messages,
no actions, no hashes. Channels All, Team (running teams games, with an optional map mark) and Spectators; quick-chat
buttons; a click on a name hides that player for the browser session; "Chat off" hides everything. The server cleans
the text (control and invisible characters out, piles of combining marks cut, 160 characters), masks listed words and
rate limits it: 5 messages per 10 s per clientId and 20 per address in each room, both kept for the room's life, so
leaving and joining again resets nothing. Player names go through the same cleaning, so an invisible character can't
make a second name look like the first. Clients render chat with textContent only. After a send by mouse or touch
the caret returns to the message box; key presses in it never reach the game (key releases do, so a held pan key
stops).
