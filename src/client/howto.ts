// The "How to play" page (title screen and in-game help): a quick start on top, everything else in collapsible
// sections that are closed by default, plus a search box that opens the sections holding a match.
// Numbers come from the sim config, so the text follows balance changes.
import { MASTERY_CAP, MASTERY_PILLARS, isArsenalTech } from '../sim/arsenal';
import {
  ARSENAL_PRICES,
  ANTI_RADAR,
  COUNTER,
  BASE_SCIENCE,
  SCIENCE_PER_LAB,
  ATOM_RADIUS,
  BARRAGE_DISABLE_SECONDS,
  BARRAGE_MIN_ARTILLERY,
  BARRAGE_RANGE,
  BEACHHEAD_SUPPLY_SECONDS,
  SUPPLY_LINES,
  SEASON,
  BOMBER_RADIUS,
  BUILDINGS,
  BUILDING_ORDER,
  COALITION_LAND_SHARE,
  DOCTRINES,
  DOCTRINE_ADAPT_SECONDS,
  DOCTRINE_LEVEL_SECONDS,
  DOCTRINE_SWITCH_COOLDOWN,
  DOCTRINE_UNLOCK_SECONDS,
  ENDGAME_SMALL_TILES,
  HEARTLAND_DEFENSE,
  HUMAN_GRACE_SECONDS,
  HUMAN_GRACE_BY_DIFFICULTY,
  LAST_STAND_MAX,
  LAST_STAND_START,
  MATCHUP,
  OVERTIME_DROP_PER_MINUTE,
  OVERTIME_MINUTES,
  OVERTIME_MIN_SHARE,
  PARADROP_RANGE,
  RETREAT_LOSS,
  ROCKET_RADIUS,
  CRUISE,
  STEALTH,
  SAM_COOLDOWN,
  TANK_ARTILLERY_SUPPORT,
  TANK_FALLBACK_LOSS,
  TANK_FALLBACK_MIN_SHARE,
  TANK_FALLBACK_RADIUS,
  TANK_LAUNCH_REACH,
  TANK_SPEARHEAD_MAX_DEPTH,
  BLITZ,
  BLITZ_NAME,
  TRENCH,
  TANK_SPEARHEAD_SPEED,
  TANK_MOBILITY,
  TANK_SPEARHEAD_WIDTH,
  NAVY_SUPPORT_RANGE,
  WARSHIP_RANGE,
  TECHS,
  TECH_ORDER,
  TERRAIN,
  TRAITOR_DEFENSE,
  TRAITOR_DURATION,
  TRIBE_ANNEX_TILES,
  UNITS,
  ALLIANCE_DURATION,
  PACT_BREAK_DELAY,
  PACT_LENGTHS,
  PEACE_DURATION,
  TREATY_OFFER_TIMEOUT,
  ALLY_TRADE_BONUS,
  AUTO_EMBARGO_SECONDS,
  VICTORY_LAND_SHARE,
  AIR,
  DEFENSE,
} from '../sim/config';
import type { BuildingType, DoctrineId, TerrainId } from '../sim/types';
import { forceLimit } from './allies';
import { el } from './dom';
import { UNIT_TEXT } from './forces';
import { SHELL_RANGE_TILES } from './reach';
import { worldGlyph } from './hud/glyph';
import { pixelGlyph, pixelIcon, pixelStrike, type IconCat } from './hud/pixelIcons';
import { BUILDING_SHORT, RESOURCE_TEXT, TERRAIN_GLYPH, terrainEffect } from './hud/text';
import { iconDataUrl, type IconId } from './icons';
import { STRIKE_ORDER, STRIKES, type StrikeId } from './strikes';

const TROOP_LABEL = { infantry: 'Infantry', armor: 'Armor', artillery: 'Artillery' } as const;
const n = (v: number): string => v.toLocaleString('en-US');
const pct = (v: number): number => Math.round(v * 100);
const min = (seconds: number): number => Math.round(seconds / 60);

/** One line per strike: what it needs first and what it does. */
const STRIKE_HELP: Record<StrikeId, string> = {
  barrage: `Needs an Arsenal and ${n(BARRAGE_MIN_ARTILLERY)} artillery. Shells enemy land up to ${BARRAGE_RANGE} tiles from your border: kills troops, silences forts and SAM sites for ${BARRAGE_DISABLE_SECONDS} s.`,
  bomb: `Needs Flight, an Airfield and a bomber. Wrecks buildings and kills troops within ${BOMBER_RADIUS} tiles, as far as the airfield reaches (the blue rings). Works exactly like a mission sortie: Heavy Bombers, Ground-attack planes, Strategic Bombing, Night Bombing and Drop Tanks all count. Near your front it bombs ahead of your push; over a building it raids it.`,
  paradrop: `Needs Flight and an Airfield. Drops infantry up to ${PARADROP_RANGE} tiles away; they attack from where they land.`,
  rocket: `Needs Rocketry and a Missile Silo. Hits anywhere: destroys enemy buildings within ${ROCKET_RADIUS} tiles. Your silos fire them by themselves at the nation you fight (auto-fire, on unless you switch it off).`,
  atomBomb: `Needs Nuclear Fission and a Missile Silo. Wipes out everything within ${ATOM_RADIUS} tiles, yours too; every nation turns on you.`,
};

/** True when every word of the query appears in the text (case-insensitive); an empty query matches everything. */
export function matchesQuery(text: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const t = text.toLowerCase();
  return words.every((w) => t.includes(w));
}

interface Row {
  icon?: string;
  /** the icon's colour family (pixel icons take their category's muted hue, never the accent) */
  cat?: IconCat;
  title: string;
  text: string;
  /** a second, dimmer line (e.g. the counter) */
  note?: string;
}

function pic(id: IconId, px = 18): string {
  try {
    return `<img src="${iconDataUrl(id, px)}" width="${px}" height="${px}" alt="">`;
  } catch {
    return '';
  }
}

