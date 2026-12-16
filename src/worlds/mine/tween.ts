// Awaitable animations driven by the world's update loop (so they pause with the world and need no timers).
export class Tweens {
  private list: Array<{ t: number; dur: number; fn: (k: number, dt: number) => void; done: () => void }> = [];
  private waits: Array<{ t: number; done: () => void }> = [];

  /** run fn(k: 0..1) over `dur` seconds */
  run(dur: number, fn: (k: number, dt: number) => void): Promise<void> {
    return new Promise((done) => {
      fn(0, 0);
      this.list.push({ t: 0, dur: Math.max(1e-3, dur), fn, done });
    });
  }

  wait(sec: number): Promise<void> {
    return new Promise((done) => this.waits.push({ t: sec, done }));
  }

  update(dt: number) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const a = this.list[i];
      a.t += dt;
      const k = Math.min(1, a.t / a.dur);
      a.fn(k, dt);
      if (k >= 1) {
        this.list.splice(i, 1);
        a.done();
      }
    }
    for (let i = this.waits.length - 1; i >= 0; i--) {
      const w = this.waits[i];
      w.t -= dt;
      if (w.t <= 0) {
        this.waits.splice(i, 1);
        w.done();
      }
    }
  }
}

export const ease = {
  inOut: (k: number) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2),
  out: (k: number) => 1 - Math.pow(1 - k, 3),
  in: (k: number) => k * k * k,
  back: (k: number) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
  },
};
