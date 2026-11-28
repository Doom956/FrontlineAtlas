// Sim tick timing and determinism check: plays one AI-only game from a fixed seed and prints the tick time
// percentiles and the hashState of the game every N ticks. Run it on two commits and compare the hash lines: a pure
// speed change must print the same hashes.
// Usage: npx vite-node scripts/simbench.ts -- --map world:world --ai 20 --tribes -1 --seed 3 --ticks 6000 --every 500
//   --map    a generated size (small, medium, large, huge) or world:<id>        (default: large)
//   --ai     AI nations                                                          (default: 20)
//   --tribes tribes, -1 for the map default                                      (default: -1)
//   --seed   game seed                                                           (default: 3)
//   --ticks  playing ticks after the spawn phase                                 (default: 6000, 10 game minutes)
//   --every  print a hash line every this many ticks                             (default: 500)
//   --window print the tick time percentiles of each window of this many ticks   (default: 0, off)
import { VICTORY_LAND_SHARE } from '../src/sim/config';
import { hashState } from '../src/sim/hash';
import { tick } from '../src/sim/sim';
import { createGame } from '../src/sim/state';
import { cloneSetup, DEFAULT_SETUP } from '../src/sim/setup';
import type { GameSettings, MapSize } from '../src/sim/types';
import { loadWorldMap } from '../src/sim/worldmaps';

declare const process: { argv: string[]; memoryUsage(): { heapUsed: number; rss: number } };

const raw = process.argv.slice(2).filter((x) => x !== '--');
const flags: Record<string, string> = {};
for (let k = 0; k < raw.length; k++) if (raw[k].startsWith('--')) flags[raw[k].slice(2)] = raw[++k] ?? '';
const mapArg = flags.map ?? 'large';
const world = mapArg.startsWith('world:') ? mapArg.slice(6) : null;
const ai = Number(flags.ai ?? 20);
const tribes = Number(flags.tribes ?? -1);
const seed = Number(flags.seed ?? 3);
const ticks = Number(flags.ticks ?? 6000);
const every = Number(flags.every ?? 500);
const windowTicks = Number(flags.window ?? 0);

const settings: GameSettings = {
  ...cloneSetup(DEFAULT_SETUP),
  seed,
  map: world ? { kind: 'world', id: world } : { kind: 'generated', type: 'continents', size: mapArg as MapSize },
  aiCount: ai,
  difficulty: 'normal',
  playerName: 'Bench',
  playerColor: [255, 255, 255],
  humanPlayer: false,
  timeLimit: 0,
  victoryLandShare: VICTORY_LAND_SHARE,
  tribeCount: tribes,
};

function pct(sorted: number[], q: number): string {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))].toFixed(2);
}

async function main(): Promise<void> {
  const state = createGame(settings, world ? await loadWorldMap(world) : null);
  while (state.phase === 'spawn') {
    tick(state);
    state.events.length = 0;
  }
  console.log(`spawned at tick ${state.tick} hash ${hashState(state) >>> 0}`);
  const times: number[] = [];
  let win: number[] = [];
  for (let k = 1; k <= ticks && state.phase === 'playing'; k++) {
    const t0 = performance.now();
    tick(state);
    const d = performance.now() - t0;
    times.push(d);
    win.push(d);
    state.events.length = 0;
    if (every > 0 && k % every === 0) console.log(`tick ${state.tick} hash ${hashState(state) >>> 0}`);
    if (windowTicks > 0 && k % windowTicks === 0) {
      win.sort((a, b) => a - b);
      console.log(`  ticks ${k - windowTicks + 1}-${k}: p50 ${pct(win, 0.5)} p95 ${pct(win, 0.95)} max ${win[win.length - 1].toFixed(1)} ms`);
      win = [];
    }
  }
  console.log(`final tick ${state.tick} phase ${state.phase} hash ${hashState(state) >>> 0}`);
  const sorted = [...times].sort((a, b) => a - b);
  const sum = times.reduce((a, b) => a + b, 0);
  const mem = process.memoryUsage();
  console.log(
    `TIMING ${mapArg} ${state.map.width}x${state.map.height} ai ${ai} seed ${seed}: ${times.length} ticks, avg ${(sum / times.length).toFixed(2)} ` +
      `p50 ${pct(sorted, 0.5)} p95 ${pct(sorted, 0.95)} p99 ${pct(sorted, 0.99)} max ${sorted[sorted.length - 1].toFixed(1)} ms, ` +
      `heap ${(mem.heapUsed / 1e6).toFixed(0)} MB`,
  );
}

void main();
