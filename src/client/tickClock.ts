// The single-player game clock (client only): how many sim ticks a drawn frame runs. Real time times the speed is owed
// in ticks. A frame always runs its steady share (what the recent frame time owes at this speed, at least one tick per
// x1 of speed), so the game keeps its speed whenever the machine can carry it, as before. Only ticks owed beyond that
// share (a one-off slow frame, e.g. a garbage collection pause) wait for the time budget, so such a frame is caught
// up over the next few frames instead of all at once in one long frame:
//   steady share  ceil(average frame ms x speed / STEP_MS), at least ceil(speed), never more than is owed
//   time budget   past the steady share, no new tick starts once this frame's ticks took SIM_BUDGET_MS per x1 of
//                 speed; up to CARRY_TICKS per x1 of speed wait for the next frames, an older backlog is dropped
//   hard cap      at most MAX_TICKS_PER_FRAME per x1 of speed in one frame; owed time beyond it is dropped, so a machine
//                 that cannot keep up plays slower instead of spiralling (as before)
// A speed change drops the backlog of the old speed (it would otherwise run as a burst at the new one). Each tick that
// runs is a whole sim step; owed time that is dropped makes the game run slower, it never skips a step. Online games do
// not use this: the server's turns drive them (mpgame.ts pump, which has its own time budget and never drops a turn).
// Plain numbers in, ticks out: tests drive it with a fake clock.
import { TICKS_PER_SECOND } from '../sim/config';

export const STEP_MS = 1000 / TICKS_PER_SECOND;
/** Most ticks run in one frame per x1 of speed; beyond that the game slows down instead of spiralling. */
export const MAX_TICKS_PER_FRAME = 4;
/** Sim work (ms) per frame per x1 of speed after which no catch-up tick starts (the steady share always runs). */
export const SIM_BUDGET_MS = 12;
/** Ticks still owed after the budget stopped a frame that are kept for the next frames, per x1 of speed. */
export const CARRY_TICKS = 4;
/** Weight of the newest frame in the average frame time (the steady share follows a lasting change within ~10 frames). */
export const FRAME_AVG_WEIGHT = 0.2;

export class TickClock {
  /** owed game time (ms, already times the speed) */
  acc = 0;
  /** why the last frame stopped early: 'budget', 'cap' or '' (ran all it owed) */
  lastStop: '' | 'budget' | 'cap' = '';
  /** average real ms per frame (the steady share follows it; a single long frame moves it only a little) */
  avgDt = 1000 / 60;
  private speed = 0;

  reset(): void {
    this.acc = 0;
  }

  /** Ticks a frame runs at `speed` whatever the budget says (the steady share), if that many are owed. */
  steadyTicks(speed: number): number {
    return Math.max(Math.ceil(speed), Math.ceil((this.avgDt * speed) / STEP_MS - 1e-9));
  }

  /**
   * One frame: `dt` ms of real time passed at `speed`. Runs `tick` for each tick it may (`tick` returns false to stop
   * at once, e.g. on a sim error; the owed time is then dropped). `now` is a ms clock for the budget. Returns the
   * ticks run.
   */
  run(dt: number, speed: number, tick: () => boolean, now: () => number): number {
    if (speed !== this.speed) {
      // owed time of the old speed would run as a burst at the new one
      if (this.speed !== 0) this.acc = Math.min(this.acc, STEP_MS);
      this.speed = speed;
    }
    this.avgDt += (dt - this.avgDt) * FRAME_AVG_WEIGHT;
    this.acc += dt * speed;
    this.lastStop = '';
    const cap = MAX_TICKS_PER_FRAME * speed;
    const steady = this.steadyTicks(speed);
    const budget = SIM_BUDGET_MS * speed;
    const t0 = now();
    let n = 0;
    while (this.acc >= STEP_MS) {
      if (n >= cap) {
        this.lastStop = 'cap';
        break;
      }
      if (n >= steady && now() - t0 >= budget) {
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
