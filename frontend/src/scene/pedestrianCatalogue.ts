export interface PedestrianVariantSpec {
  readonly id: string;
  /** Filename under `public/models/pedestrians/`. */
  readonly asset: string;
  /** Relative selection frequency. */
  readonly weight: number;
}

/**
 * Everyday urban pedestrians from Kenney Mini Characters 1 (CC0 1.0 Public Domain), matching
 * the low-poly aesthetic of the Kenney Car Kit vehicles.
 */
export const PEDESTRIAN_VARIANTS: readonly PedestrianVariantSpec[] = [
  { id: 'female-a', asset: 'female-a.glb', weight: 10 },
  { id: 'female-b', asset: 'female-b.glb', weight: 10 },
  { id: 'female-c', asset: 'female-c.glb', weight: 10 },
  { id: 'female-d', asset: 'female-d.glb', weight: 10 },
  { id: 'female-e', asset: 'female-e.glb', weight: 10 },
  { id: 'female-f', asset: 'female-f.glb', weight: 10 },
  { id: 'male-a', asset: 'male-a.glb', weight: 9 },
  { id: 'male-b', asset: 'male-b.glb', weight: 9 },
  { id: 'male-c', asset: 'male-c.glb', weight: 9 },
  { id: 'male-d', asset: 'male-d.glb', weight: 9 },
  { id: 'male-e', asset: 'male-e.glb', weight: 9 },
  { id: 'male-f', asset: 'male-f.glb', weight: 9 },
  { id: 'male-g', asset: 'male-g.glb', weight: 9 },
  { id: 'worker', asset: 'worker.glb', weight: 5 },
];

const WEIGHTED_TABLE = (() => {
  const entries: { index: number; cum: number }[] = [];
  let total = 0;
  for (let i = 0; i < PEDESTRIAN_VARIANTS.length; i++) {
    total += PEDESTRIAN_VARIANTS[i]!.weight;
    entries.push({ index: i, cum: total });
  }
  return { entries, total };
})();

function hashPedestrian(crossing: number, slot: number, dir: number): number {
  let h = (Math.imul(crossing + 1, 374761393) + Math.imul(slot + 7, 668265263) + Math.imul(dir + 3, 2147483647)) ^ 0x27d4eb2d;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Deterministically picks a pedestrian 3D character variant index from crossing, slot and direction. */
export function pickPedestrianVariant(crossing: number, slot: number, dir: number): number {
  const r = (hashPedestrian(crossing, slot, dir) / 0x100000000) * WEIGHTED_TABLE.total;
  for (const e of WEIGHTED_TABLE.entries) {
    if (r < e.cum) return e.index;
  }
  return WEIGHTED_TABLE.entries.at(-1)!.index;
}

/** Subtle realistic height multiplier (`0.94..1.08` around `1.70 m`) per pedestrian. */
export function pedestrianHeightScale(crossing: number, slot: number, dir: number): number {
  const u = (hashPedestrian(crossing + 31, slot + 17, dir) % 1000) / 1000;
  return 0.94 + u * 0.14;
}

export const PEDESTRIAN_MODEL_ATTRIBUTIONS = ['3D pedestrians: Kenney Mini Characters 1 (CC0 1.0)'] as const;
