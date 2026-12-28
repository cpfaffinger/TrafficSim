import type { VehicleClassName } from '../sim/networkProtocol';

/** An `(col, row)` cell in Kenney Car Kit's 8×4 `colormap.png` palette (col 0..7, row 0..3 top-down). */
export type PaletteCell = readonly [col: number, row: number];

export interface VehicleVariantSpec {
  readonly id: string;
  readonly vehicleClass: VehicleClassName;
  /** Relative selection frequency within `vehicleClass`. */
  readonly weight: number;
  /** Filename under `public/models/vehicles/` or `'procedural:motorcycle'`. */
  readonly asset: string;
  /** Y-axis rotation (radians) needed to align the asset's front with TrafficSim's `+X` forward axis. */
  readonly forwardYaw: number;
  /** Optional body-paint UV cell remapping inside Kenney's 8×4 colormap for diverse fleet colors. */
  readonly paintRemap?: { readonly from: PaletteCell; readonly to: PaletteCell };
}

const KENNEY_YAW = Math.PI / 2; // Kenney Car Kit faces +Z -> rotate +90° around +Y to face +X.
const BUS_YAW = -Math.PI / 2; // Kit Cidade Low Poly bus faces -Z -> rotate -90° around +Y to face +X.

// Kenney 8×4 palette swatch coordinates (top-down row indexing matching glTF UV v=0..1):
const SWATCH = {
  red: [6, 1] as PaletteCell,
  green: [3, 1] as PaletteCell,
  gold: [4, 1] as PaletteCell,
  orange: [5, 1] as PaletteCell,
  blue: [7, 1] as PaletteCell,
  sand: [2, 1] as PaletteCell,
  charcoal: [4, 2] as PaletteCell,
  silverBlue: [5, 2] as PaletteCell,
  white: [6, 2] as PaletteCell,
  royalBlue: [3, 3] as PaletteCell,
  teal: [4, 3] as PaletteCell,
  sportRed: [2, 3] as PaletteCell,
} as const;

/**
 * Full catalogue of CC0 3D vehicle models and realistic paint-color variants, distributed across
 * TrafficSim's five simulation vehicle classes (`car`, `van`, `truck`, `bus`, `motorcycle`).
 */
