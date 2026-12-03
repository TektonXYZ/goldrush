// Keyboard + mouse (pointer lock), polled once per frame.
export class Input {
  keys = new Set<string>();
  pressed = new Set<string>();
  lmb = false;
  lmbPressed = false;
  lmbReleased = false;
  rmb = false;
  rmbPressed = false;
  lookX = 0;
  lookY = 0;
  wheel = 0;
  locked = false;
  /** false while a menu / the computer is open: gameplay input is ignored */
  enabled = true;
  /** the last time the player touched anything (heartbeat "active" flag) */
  lastActivity = performance.now();
  private lockFailed = false;
  onUnlock: (() => void) | null = null;
  /** when false, clicking the canvas doesn't grab the mouse (title screen, menus) */
  allowLock = true;

  constructor(private canvas: HTMLCanvasElement) {
    window.addEventListener("keydown", (e) => {
      this.lastActivity = performance.now();
      if ((e.target as HTMLElement)?.closest?.("input, textarea, [contenteditable]")) return;
      if (["Space", "ArrowUp", "ArrowDown", "Tab"].includes(e.code)) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("blur", () => {
      this.keys.clear();
      this.lmb = this.rmb = false;
    });
    canvas.addEventListener("mousedown", (e) => {
      this.lastActivity = performance.now();
      if (!this.locked && !this.lockFailed && this.allowLock) {
        this.requestLock();
        if (e.button === 0) return; // the first click only grabs the mouse
      }
      if (!this.enabled) return;
      if (e.button === 0) {
        this.lmb = true;
        this.lmbPressed = true;
      } else if (e.button === 2) {
        this.rmb = true;
        this.rmbPressed = true;
      }
    });
    window.addEventListener("mouseup", (e) => {
      if (e.button === 0 && this.lmb) {
        this.lmb = false;
        this.lmbReleased = true;
      } else if (e.button === 2) this.rmb = false;
    });
    window.addEventListener("mousemove", (e) => {
      if (!this.locked) return;
      this.lastActivity = performance.now();
      if (!this.enabled) return;
      this.lookX += e.movementX;
      this.lookY += e.movementY;
    });
    canvas.addEventListener("wheel", (e) => {
      this.wheel += Math.sign(e.deltaY);
      e.preventDefault();
    }, { passive: false });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    document.addEventListener("pointerlockchange", () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === this.canvas;
      if (was && !this.locked) {
        this.lmb = this.rmb = false;
        this.onUnlock?.();
      }
    });
    document.addEventListener("pointerlockerror", () => this.lockRefused());
  }

  private lockRefused() {
    this.lockFailed = true;
    setTimeout(() => (this.lockFailed = false), 1200);
  }

  requestLock() {
    try {
      const p = this.canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
      p?.catch?.(() => this.lockRefused());
    } catch {
      this.lockRefused();
    }
  }

  releaseLock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** movement intent: x = strafe right, z = forward */
  move(): { x: number; z: number } {
    if (!this.enabled) return { x: 0, z: 0 };
    let x = 0;
    let z = 0;
    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) z += 1;
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) z -= 1;
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) x += 1;
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) x -= 1;
    const l = Math.hypot(x, z);
    return l > 1 ? { x: x / l, z: z / l } : { x, z };
  }

  down(code: string) {
    return this.enabled && this.keys.has(code);
  }

  hit(code: string) {
    return this.enabled && this.pressed.has(code);
  }

  /** a key press regardless of `enabled` (Escape, Tab in menus) */
  hitAny(code: string) {
    return this.pressed.has(code);
  }

  endFrame() {
    this.pressed.clear();
    this.lmbPressed = this.lmbReleased = this.rmbPressed = false;
    this.lookX = this.lookY = this.wheel = 0;
  }
}