/** The page. Call once per place it is shown; each call builds its own DOM and search state. */
export function howToPlayContent(): HTMLElement {
  const root = el('div', 'howto');

  // ---------------------------------------------------------------- builders
  const item = (row: Row): HTMLLIElement => {
    const li = el('li', 'hw-item');
    if (row.icon !== undefined) {
      const ic = el('span', row.cat ? `hw-ico pi-c pi-${row.cat}` : 'hw-ico');
      ic.innerHTML = row.icon;
      li.append(ic);
    }
    const t = el('span', 'hw-t');
    t.append(el('b', '', row.title));
    const d = el('span', 'hw-d', row.text);
    if (row.note) d.append(el('span', 'hw-note', row.note));
    li.append(t, d);
    return li;
  };
  const list = (rows: Row[], withIcons = false): HTMLUListElement => {
    const ul = el('ul', withIcons ? 'hw-list hw-icons' : 'hw-list');
    for (const r of rows) ul.append(item(r));
    return ul;
  };
  /** A titled block inside a section; hidden by the search when none of its items match. */
  const group = (title: string, body: HTMLElement): HTMLElement => {
    const g = el('div', 'hw-grp');
    if (title) g.append(el('h4', 'hw-sub', title));
    g.append(body);
    return g;
  };
  const section = (title: string, hint: string, groups: HTMLElement[]): HTMLDetailsElement => {
    const d = el('details', 'hw-sec');
    const s = el('summary');
    s.append(el('span', 'hw-h', title), el('span', 'hw-hint', hint));
    const body = el('div', 'hw-body');
    body.append(...groups);
    d.append(s, body);
    return d;
  };
  const table = (head: string[], rows: { cells: (string | HTMLElement)[]; cls?: string[] }[], cls = ''): HTMLTableElement => {
    const t = el('table', `tbl ${cls}`.trim());
    const h = el('tr');
    for (const c of head) h.append(el('th', '', c));
    const th = el('thead');
    th.append(h);
    const tb = el('tbody');
    for (const r of rows) {
      const tr = el('tr', 'hw-item');
      r.cells.forEach((c, i) => {
        const td = el('td', r.cls?.[i] ?? '');
        td.append(c);
        tr.append(td);
      });
      tb.append(tr);
    }
    t.append(th, tb);
    return t;
  };

  // ---------------------------------------------------------------- search
  const find = el('div', 'hw-find');
  const input = el('input');
  input.type = 'search';
  input.placeholder = 'Search the guide: fort, ally, tank ...';
  input.setAttribute('aria-label', 'Search the guide');
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.dataset.test = 'howto-search';
  const count = el('span', 'hw-count');
  count.setAttribute('aria-live', 'polite');
  find.append(input, count);

  // ---------------------------------------------------------------- quick start
  const quickRows: Row[] = [
    { icon: pixelIcon('expand', 16), cat: 'armor', title: 'Expand', text: 'Click empty land next to yours. Click an enemy border to attack it.' },
    { icon: pixelIcon('army', 16), cat: 'armor', title: 'Attack %', text: 'Bottom bar, the Attack slider with its minus and plus: the share of your troops each click sends. Click again to send more.' },
    { icon: pixelGlyph('city', 18), cat: 'econ', title: 'Cities', text: 'More troops and gold. Farms add troops, Markets add gold.' },
    { icon: pixelIcon('build', 16), cat: 'econ', title: 'Build', text: 'Build in the bottom bar opens the build menu: pick a building, click your land.' },
    { icon: pixelIcon('science', 16), cat: 'science', title: 'Research', text: 'Science builds up by itself. Auto picks techs; choose your own in Research (top bar).' },
    { icon: pixelIcon('doctrine', 16), cat: 'science', title: 'Doctrines', text: `At ${min(DOCTRINE_UNLOCK_SECONDS)}:00 pick a play style in Doctrine (top bar): Blitz, Fortress, Siege ...` },
    { icon: pixelStrike('rocket', 18) || pixelIcon('rocket', 16), cat: 'strike', title: 'Strikes', text: 'A strike button lights up in the bottom bar when ready: click it, then click the target.' },
    { icon: pixelIcon('diplomacy', 16), title: 'Allies', text: 'Click a nation in the standings, then Ally. Allies cannot attack each other.' },
    { icon: pixelIcon('bell', 16), title: 'Alerts', text: 'Big news about you shows on the left: attacks, your capital in danger, lost ships and tanks, bombs on their way. Click one to see the spot. The bell (top right) lists the last 20.' },
    { icon: pixelIcon('help', 16), title: 'Tutorials', text: 'Title screen, Tutorials: a 5-minute basics game, then short lessons on the navy, air, armor, defense, diplomacy, supply and seasons.' },
    { icon: pixelIcon('play', 16), title: 'Saving', text: 'Single-player games save by themselves as you play. Close the page any time, then press Continue on the title screen (your groups come back too). One game is kept: a new game replaces it.' },
    { icon: pixelIcon('events', 16), title: 'Guide', text: 'In games, a small bar above the command bar walks you through the start and explains new things once. Menu, Help: Guide on / off, Restart guide.' },
  ];
  const quick = el('section', 'hw-quick');
  quick.append(
    el('h3', 'hw-qh', 'Quick start'),
    el('p', 'hw-goal', `Win with ${pct(VICTORY_LAND_SHARE)}% of the land or as the last nation standing. First click a land tile to place your capital.`),
    list(quickRows, true),
  );
  quick.querySelector('ul')?.classList.add('hw-qlist');

  // ---------------------------------------------------------------- combat and terrain
  const attackRows: Row[] = [
    { title: 'Target', text: 'A click picks who you hit (nation, tribe or wilderness), not a point: the whole shared border advances. Click again to add troops.' },
    { title: 'Odds', text: `Send more than the defender has at home to lose fewer troops per tile. Past ${forceLimit()}:1 extra troops add little; the odds badge says when.` },
    { title: 'Front lines', text: 'Borders at war get a bright line with arrows into the land being taken: brass on your fronts, pale on others\'. Hover one for its speed.' },
    { title: 'Hit back', text: 'Attacking a nation that attacks you cancels its attack troop for troop.' },
    { title: 'Retreat', text: `Costs ${pct(RETREAT_LOSS)}% of the troops (nothing in the wilderness).` },
    { title: 'Across water', text: `A transport leaves from your nearest coast. A landing is supplied for ${BEACHHEAD_SUPPLY_SECONDS} s.` },
    { title: 'Regrowth', text: 'Troops regrow fastest near the brass marker on the troop bar (about 40% of the cap). A full bar barely grows: keep spending.' },
    { title: 'Heartland', text: `Land around a nation's capital (its heartland) defends up to x${1 + HEARTLAND_DEFENSE} better, most at the capital itself.` },
    { title: 'Trenches', text: `Borders between nations dig in over time (a dark zig-zag line). Artillery, barrages, planes and warships flatten trenches, and landings go around them. Each level, up to ${TRENCH.baseMaxLevel} (+1 with Fortress, +1 with Trench Warfare), costs attackers ${pct(TRENCH.step)}% more and slows them ${pct(TRENCH.slow)}%; land that changes hands starts undug. Tribes and coasts never dig.` },
    { title: 'Last stand', text: `A nation ${LAST_STAND_START}x or more smaller than its attacker defends up to x${1 + LAST_STAND_MAX}.` },
    { title: 'Supply', text: 'Fronts far from your capital, cities and forts fight weaker (Map key: Supply shows it). Forts also protect the hatched land.' },
    { title: 'Supply lines', text: `Rails link your capital, cities, factories, ports and forts over your own land; ports link islands by convoy. A fort no route reaches from your capital supplies nothing (a landing only when its convoy lane is cut). Bombs, missiles and shells on a hub stop routes through it for ${SUPPLY_LINES.repairSeconds} s (${SUPPLY_LINES.repairSecondsLogistics} s with Logistics, ${SUPPLY_LINES.repairAirDefenseCut} s less under a SAM or flak). Two routes keep a front supplied.` },
    { title: 'Reading supply on the map', text: `Zoom in to see the rails (a thin line at normal zoom). Trains run toward the front and convoys sail the dotted sea lanes between ports: they show the supply is flowing. A hub with smoke, a red cross and a "Repair ${SUPPLY_LINES.repairSeconds} s" timer is damaged, so no route passes it. Grey shimmer and "Supply cut" mark a front whose forts have no route to their capital. When you aim a bomb, missile or shell at an enemy hub, the target card says "Cuts supply to 2 forts". A second route (another fort that links in elsewhere) keeps the front supplied if one hub falls: the advisor tells you when yours hangs on one hub.` },
    { title: 'Seasons', text: `Spring, Summer, Autumn and Winter last ${SEASON.seconds / 60} minutes each; the chip in the top bar shows the season and the time left (click it for what it does). With the game rule Season effects on: spring mud slows tanks on plains and farmland, autumn harvest adds up to ${Math.round(SEASON.harvestMax * 100)}% gold from farms, and in winter snow spreads from the poles and slows attacks (tanks more), and sea ice near the top and bottom edges stops ships until spring. Summer has no effect. With it off, seasons only change the look.` },
    { title: 'Tribes', text: 'Small grey peoples with an army number. They never attack, accept any alliance (not from a traitor) and are cheap land early.' },
    { title: 'Collapse', text: `A nation under ${ENDGAME_SMALL_TILES} tiles (a tribe: ${TRIBE_ANNEX_TILES}) falls when hit; you get ${min(HUMAN_GRACE_SECONDS)} min (${min(HUMAN_GRACE_BY_DIFFICULTY.normal ?? HUMAN_GRACE_SECONDS)} on Normal, ${min(HUMAN_GRACE_BY_DIFFICULTY.easy ?? HUMAN_GRACE_SECONDS)} on Easy) to grow first. Pockets walled in by one nation are annexed.` },
    { title: 'Overtime', text: `After ${OVERTIME_MINUTES} min the land share needed to win drops ${pct(OVERTIME_DROP_PER_MINUTE)}% a minute, down to ${pct(OVERTIME_MIN_SHARE)}%.` },
    { title: 'Fog of war', text: 'A game rule you turn on in the setup. You see near your land, ships, tanks, planes and Watchtowers, and what your allies see. Dark land is unexplored; grey land shows what you saw last. Recon planes and Watchtowers see farther. AI nations play by the same fog.' },
    { title: 'Map effects', text: 'Short flashes when land or a city changes hands, a ship sinks or a bomb lands. Turn them off in Menu, Map effects.' },
    { title: 'Summary', text: 'At the end: land over time, the key moments and each nation\'s numbers. After playing on, click the Victory chip to see it again.' },
  ];
  const troopOrder = ['infantry', 'armor', 'artillery'] as const;
  const matchup = table(
    ['Attacker', ...troopOrder.map((d) => `vs ${TROOP_LABEL[d]}`)],
    troopOrder.map((a) => ({
      cells: [TROOP_LABEL[a], ...troopOrder.map((d) => `x${MATCHUP[a][d].toFixed(1)}`)],
      cls: ['b', ...troopOrder.map((d) => (MATCHUP[a][d] > 1.05 ? 'good' : MATCHUP[a][d] < 0.95 ? 'bad' : ''))],
    })),
  );
  const troopRows: Row[] = [
    { title: 'Infantry', text: 'Grows by itself. Best in forest, hills and mountains.' },
    { title: 'Armor', text: 'Made at Factories. Fast and strong on open ground, poor in rough terrain, burns oil.' },
    { title: 'Artillery', text: 'Made at Arsenals. Breaks forts; fragile alone.' },
    { title: 'Mix', text: 'Auto (default) counters your neighbours; set it yourself in Army. Army sizes are public; the mix shows only near your Watchtowers or for allies.' },
  ];
  const terrainRows: Row[] = ([2, 3, 4, 5, 6, 7, 8] as TerrainId[]).map((id) => ({
    icon: worldGlyph(TERRAIN_GLYPH[id], 18),
    title: TERRAIN[id].name,
    text: terrainEffect(id) + '.',
  }));
  const resourceRows: Row[] = ([[1, 'iron'], [2, 'oil'], [3, 'fertile']] as const).map(([k, id]) => ({
    icon: worldGlyph(id, 18),
    title: RESOURCE_TEXT[k].name,
    text: RESOURCE_TEXT[k].use,
  }));
  const combat = section('Combat and terrain', 'attacks, troop types, terrain', [
    group('Attacks and the end of a game', list(attackRows)),
    group('Troop types', (() => {
      const w = el('div');
      w.append(list(troopRows), matchup);
      return w;
    })()),
    group('Terrain', list(terrainRows, true)),
    group('Resources', list(resourceRows, true)),
  ]);

  // ---------------------------------------------------------------- buildings
  const buildRows: Row[] = [
    { title: 'Place', text: 'Pick a building (hotkey or build bar), click your land. It snaps to the nearest free spot; near one of the same kind it upgrades. Cursor preview: green builds, blue upgrades, red says why not.' },
    { title: 'Build x3 / x5', text: 'Levels x3 or x5 (bottom bar or build menu): one click queues that many levels (a City goes straight to level 5). Only what you can pay is queued; the building card cancels for a refund.' },
    { title: 'Upgrade many', text: 'Upgrade many in the build menu, then drag a box over your buildings (finger or mouse): they are selected (chips filter by type). Click Upgrade x1 / x3 / x5: every one gets more levels, cheapest first, as far as your money goes. The X on the bar clears it.' },
    { title: 'Quick bar', text: 'Six buildings you use most sit by the Build button. Pin on a card in the build menu keeps one there.' },
    { title: 'Spend', text: 'Button next to your gold. Mercenaries: troops now for gold (the price rises with each hire). War bonds: gold now for stronger attacks for a while.' },
  ];
  const buildingRows: Row[] = BUILDING_ORDER.map((b: BuildingType) => {
    const info = BUILDINGS[b];
    return {
      icon: worldGlyph(b, 18),
      title: info.name,
      key: info.hotkey || undefined,
      text: BUILDING_SHORT[b] + (info.tech ? `. Needs ${TECHS[info.tech].name}` : '') + '.',
    };
  });
  const buildings = section('Buildings', 'placing, upgrading, every building', [
    group('Placing and spending', list(buildRows)),
    group('All buildings (locked ones appear once their tech is close)', list(buildingRows, true)),
  ]);

  // ---------------------------------------------------------------- research and doctrines
  const resTechs = TECH_ORDER.filter((t) => !isArsenalTech(t));
  const tiers = Math.max(...resTechs.map((t) => TECHS[t].tier));
  const secs = Object.values(ARSENAL_PRICES.tiers).map((x) => x.seconds);
  const researchRows: Row[] = [
    { title: 'Science', text: `Builds up by ${BASE_SCIENCE} a second, +${SCIENCE_PER_LAB} per Research Lab level. ${resTechs.length} techs in ${tiers} tiers, one at a time; each also costs gold. The first tiers go quickly; Nuclear Fission and the last tier take most of a game.` },
    { title: 'Auto', text: 'The next useful tech starts by itself. Choosing one by hand turns Auto off.' },
    { title: 'OR pairs', text: 'Some techs come in pairs marked OR (Stock Exchange or Free Trade, Blitz Tactics or Trench Warfare ...). Taking one locks the other for good.' },
    { title: 'Switching', text: 'Clicking another tech while one is in progress asks for a second click: the current one loses its progress and gold.' },
  ];
  const arsenalRows: Row[] = [
    { title: 'Arsenal tab', text: 'The second tab of the Research panel: one row each for Navy, Armor, Air, Defense and Shared.' },
    { title: 'Buying', text: `Not researched: bought with gold plus iron (armor) or oil and some iron (navy, air), and delivered ${Math.min(...secs)}-${Math.max(...secs)} s later. Several can be on order at once; the header shows each with a countdown.` },
    { title: 'Prices', text: `By column: ${[1, 2, 3, 4].map((k) => `${['unlock', 'path', 'upgrade or special', 'mastery'][k - 1]} ${n(ARSENAL_PRICES.tiers[k].gold)} gold + ${n(ARSENAL_PRICES.tiers[k].resource)} iron / oil`).join('; ')}. The three unlocks (Navigation, Mechanization, Flight) and the two Defense paths take iron only.` },
    { title: 'Buildings', text: 'Navy items need a Port, armor items a Factory, air items an Airfield, Defense items a finished Fort. Flight itself unlocks the Airfield, so it needs none.' },
    { title: 'Paths', text: 'Each pillar forks (OR): Destroyers + Battleships or Submarines + Carriers; Light or Heavy tanks; Ground-attack planes or Heavy bombers; Flak Guns or Tank Traps. One path per game.' },
    { title: 'Defense', text: `Needs Fortification. Flak Guns: your finished Forts (${DEFENSE.flakFortRadius} tiles) and Cities (${DEFENSE.flakCityRadius} tiles) fire flak at enemy bombers, ground-attack and cargo planes flying through: their bombs do up to ${Math.round((1 - DEFENSE.flakEffectFloor) * 100)}% less, and badly hit planes turn home. Tank Traps: your land around your Forts, up to ${DEFENSE.trapBelt} tiles past their reach, slows enemy tank spearheads to ${Math.round((1 - (1 - DEFENSE.trapHeadSpeed) * DEFENSE.trapPlain) * 100)}% (${Math.round(DEFENSE.trapHeadSpeed * 100)}% on dug-in land) and costs them troops; Siege Tanks drive through. Upgrades: Tracking Radar (after Flak Guns, needs Radar): an enemy stealth bomber that stays ${DEFENSE.radarLockSeconds} s inside half your SAM sites' reach is spotted, and SAMs and fighters can shoot at it (it takes 2 hits; a lost one takes ${Math.round(STEALTH.lostCooldownSeconds / 60)} minutes to replace). Coastal Batteries (after Tank Traps): your Ports and Forts within ${DEFENSE.batteryCoast} tiles of the coast fire every ${DEFENSE.batteryFireSeconds} s at an enemy warship at war with you, up to ${DEFENSE.batteryRange} tiles out, and enemy transports sailing through that range lose troops on the way (up to ${Math.round(DEFENSE.batteryTransportMaxLoss * 100)}%); battleships outrange them and warships can shell them silent.` },
    { title: 'Defense Mastery', text: `After Tracking Radar or Coastal Batteries (counts toward the ${MASTERY_CAP} of ${MASTERY_PILLARS} masteries). Counteroffensive: every troop an enemy attack or tank spearhead loses on land your Forts cover fills a meter (Counter chip at the top, and on each Fort card); one that runs dry there fills it more. Full: click Counter in the bottom bar (or Counteroffensive on a Fort card): ${Math.round(COUNTER.troopShare * 100)}% of your troops at home and your idle tank divisions near a Fort push at that attacker from the Fort nearest to them, ${Math.round((COUNTER.speedMul - 1) * 100)}% faster and losing ${Math.round((1 - COUNTER.lossMul) * 100)}% fewer troops for ${COUNTER.seconds} s. Hardened shelters: an atom bomb does ${Math.round(COUNTER.shelterMul * 100)}% of its troop losses on land your working Forts cover; buildings there lose half their health and are knocked out for ${COUNTER.shelterKnockSeconds} s instead of being wiped out, and the land stays yours. The atom aiming preview shades sheltered land blue.` },
    { title: 'Anti-radar missiles', text: `An Air special in the Arsenal. On an airfield card, Anti-radar strike, then click an enemy SAM site you have seen: it can lock only while that SAM's radar is on (it fired in the last ${ANTI_RADAR.radarOnSeconds} s; green ring), otherwise it says "SAM radar is off: wait until it fires". A hit knocks the SAM out for ${ANTI_RADAR.knockSeconds} s. Other SAM sites can shoot the missile down like any missile; the SAM it aims at cannot. ${n(UNITS.antiRadarMissile.gold)} gold and ${UNITS.antiRadarMissile.oil} oil each; the airfield reloads in ${ANTI_RADAR.cooldownSeconds} s. Escort (off by default, on the airfield card): every SAM that just shot at your planes gets one missile from your nearest ready airfield.` },
    { title: 'Specials', text: 'New behaviour, not stats: Naval Mines, Amphibious Tanks, Drop Tanks, Night Bombing, Early Warning. Any path can take them.' },
    { title: 'Shared', text: 'Mechanized Infantry holds what spearheads take; Recon Planes reveal armies, doctrines and buildings (order it at an Airfield).' },
    { title: 'Mastery', text: `The last card of a row and the biggest purchase. At most ${MASTERY_CAP} of the ${MASTERY_PILLARS} pillars' masteries per game (an order counts): the header counts "Mastery 1 of ${MASTERY_CAP}".` },
  ];
  const doctrineRows: Row[] = [
    { title: 'Unlock', text: `At ${min(DOCTRINE_UNLOCK_SECONDS)}:00 (half that in a fast game) pick one. It only adds a bonus: every unit, building and strike stays open. The picker marks the three that suit your land and neighbours.` },
    { title: 'Levels', text: `Level 2 after ${min(DOCTRINE_LEVEL_SECONDS[1])} min, level 3 (a small extra perk) after ${min(DOCTRINE_LEVEL_SECONDS[2])} min with the same doctrine.` },
    { title: 'Switching', text: `The first choice is free. A switch costs gold, leaves you ${DOCTRINE_ADAPT_SECONDS} s with none, restarts at level 1, then has a ${min(DOCTRINE_SWITCH_COOLDOWN)} min cooldown.` },
    { title: 'Air cover', text: 'Air doctrine: airfields set to Idle bomb the trenches in front of your attacks by themselves, for free.' },
    { title: 'Scouting', text: "A neighbour's doctrine shows on its card once you share a border, have a Watchtower near it or are allied. Counter it." },
  ];
  const doctrineList: Row[] = (Object.keys(DOCTRINES) as DoctrineId[]).map((id) => ({
    icon: pixelIcon(DOCTRINES[id].icon, 16),
    cat: 'science',
    title: DOCTRINES[id].name,
    text: DOCTRINES[id].short,
  }));
  const research = section('Research and doctrines', 'techs, OR pairs, Arsenal paths, mastery, play styles', [
    group('Research', list(researchRows)),
    group('Arsenal: navy, armor and air paths', list(arsenalRows)),
    group('Doctrines', list(doctrineRows)),
    group('The doctrines', list(doctrineList, true)),
  ]);

  // ---------------------------------------------------------------- special units and strikes
  const strikeRows: Row[] = STRIKE_ORDER.map((id) => ({ icon: pic(STRIKES[id].icon), title: STRIKES[id].name, text: STRIKE_HELP[id], key: STRIKES[id].key }));
  const strikeHow: Row[] = [
    { title: 'Fire', text: 'A ready strike shows at the right end of the bottom bar (a ring while it reloads). Click it, then click the target. Cancel at the top stops. Forces says how to unlock the locked ones.' },
    { title: 'Salvos', text: 'Bombs, rockets and atom bombs fire x1, x3, x5 or All per click: pick it in the bar at the top while aiming. Bombers come from every airfield in reach, rockets from every loaded silo; the preview says how many fly and what they will hit. Bombs and rockets remember the size; atom bombs start at x1 and a salvo of them asks first. With x3 or more, the Area button next to the sizes lets you mark a circle on the map: tap its centre, then tap its edge (or drag out from the centre); dragging anywhere else still moves the map, and the salvo spreads over the best enemy targets inside it: check the dots, then press Confirm.' },
    { title: 'Smart aim', text: 'Bombers aimed at a front aim ahead of your attack, where the front will be when they arrive. If you have taken the spot by then, they bomb the nearest enemy land along that front instead, or fly home with their bombs.' },
    { title: 'Rocket auto-fire', text: 'Forces, Missiles: Auto-fire on a silo, or Auto-fire all for every silo (later ones too). Loaded rockets fly by themselves at the nation you fight: forts and SAM sites near your front first, then cities near it, keeping some gold in reserve. On by default; switch it off on a silo or for all silos in Forces. Atom bombs never fire by themselves.' },
    { title: 'Stealth strike', text: `With Air Mastery your nearest airfield sends your stealth bomber: click Stealth in the bottom bar, then an enemy target (an airfield card has the same button). SAM sites cannot see it, so it reaches targets behind a SAM wall; it wrecks every building and every SAM site where it bombs, silences SAM sites within ${STEALTH.silenceRadius} tiles for ${STEALTH.silenceSeconds} s so bombers and rockets get through, kills troops and cuts their income. One flies at a time; ${n(UNITS.stealthBomber.gold)} gold and ${UNITS.stealthBomber.oil} oil each, then it recharges for ${STEALTH.cooldownSeconds} s (${Math.round(STEALTH.lostCooldownSeconds / 60)} minutes if it was shot down). An enemy Tracking Radar can spot it (green rings when you aim). The target sees it ${STEALTH.revealSeconds} s before the bombs fall. Fighters guarding the sky there cut its bombs like any bombing. Silo hunter: Missile Silos in the blast are destroyed with any atom bombs loaded in them, and other silos within ${STEALTH.siloSilenceRadius} tiles cannot launch for ${STEALTH.siloSilenceSeconds} s. Clean: no fallout and no neutral land, so you can take the land right after. Multi-target: click Add target at the top while aiming, click up to ${STEALTH.multiMax} targets within ${STEALTH.multiSpread} tiles of each other (each blast ${STEALTH.multiRadius} tiles), then Launch; one plain click is still one big strike.` },
    { title: 'Cruise missiles', text: `With Naval Mastery, each warship, destroyer, battleship and submarine carries one (carriers do not). Click Cruise in the bottom bar, then enemy land up to ${CRUISE.reach} tiles from the ship: it wrecks buildings within ${CRUISE.radius} tiles and kills troops (a rocket's blast is ${ROCKET_RADIUS}). ${n(UNITS.cruiseMissile.gold)} gold and ${UNITS.cruiseMissile.oil} oil each; the ship reloads in ${CRUISE.reloadSeconds} s. A submarine that fires is seen by every enemy for ${CRUISE.subRevealSeconds} s, so they can shoot back. Sea-skimming: on the way only SAM sites within ${CRUISE.skimRadius} tiles of the target can shoot one down. Anti-ship: click near an enemy warship or transport you can see; the missile homes on it, takes ${CRUISE.shipDamage} hp off a warship (3 hp, more for battleships) and sinks a transport. Your ships never fire them by themselves.` },
  ];
  const unitRows: Row[] = (['warship', 'transport', 'bomber', 'fighter', 'transportPlane'] as const).map((id) => ({
    icon: pic(UNIT_TEXT[id].icon),
    title: UNIT_TEXT[id].name,
    text: UNIT_TEXT[id].what,
    note: `Counter: ${UNIT_TEXT[id].counter}`,
  }));
  const unitHow: Row[] = [
    { title: 'Buy', text: 'Warships, bombers and fighters are in the Military group of the build menu (or at a Port / Airfield). Forces lists everything you own with its orders.' },
    { title: 'Place a warship', text: `Click any water of a sea one of your Ports touches, however far out: off the enemy coast works too. Selected ships show their rings: guns (${WARSHIP_RANGE} tiles), shelling (${SHELL_RANGE_TILES}) and shore support (${NAVY_SUPPORT_RANGE}); battleships shell twice as far.` },
    { title: 'Ships at war', text: 'Auto ships leave their post: they sail to your war target\'s coast anywhere on their sea, sink ships and shell, and go home only to repair. Hunt ships search the whole sea for enemy ships.' },
    { title: 'Each ship its job', text: 'On Auto, submarines hunt trade ships and landings and blockade ports from out of sight; they leave fleets and destroyers alone and dive away when found. Destroyers escort your landings, sweep a blockaded port of yours for submarines and, against a nation with submarines, guard your trade ships. The nearest free ship covers each landing of yours.' },
    { title: 'Orders', text: 'Click your warship (or Select in Forces), then click water to move it. All in Forces selects every warship, a double-click every one on screen; zoomed out, close ships show as one fleet marker with a count (click it for the fleet). The Forces drawer gives all of them one order. Hover any unit to see what it is doing; enemy units heading for you get a red ring.' },
    { title: 'Follow my war', text: 'Your tanks, airfields, warships and silos fight by themselves: they go after the nation you attack, or the one attacking you. Each card says what it does now ("Auto: ..."). A map click fixes a target; Follow my war switches back.' },
    { title: 'Air missions', text: 'New airfields start on Support (or the mission you last set for all airfields). An airfield on Support bombs ahead of your attack, or the nearest enemy front it can reach, and keeps pace with the front; on Strategic it raids the most valuable targets of the nation you fight (factories, cities, airfields, SAM sites in the way), never ones already destroyed. Each airfield shows its last result ("Last raid: 3 buildings hit"). Re-buy losses replaces lost bombers on every mission, Air cover too.' },
    { title: 'Air superiority', text: `Fighters guard the sky around their Airfield (the dotted ring when you select it), over a Superiority patrol and near a carrier. Where you have at least ${AIR.superiorityMinFighters} fighters and more than the enemy has there, enemy bombs do ${pct(AIR.superiorityBombCut)}% less: fewer troops killed, fewer buildings hit, a smaller cut to your defence and income. Fighters also shoot down enemy recon planes on their way, and a plane shot down reveals nothing. Your bombers face the same over enemy fighters: patrol over your front to take the sky back.` },
    { title: 'Group orders', text: 'With 2 or more warships, airfields or tank divisions, Forces shows one order bar per type: one click orders them all. Units on another order show as "set by hand"; Reset to all brings them back. All in Forces or a double-click selects the whole group.' },
    { title: 'Your groups', text: 'Select some warships or tank divisions, open Forces and click New group: a button like "Fleet 1 · 8 ships" appears. Click it to select them again, the target icon to find them on the map. Click a selected group again to rename it (Save or Cancel); + adds the units you have selected, x deletes the group (Undo brings it back). Lost units drop out.' },
  ];
  const tank = UNITS.tankDivision;
  const tankRows: Row[] = [
    { title: 'Build', text: `Military group, needs Mechanization and a Factory (one per Factory level). Costs ${n(tank.gold)} gold, ${tank.iron} iron, ${tank.oil} oil and takes armor from your pool.` },
    { title: 'Move', text: `Select tank divisions like warships (click, or All in Forces), then click your land: they drive there fast over your own land (${Math.round(tank.speed)} tiles/s, Railways x${TANK_MOBILITY.railways}). Hovering shows the route and when they arrive.` },
    { title: 'Spearhead', text: `Click enemy land up to ${TANK_LAUNCH_REACH} tiles past your border, with no water on the way (Amphibious Tanks cross narrow water), then click again to launch: the tanks drive to the nearest own tile, then make a ${TANK_SPEARHEAD_WIDTH}-tile-wide breakthrough up to ${TANK_SPEARHEAD_MAX_DEPTH} tiles deep at ${TANK_SPEARHEAD_SPEED} tiles/s on plains. Fast on plains and desert, slow in forest, hills and swamp.` },
    { title: 'Support front', text: 'New tank divisions start on Support front: they ride to your current war\'s main front by themselves and spearhead into its weak spots whenever they are ready. Hold keeps them where they are.' },
    { title: BLITZ_NAME, text: `With Armor Mastery: click ${BLITZ_NAME} in the bottom bar (a selected division's orders bar has it too) and click enemy land near your border. It pops smoke and surges at ${BLITZ.speedMul} times the speed, ${BLITZ.width} tiles wide and up to ${Math.round(TANK_SPEARHEAD_MAX_DEPTH * BLITZ.depthMul)} tiles deep, with fewer losses, and the land it takes can't be taken back for ${BLITZ.holdSeconds} s. Costs ${BLITZ.oil} oil and needs ${Math.round(BLITZ.minShare * 100)}% strength; then it recharges for ${BLITZ.cooldownSeconds} s.` },
    { title: 'Stalls at', text: `Mountains and forts, unless ${pct(TANK_ARTILLERY_SUPPORT)}% of the division is artillery (then slowly, at high loss).` },
    { title: 'Overrun', text: `A division that is not attacking and loses the ground under it falls back to your land within ${TANK_FALLBACK_RADIUS} tiles (${pct(TANK_FALLBACK_LOSS)}% of its troops lost) if it still has ${pct(TANK_FALLBACK_MIN_SHARE)}% of a full division, else it is overrun and its troops go home.` },
  ];
  const counterTable = table(
    ['Threat', 'Stopped by'],
    [
      ['Bomber, cargo plane', 'SAM sites; fighters at an Airfield. Fighters also cut enemy bombing (air superiority)'],
      ['Recon plane', 'Fighters (airfields, carriers, patrols); SAM sites let it pass'],
      ['Rocket', 'SAM sites (one hit)'],
      ['Cruise missile', 'SAM sites (one hit)'],
      ['Stealth bomber', 'Not SAM sites: they cannot see it. Fighters guarding the sky cut its bombs'],
      ['Atom bomb', 'SAM sites (two hits)'],
      ['Artillery shells', 'Nothing: only range limits them'],
      ['Warship, transport', 'Enemy warships (destroyers for submarines); cruise missiles; naval mines; Coastal Batteries'],
      ['Attacks on land', 'Forts slow them; artillery and barrages break forts'],
      ['Tank spearhead', 'Mountains and forts; bombers; armor-heavy defence'],
    ].map((r) => ({ cells: r })),
    'keys-tbl',
  );
  const samRows: Row[] = [
    { title: 'SAM sites', text: `Never miss. A level-L SAM holds L shots and reloads one every ${SAM_COOLDOWN} s divided by L. Send more threats than it can load, or silence it with a barrage first.` },
  ];
  const special = section('Special units and strikes', 'strikes, warships, planes, tank divisions, counters', [
    group('Strikes', (() => {
      const w = el('div');
      w.append(list(strikeHow), list(strikeRows, true));
      return w;
    })()),
    group('Warships and aircraft', (() => {
      const w = el('div');
      w.append(list(unitHow), list(unitRows, true));
      return w;
    })()),
    group('Tank divisions', list(tankRows)),
    group('Counters', (() => {
      const w = el('div');
      w.append(counterTable, list(samRows));
      return w;
    })()),
  ]);

  // ---------------------------------------------------------------- diplomacy and allies
  const dipRows: Row[] = [
    { title: 'Actions', text: "Ally, Gift and Embargo are on a nation's card (click it in the standings) and in the radial menu." },
    { title: 'Alliances', text: `Last ${min(ALLIANCE_DURATION)} min; both sides can renew in the last minute. Allies cannot attack each other, and trade pays allies ${pct(ALLY_TRADE_BONUS)}% more.` },
    { title: 'Peace and pacts', text: `While you fight a nation, its card has Peace: ${min(PEACE_DURATION)} min with no attacks either way, optionally paid in gold or border land, and it cannot be broken. When you are not fighting, Pact asks for ${PACT_LENGTHS.map((x) => min(x)).join(' or ')} min without attacks; breaking it early gives the other side ${PACT_BREAK_DELAY} s of warning and makes everyone trust you less. They have ${TREATY_OFFER_TIMEOUT} s to answer. Treaties are listed in Diplomacy, and a dashed line marks the border when you zoom in.` },
    { title: 'Traitor', text: `Breaking an alliance makes you a traitor for ${TRAITOR_DURATION} s: defence x${TRAITOR_DEFENSE} and everyone trusts you less.` },
    { title: 'Attacked', text: `The attacker loses trade with you for ${min(AUTO_EMBARGO_SECONDS)} min and pending alliance requests between you are cancelled.` },
    { title: 'Ask allies', text: 'The line under an ally\'s name says whether it will help or is busy. "Ask to attack..." names an enemy, "Ask for troops" asks for some. The answer comes as a toast; an ally asking you shows as an alert.' },
    { title: 'Fund an ally', text: 'Spend > fund: send gold; for a while it fights harder against your enemies and joins your wars more readily.' },
    { title: 'Coalitions', text: `When one nation holds ${pct(COALITION_LAND_SHARE)}% of the land and is well ahead, the others team up against it. A toast says so.` },
    { title: 'Teams', text: 'In a teams game, teammates are allied all game and win together.' },
    { title: 'Symbols', text: 'Crown: biggest nation. Handshake: ally. Envelope: alliance request. Broken shield: traitor.' },
  ];
  const diplomacy = section('Diplomacy and allies', 'alliances, traitors, asking for help', [group('', list(dipRows))]);

  // ---------------------------------------------------------------- multiplayer
  const mpRows: Row[] = [
    { title: 'Public games', text: 'Multiplayer on the title screen lists them (Free for all, Teams, Special with random modifiers). Join one: it starts when its countdown ends and AI nations fill the free places.' },
    { title: 'Private lobby', text: 'Create private lobby: the single-player setup plus a seat count. Share the 6-character code or invite link; friends press Join. The host changes settings, kicks and presses Start.' },
    { title: 'Host pause', text: 'Only the host of a private game can pause (Pause in the top bar). Guests see the button disabled; public games never pause.' },
    { title: 'Speed', text: 'No game speed online: the server sets the clock.' },
    { title: 'Watch', text: 'Joins as a spectator: the whole map, no actions. A player whose nation falls keeps watching.' },
    { title: 'Reconnect', text: 'If your connection drops, the game reconnects and catches up. Reload the page to get back into your game.' },
    { title: 'Single player', text: 'While online, single-player games connect to the game server so they can receive announcements.' },
  ];
  const multiplayer = section('Multiplayer', 'public games, private lobbies, host pause', [group('', list(mpRows))]);

  // ---------------------------------------------------------------- controls
  const keys: [string[], string][] = [
    [['Left click'], 'Attack land next to yours; select your building; place a building in build mode'],
    [['Right click', 'long press'], 'Radial menu: the likely action in the middle, the rest on a ring'],
    [['Drag', 'W A S D', 'arrows'], 'Pan the map'],
    [['Wheel'], 'Zoom'],
    [['Tab'], 'Build menu'],
    [['1-9', 'Q E R H F G N'], 'Building hotkeys (hold Shift to place several)'],
    [['[', ']'], 'Attack share -/+'],
    [['U', 'Y', 'T', 'P', 'J', 'L'], 'Army, Forces, Research, Diplomacy, Events, Map key (terrain and symbols)'],
    [['Shift D'], 'Doctrine picker'],
    [['Shift W', 'Shift A'], 'Select every warship / tank division'],
    [['Double click'], 'On your warship or tank division: select all of that type on screen'],
    [['Shift drag'], 'Box: select your warships, tank divisions and buildings inside'],
    [['U', 'Shift U'], 'With buildings selected: upgrade them / switch x1, x3, x5'],
    [['Z X K I O'], 'Strikes: barrage, bomb, paradrop, rocket, atom bomb'],
    [['Space'], 'Pause (single player; the host of a private game)'],
    [['+', '-'], 'Game speed (single player)'],
    [['V', 'B', 'M'], 'Resource overlay / supply overlay / minimap'],
    [['C'], 'Centre on your capital'],
    [['?', 'F1'], 'This help'],
    [['Esc'], 'Cancel or close'],
  ];
  const keysTable = table(
    ['Key', 'Action'],
    keys.map(([ks, d]) => {
      const c = el('span', 'hw-keys');
      for (const k of ks) c.append(el('kbd', '', k));
      return { cells: [c, d] };
    }),
    'keys-tbl',
  );
  const controls = section('Controls', 'hotkeys', [group('', keysTable)]);

  const sections = [combat, buildings, research, special, diplomacy, multiplayer, controls];
  const empty = el('p', 'hw-empty hidden', 'Nothing matches. Try a shorter word.');
  root.append(find, quick, ...sections, empty);

  // ---------------------------------------------------------------- search behaviour
  const items = Array.from(root.querySelectorAll<HTMLElement>('.hw-item'));
  const texts = new Map(items.map((i) => [i, (i.textContent ?? '').toLowerCase()]));
  const groups = Array.from(root.querySelectorAll<HTMLElement>('.hw-grp'));
  const tables = Array.from(root.querySelectorAll<HTMLElement>('table'));
  let saved: boolean[] | null = null;

  const clearMarks = (): void => {
    const marks = root.querySelectorAll('mark.hw-hit');
    marks.forEach((m) => m.replaceWith(document.createTextNode(m.textContent ?? '')));
    if (marks.length) root.normalize();
  };
  const highlight = (target: HTMLElement, words: string[]): void => {
    const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let nd = walker.nextNode(); nd; nd = walker.nextNode()) nodes.push(nd as Text);
    for (const tn of nodes) {
      const parts = tn.data.split(re);
      if (parts.length < 2) continue;
      const frag = document.createDocumentFragment();
      parts.forEach((p, i) => {
        if (!p) return;
        if (i % 2 === 1) frag.append(el('mark', 'hw-hit', p));
        else frag.append(p);
      });
      tn.replaceWith(frag);
    }
  };
  const apply = (): void => {
    clearMarks();
    const q = input.value.trim();
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) {
      for (const i of items) i.hidden = false;
      for (const g of groups) g.hidden = false;
      for (const t of tables) t.hidden = false;
      quick.hidden = false;
      sections.forEach((d, k) => {
        d.hidden = false;
        if (saved) d.open = saved[k];
      });
      saved = null;
      count.textContent = '';
      empty.classList.add('hidden');
      return;
    }
    if (!saved) saved = sections.map((d) => d.open);
    let hits = 0;
    for (const i of items) {
      const ok = matchesQuery(texts.get(i) ?? '', q);
      i.hidden = !ok;
      if (ok) {
        hits++;
        highlight(i, words);
      }
    }
    for (const t of tables) t.hidden = !t.querySelector('.hw-item:not([hidden])');
    for (const g of groups) g.hidden = !g.querySelector('.hw-item:not([hidden])');
    quick.hidden = !quick.querySelector('.hw-item:not([hidden])');
    for (const d of sections) {
      const any = !!d.querySelector('.hw-item:not([hidden])');
      d.hidden = !any;
      d.open = any;
    }
    count.textContent = hits ? `${hits} match${hits === 1 ? '' : 'es'}` : '';
    empty.classList.toggle('hidden', hits > 0);
  };
  input.addEventListener('input', apply);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // first Esc clears the search; the next one leaves the box so Esc can close the page
    if (input.value) {
      input.value = '';
      apply();
    } else {
      input.blur();
    }
    e.stopPropagation();
  });

  return root;
}
