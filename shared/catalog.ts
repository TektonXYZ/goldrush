// Every number in the game lives here. The browser and the server import this same file, so prices,
// unlock levels and machine output can never disagree between what you see and what you're charged.
//
// Units: money is integer CENTS (cash), gold is integer MICRO-coins (1 $GLD = 1_000_000 micro), gas is integer
// MICRO-gallons and the gas token is integer MICRO-tokens. Never store floats for any of them.

/** `ticker` = what the mines dig: GLD, the token the flagship coin is paired with (creator fees come in as GLD). */
export const GAME = { name: "GoldRush", ticker: "GLD", place: "Eureka Gulch", tagline: "Stake a claim. Every level down pays double." } as const;

/** the developer, credited on the statue in the town square */
export const DEV = { name: "TekTonXyz", handle: "@Tekton_XYZ", url: "https://x.com/Tekton_XYZ" } as const;

export const MICRO = 1_000_000;
export const CYCLE_MS = 5 * 60_000; // machines pay out every 5 minutes
export const TANK_MAX_GALLONS = 100; // the generator's tank holds 100 gallons
export const TANK_MAX_MICRO = TANK_MAX_GALLONS * MICRO; // ...in micro-gallons
export const START_CASH = 100_000; // $1,000: the tutorial spends all of it (claim + shoring + first crew)
export const CLAIM_PRICE = 60_000; // $600 for a plot of land with a mine portal
export const COIN_SELL_CENTS = 1_000; // the in-game exchange buys 1 $GLD for $10.00 cash
export const GAS_TOKENS_PER_GALLON = 1_000; // default gas price (the admin panel changes it live), in gas tokens
export const STARTER_GALLONS = 25; // default free gallons that come with a new claim (admin-editable)
export const MACHINE_RESALE = 0.5; // selling a machine back returns half its price
export const FACES_PER_DEPTH = 4;

export type Depth = 1 | 2 | 3 | 4;
export const DEPTHS: Depth[] = [1, 2, 3, 4];
export type MachineId =
  | "pick_crew" | "sluice" | "jackleg" | "cm12"
  | "lhd" | "powder" | "roadheader" | "jumbo"
  | "raiseborer" | "stampmill" | "longwall" | "longhole"
  | "tbm" | "washplant" | "motherlode";

/**
 * Everything in the ground is gold, and only machines dig it. Each level down is twice as rich as the one
 * above it, so every machine's output is multiplied by its level's `mult` (1, 2, 4, 8).
 */
export const GOLD = { name: "Gold ore", color: "#f2b705" } as const;

export interface DepthDef {
  depth: Depth;
  name: string;
  /** shown on the elevator panel and signs */
  depthLabel: string;
  /** UI accent: a gold ramp, pale quartz at Level 1 to molten gold at Level 4 */
  color: string;
  /** richness: everything mined on this level is worth this many times Level 1 */
  mult: number;
  /**
   * Levels below the first cost money twice. BUY the level (its mining rights): that unlocks this level's
   * tier of machines. Then UNLOCK it (blast the shaft open): that opens its work faces. Level 1 comes with the claim.
   */
  buyCents: number;
  unlockCents: number;
  /** cost to shore one work face so a machine can be installed in it */
  shoringCents: number;
  shoringName: string;
}

export const DEPTH_DEFS: Record<Depth, DepthDef> = {
  1: { depth: 1, name: "Shallow Drift", depthLabel: "-40 m", color: "#c9b98a", mult: 1, buyCents: 0, unlockCents: 0, shoringCents: 10_000, shoringName: "Timber shoring" },
  2: { depth: 2, name: "Quartz Drift", depthLabel: "-120 m", color: "#e3c25a", mult: 2, buyCents: 150_000, unlockCents: 200_000, shoringCents: 60_000, shoringName: "Steel arch set" },
  3: { depth: 3, name: "Deep Reef", depthLabel: "-260 m", color: "#f2b705", mult: 4, buyCents: 5_000_000, unlockCents: 8_000_000, shoringCents: 1_000_000, shoringName: "Rock bolts + mesh" },
  4: { depth: 4, name: "The Motherlode", depthLabel: "-480 m", color: "#ffcf33", mult: 8, buyCents: 60_000_000, unlockCents: 90_000_000, shoringCents: 5_000_000, shoringName: "Heavy steel sets" },
};

