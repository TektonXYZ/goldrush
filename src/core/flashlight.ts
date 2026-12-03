// The player's flashlight: on by default, F toggles it, remembered across visits. The mine's headlamp and the
// surface spotlight both read `flashlight.on`.
const KEY = "goldrush.flashlight";
let on = true;
try {
  on = localStorage.getItem(KEY) !== "off";
} catch {
  /* storage blocked: default on */
}

export const flashlight = {
  get on() {
    return on;
  },
  toggle(): boolean {
    on = !on;
    try {
      localStorage.setItem(KEY, on ? "on" : "off");
    } catch {
      /* not remembered */
    }
    return on;
  },
};
