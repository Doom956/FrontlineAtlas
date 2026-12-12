// The single-player game clock (client only): how many sim ticks a drawn frame runs. Real time times the speed is owed
// in ticks; a frame runs what is owed, within two limits so a slow frame does not make the next one slower still
// (more ticks owed, more sim work, an even slower frame):
//   time budget  after the first tick, no new tick starts once this frame's ticks took SIM_BUDGET_MS per x1 of speed;
//                what is still owed waits for the next frames (up to CARRY_TICKS per x1), so a one-off slow frame is
//                caught up over the next few and the game keeps its speed
//   hard cap     at most MAX_TICKS_PER_FRAME per x1 of speed in one frame; owed time beyond it is dropped, so a machine
//                that cannot keep up plays slower instead of spiralling (as before)
// Ticks are never skipped: each one runs the whole sim step, only fewer of them run in one frame. Online games do not
// use this: the server's turns drive them (mpgame.ts pump, which has its own time budget and never drops a turn).
// Plain numbers in, ticks out: tests drive it with a fake clock.
import { TICKS_PER_SECOND } from '../sim/config';

export const STEP_MS = 1000 / TICKS_PER_SECOND;
/** Most ticks run in one frame per x1 of speed; beyond that the game slows down instead of spiralling. */
export const MAX_TICKS_PER_FRAME = 4;
/** Sim work (ms) per frame per x1 of speed after which no new tick starts this frame (the first always runs). */
export const SIM_BUDGET_MS = 12;
/** Ticks still owed after the budget stopped a frame that are kept for the next frames, per x1 of speed. */
export const CARRY_TICKS = 4;

export class TickClock {
  /** owed game time (ms, already times the speed) */
  acc = 0;
  /** why the last frame stopped early: 'budget', 'cap' or '' (ran all it owed) */
  lastStop: '' | 'budget' | 'cap' = '';

  reset(): void {
    this.acc = 0;
  }

  /**
   * One frame: `dt` ms of real time passed at `speed`. Runs `tick` for each tick it may (`tick` returns false to stop
   * at once, e.g. on a sim error; the owed time is then dropped). `now` is a ms clock for the budget. Returns the
   * ticks run.
   */
  run(dt: number, speed: number, tick: () => boolean, now: () => number): number {
    this.acc += dt * speed;
    this.lastStop = '';
    const cap = MAX_TICKS_PER_FRAME * speed;
    const budget = SIM_BUDGET_MS * speed;
    const t0 = now();
    let n = 0;
    while (this.acc >= STEP_MS) {
      if (n >= cap) {
        this.lastStop = 'cap';
        break;
      }
      if (n > 0 && now() - t0 >= budget) {
        this.lastStop = 'budget';
        break;
      }
      if (!tick()) {
        this.acc = 0;
        return n;
      }
      this.acc -= STEP_MS;
      n++;
    }
    // fell behind the hard cap: drop the backlog (the game slows down); stopped by the budget: keep a little to catch up
    if (this.lastStop === 'cap') this.acc = Math.min(this.acc, STEP_MS);
    else if (this.lastStop === 'budget') this.acc = Math.min(this.acc, CARRY_TICKS * speed * STEP_MS);
    return n;
  }
}