export interface MachineDef {
  id: MachineId;
  name: string;
  /** fictional manufacturer + model number, painted on the machine */
  maker: string;
  model: string;
  /** tier N machines can be bought once you've bought Level N */
  tier: 1 | 2 | 3 | 4;
  /** shallowest level it fits in: the tier-4 giants only fit the Level 4 cavern, everything else goes anywhere */
  minDepth: Depth;
  priceCents: number;
  /** $GLD mined per 5-minute cycle on Level 1, in micro-coins (deeper levels multiply it: see yieldAt) */
  yieldMicro: number;
  /** gallons of gas it burns per hour while it runs (any level). Crews are "workers", the rest drills and rigs. */
  gasPerHour: number;
  blurb: string;
}

const m = (c: number) => Math.round(c * MICRO);

export const MACHINES: Record<MachineId, MachineDef> = {
  pick_crew: { id: "pick_crew", name: "Pick & Barrow Crew", maker: "Gulch Labor Co.", model: "2-man crew", tier: 1, minDepth: 1, priceCents: 30_000, yieldMicro: m(1), gasPerHour: 0.6, blurb: "Two miners, two picks, one wheelbarrow. Slow, cheap, honest." },
  sluice: { id: "sluice", name: "Sluice Box", maker: "Placer & Sons", model: "SB-12 riffle box", tier: 1, minDepth: 1, priceCents: 40_000, yieldMicro: m(1.2), gasPerHour: 0.8, blurb: "A riffled wooden sluice and a little gas pump. Shovel gravel in: the water carries the mud away and the gold stays behind." },
  jackleg: { id: "jackleg", name: "Jackleg Drill", maker: "Brennan Pneumatics", model: "JL-50 + compressor", tier: 1, minDepth: 1, priceCents: 60_000, yieldMicro: m(1.35), gasPerHour: 1.0, blurb: "Air-leg rock drill fed by a towable diesel compressor." },
  cm12: { id: "cm12", name: "Continuous Miner", maker: "Ironside", model: "CM-12", tier: 1, minDepth: 1, priceCents: 85_000, yieldMicro: m(1.5), gasPerHour: 1.2, blurb: "A low-slung cutter drum that chews the reef and conveys it out the back." },
  lhd: { id: "lhd", name: "LHD Mucker", maker: "Ironside", model: "LH-410", tier: 2, minDepth: 1, priceCents: 240_000, yieldMicro: m(5), gasPerHour: 1.5, blurb: "Articulated load-haul-dump loader. The workhorse of every hard-rock mine." },
  powder: { id: "powder", name: "Powder Crew", maker: "Comstock Powder Co.", model: "40% dynamite", tier: 2, minDepth: 1, priceCents: 320_000, yieldMicro: m(5.75), gasPerHour: 1.6, blurb: "Drill the round, pack the holes, run the wire back. Fire in the hole: every cycle ends with a bang." },
  roadheader: { id: "roadheader", name: "Roadheader", maker: "Kessler", model: "RH-40", tier: 2, minDepth: 1, priceCents: 380_000, yieldMicro: m(6.5), gasPerHour: 1.8, blurb: "Boom-mounted cutting head on tracks. Carves drift faces clean." },
  jumbo: { id: "jumbo", name: "Twin-Boom Drill Jumbo", maker: "Brennan", model: "DJ-2", tier: 2, minDepth: 1, priceCents: 520_000, yieldMicro: m(7.5), gasPerHour: 2.0, blurb: "Two hydraulic booms drilling blast rounds in minutes." },
  raiseborer: { id: "raiseborer", name: "Raise Borer", maker: "Kessler", model: "RB-7", tier: 3, minDepth: 1, priceCents: 1_200_000, yieldMicro: m(15), gasPerHour: 2.4, blurb: "Bores straight up through the vein with a 2-metre reamer head." },
  stampmill: { id: "stampmill", name: "Five-Stamp Mill", maker: "Sierra Foundry", model: "5-stamp battery", tier: 3, minDepth: 1, priceCents: 1_500_000, yieldMicro: m(16.5), gasPerHour: 2.6, blurb: "Five 900-pound iron stamps on a cam shaft, pounding quartz to sand around the clock. You'll hear it on every level." },
  longwall: { id: "longwall", name: "Longwall Shearer", maker: "Ironside", model: "LS-9", tier: 3, minDepth: 1, priceCents: 2_000_000, yieldMicro: m(18), gasPerHour: 2.8, blurb: "Twin ranging drums ride a chain conveyor under hydraulic roof shields." },
  longhole: { id: "longhole", name: "Longhole Drill", maker: "Brennan", model: "LH-3", tier: 3, minDepth: 1, priceCents: 3_000_000, yieldMicro: m(22), gasPerHour: 3.0, blurb: "A tall drill mast that rings the vein with 30-metre production holes." },
  tbm: { id: "tbm", name: "Tunnel Boring Machine", maker: "Kessler", model: "MOLE-1", tier: 4, minDepth: 4, priceCents: 15_000_000, yieldMicro: m(30), gasPerHour: 4.0, blurb: "A rotating cutterhead of disc cutters. It doesn't dig the gold, it eats through to it." },
  washplant: { id: "washplant", name: "Gold Wash Plant", maker: "Sutter Works", model: "GW-11", tier: 4, minDepth: 4, priceCents: 25_000_000, yieldMicro: m(36), gasPerHour: 4.5, blurb: "Jaw crusher, shaker table and sluice. The water runs out yellow." },
  motherlode: { id: "motherlode", name: "The Motherlode Rig", maker: "Sutter Works", model: "ML-X", tier: 4, minDepth: 4, priceCents: 40_000_000, yieldMicro: m(45), gasPerHour: 5.0, blurb: "Deep drill, crusher and on-site smelter. It pours gold bars." },
};