export const VEHICLE_VARIANTS: readonly VehicleVariantSpec[] = [
  // ---- Cars (diverse realistic European/international fleet + occasional taxi & police) ----
  { id: 'sedan-white', vehicleClass: 'car', weight: 14, asset: 'sedan.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.red, to: SWATCH.white } },
  { id: 'sedan-silver', vehicleClass: 'car', weight: 12, asset: 'sedan.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.red, to: SWATCH.silverBlue } },
  { id: 'sedan-charcoal', vehicleClass: 'car', weight: 11, asset: 'sedan.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.red, to: SWATCH.charcoal } },
  { id: 'sedan-blue', vehicleClass: 'car', weight: 10, asset: 'sedan.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.red, to: SWATCH.blue } },
  { id: 'sedan-red', vehicleClass: 'car', weight: 8, asset: 'sedan.glb', forwardYaw: KENNEY_YAW },

  { id: 'sedan-sports-red', vehicleClass: 'car', weight: 7, asset: 'sedan-sports.glb', forwardYaw: KENNEY_YAW },
  { id: 'sedan-sports-blue', vehicleClass: 'car', weight: 6, asset: 'sedan-sports.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.red, to: SWATCH.royalBlue } },
  { id: 'sedan-sports-white', vehicleClass: 'car', weight: 6, asset: 'sedan-sports.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.red, to: SWATCH.white } },

  { id: 'hatchback-green', vehicleClass: 'car', weight: 6, asset: 'hatchback-sports.glb', forwardYaw: KENNEY_YAW },
  { id: 'hatchback-silver', vehicleClass: 'car', weight: 8, asset: 'hatchback-sports.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.green, to: SWATCH.silverBlue } },
  { id: 'hatchback-orange', vehicleClass: 'car', weight: 5, asset: 'hatchback-sports.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.green, to: SWATCH.orange } },
  { id: 'hatchback-charcoal', vehicleClass: 'car', weight: 7, asset: 'hatchback-sports.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.green, to: SWATCH.charcoal } },

  { id: 'suv-charcoal', vehicleClass: 'car', weight: 10, asset: 'suv.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.green, to: SWATCH.charcoal } },
  { id: 'suv-white', vehicleClass: 'car', weight: 10, asset: 'suv.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.green, to: SWATCH.white } },
  { id: 'suv-blue', vehicleClass: 'car', weight: 8, asset: 'suv.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.green, to: SWATCH.blue } },
  { id: 'suv-green', vehicleClass: 'car', weight: 5, asset: 'suv.glb', forwardYaw: KENNEY_YAW },

  { id: 'suv-luxury-silver', vehicleClass: 'car', weight: 8, asset: 'suv-luxury.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.gold, to: SWATCH.silverBlue } },
  { id: 'suv-luxury-charcoal', vehicleClass: 'car', weight: 7, asset: 'suv-luxury.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.gold, to: SWATCH.charcoal } },
  { id: 'suv-luxury-sand', vehicleClass: 'car', weight: 5, asset: 'suv-luxury.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.gold, to: SWATCH.sand } },
  { id: 'suv-luxury-teal', vehicleClass: 'car', weight: 4, asset: 'suv-luxury.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.gold, to: SWATCH.teal } },

  { id: 'taxi', vehicleClass: 'car', weight: 7, asset: 'taxi.glb', forwardYaw: KENNEY_YAW },
  { id: 'police', vehicleClass: 'car', weight: 4, asset: 'police.glb', forwardYaw: KENNEY_YAW },

  // ---- Vans & Commercial Delivery ----
  { id: 'van-white', vehicleClass: 'van', weight: 28, asset: 'van.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.blue, to: SWATCH.white } },
  { id: 'van-blue', vehicleClass: 'van', weight: 16, asset: 'van.glb', forwardYaw: KENNEY_YAW },
  { id: 'van-silver', vehicleClass: 'van', weight: 14, asset: 'van.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.blue, to: SWATCH.silverBlue } },
  { id: 'delivery', vehicleClass: 'van', weight: 22, asset: 'delivery.glb', forwardYaw: KENNEY_YAW },
  { id: 'delivery-flat', vehicleClass: 'van', weight: 12, asset: 'delivery-flat.glb', forwardYaw: KENNEY_YAW },
  { id: 'ambulance', vehicleClass: 'van', weight: 8, asset: 'ambulance.glb', forwardYaw: KENNEY_YAW },

  // ---- Heavy Trucks & Municipal / Emergency ----
  { id: 'truck-white', vehicleClass: 'truck', weight: 24, asset: 'truck.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.green, to: SWATCH.white } },
  { id: 'truck-blue', vehicleClass: 'truck', weight: 18, asset: 'truck.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.green, to: SWATCH.blue } },
  { id: 'truck-red', vehicleClass: 'truck', weight: 14, asset: 'truck.glb', forwardYaw: KENNEY_YAW, paintRemap: { from: SWATCH.green, to: SWATCH.sportRed } },
  { id: 'truck-green', vehicleClass: 'truck', weight: 10, asset: 'truck.glb', forwardYaw: KENNEY_YAW },
  { id: 'truck-flat', vehicleClass: 'truck', weight: 18, asset: 'truck-flat.glb', forwardYaw: KENNEY_YAW },
  { id: 'garbage-truck', vehicleClass: 'truck', weight: 10, asset: 'garbage-truck.glb', forwardYaw: KENNEY_YAW },
  { id: 'firetruck', vehicleClass: 'truck', weight: 6, asset: 'firetruck.glb', forwardYaw: KENNEY_YAW },

  // ---- Public Transit Buses ----
  { id: 'bus', vehicleClass: 'bus', weight: 100, asset: 'bus.glb', forwardYaw: BUS_YAW },

  // ---- Motorcycles ----
  { id: 'motorcycle', vehicleClass: 'motorcycle', weight: 100, asset: 'procedural:motorcycle', forwardYaw: 0 },
];

interface WeightedEntry {
  variantIndex: number;
  cumulativeWeight: number;
}

const TABLES: Record<VehicleClassName, { entries: WeightedEntry[]; totalWeight: number }> = (() => {
  const result = {} as Record<VehicleClassName, { entries: WeightedEntry[]; totalWeight: number }>;
  const classes: VehicleClassName[] = ['car', 'van', 'truck', 'bus', 'motorcycle'];
  for (const cls of classes) {
    const entries: WeightedEntry[] = [];
    let total = 0;
    for (let i = 0; i < VEHICLE_VARIANTS.length; i++) {
      const v = VEHICLE_VARIANTS[i]!;
      if (v.vehicleClass !== cls) continue;
      total += v.weight;
      entries.push({ variantIndex: i, cumulativeWeight: total });
    }
    result[cls] = { entries, totalWeight: total };
  }
  return result;
})();

/** Fast deterministic 32-bit mix (Murmur3 finalizer) for stable per-vehicle model assignment. */
export function hashVehicleId(id: number): number {
  let h = (id | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Deterministically assigns a 3D vehicle variant index (into `VEHICLE_VARIANTS`) for a given
 * simulation vehicle class and vehicle id. Each vehicle keeps the same 3D model and paint color
 * throughout its entire trip while the fleet displays realistic random variety.
 */
export function pickVehicleVariant(vehicleClass: VehicleClassName, vehicleId: number): number {
  const table = TABLES[vehicleClass];
  if (!table || table.entries.length === 0) return 0;
  if (table.entries.length === 1) return table.entries[0]!.variantIndex;
  const r = (hashVehicleId(vehicleId) / 0x100000000) * table.totalWeight;
  for (const entry of table.entries) {
    if (r < entry.cumulativeWeight) return entry.variantIndex;
  }
  return table.entries.at(-1)!.variantIndex;
}

/** Unique external GLB asset filenames required by `VEHICLE_VARIANTS`. */
export function uniqueVehicleAssets(): string[] {
  const set = new Set<string>();
  for (const v of VEHICLE_VARIANTS) {
    if (!v.asset.startsWith('procedural:')) set.add(v.asset);
  }
  return [...set];
}

export const VEHICLE_MODEL_ATTRIBUTIONS = [
  '3D vehicles: Kenney Car Kit (CC0 1.0)',
  'City bus: Kit Cidade Low Poly (CC0 1.0)',
] as const;
