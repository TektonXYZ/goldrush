// Graphics presets. Picked from ?q=low|medium|high|ultra, then the saved choice, then a guess from the device.
import type { Quality, QualityLevel } from "./types";

const PRESETS: Record<QualityLevel, Omit<Quality, "level" | "pixelRatio"> & { maxRatio: number }> = {
  low: { maxRatio: 1, shadows: true, shadowMapSize: 1024, ao: false, bloom: true, vegetation: 0.35, drawDistance: 380, dynamicLights: 4, anisotropy: 2 },
  medium: { maxRatio: 1.25, shadows: true, shadowMapSize: 2048, ao: true, bloom: true, vegetation: 0.6, drawDistance: 520, dynamicLights: 6, anisotropy: 4 },
  high: { maxRatio: 1.5, shadows: true, shadowMapSize: 2048, ao: true, bloom: true, vegetation: 0.85, drawDistance: 700, dynamicLights: 8, anisotropy: 8 },
  ultra: { maxRatio: 2, shadows: true, shadowMapSize: 4096, ao: true, bloom: true, vegetation: 1, drawDistance: 900, dynamicLights: 12, anisotropy: 16 },
};

export const QUALITY_LEVELS: QualityLevel[] = ["low", "medium", "high", "ultra"];
const KEY = "motherlode.quality";

export function qualityPreset(level: QualityLevel): Quality {
  const { maxRatio, ...p } = PRESETS[level];
  return { level, pixelRatio: Math.min(window.devicePixelRatio || 1, maxRatio), ...p };
}

export function detectQuality(): Quality {
  const q = new URLSearchParams(location.search).get("q") as QualityLevel | null;
  if (q && q in PRESETS) return qualityPreset(q);
  try {
    const saved = localStorage.getItem(KEY) as QualityLevel | null;
    if (saved && saved in PRESETS) return qualityPreset(saved);
  } catch {
    /* storage blocked */
  }
  if (matchMedia("(pointer: coarse)").matches) return qualityPreset("low");
  if ((navigator.hardwareConcurrency || 8) <= 4) return qualityPreset("medium");
  return qualityPreset("high");
}

export function saveQuality(level: QualityLevel) {
  try {
    localStorage.setItem(KEY, level);
  } catch {
    /* storage blocked */
  }
}