/** micro-$GLD a machine mines per 5-minute cycle on `depth` (the level's richness times its base yield) */
export const yieldAt = (id: MachineId, depth: Depth): number => MACHINES[id].yieldMicro * DEPTH_DEFS[depth].mult;

/** why `id` can't go on `depth`, or null if it fits */
export function machineMisfit(id: MachineId, depth: Depth): string | null {
  const def = MACHINES[id];
  return depth < def.minDepth ? `The ${def.name} only fits the Level ${def.minDepth} cavern` : null;
}

export const MACHINE_LIST: MachineDef[] = Object.values(MACHINES);

/** the machines that buying Level `depth` unlocks (its tier) */
export const machinesOfTier = (tier: number): MachineDef[] => MACHINE_LIST.filter((d) => d.tier === tier);

/** Mine lighting upgrades, bought in order at the computer. Tier 0 is what every mine starts with. */
export interface LightingDef {
  tier: number;
  name: string;
  priceCents: number;
  /** gallons per hour the lights burn while the generator runs */
  gasPerHour: number;
  blurb: string;
}

export const LIGHTING: LightingDef[] = [
  { tier: 0, name: "Carbide lanterns", priceCents: 0, gasPerHour: 0, blurb: "A lantern every few sets. Atmospheric, and dim." },
  { tier: 1, name: "String lights", priceCents: 20_000, gasPerHour: 0.1, blurb: "Caged bulbs strung along every drift, every few metres." },
  { tier: 2, name: "Work floodlights", priceCents: 120_000, gasPerHour: 0.25, blurb: "Tripod floodlights at every work face and shaft station." },
  { tier: 3, name: "LED high-bays", priceCents: 500_000, gasPerHour: 0.5, blurb: "Cold-white LED fixtures. Your mine, lit like a stadium." },
];
export const MAX_LIGHTING = LIGHTING.length - 1;

export const USERNAME_RE = /^[A-Za-z0-9_]{3,16}$/;
export const COMPANY_RE = /^[A-Za-z0-9 &'.\-]{3,24}$/;
