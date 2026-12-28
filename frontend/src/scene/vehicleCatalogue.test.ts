import { describe, expect, it } from 'vitest';
import { VEHICLE_CLASSES } from '../sim/networkProtocol';
import { pickVehicleVariant, uniqueVehicleAssets, VEHICLE_VARIANTS } from './vehicleCatalogue';

describe('vehicleCatalogue', () => {
  it('provides at least one 3D variant for every simulation vehicle class', () => {
    for (const cls of VEHICLE_CLASSES) {
      const variants = VEHICLE_VARIANTS.filter((v) => v.vehicleClass === cls);
      expect(variants.length).toBeGreaterThan(0);
    }
    expect(uniqueVehicleAssets().length).toBeGreaterThanOrEqual(16);
  });

  it('deterministically distributes diverse car, van and truck variants across vehicle ids', () => {
    for (const cls of ['car', 'van', 'truck'] as const) {
      const seen = new Set<string>();
      for (let id = 1; id <= 300; id++) {
        const idx = pickVehicleVariant(cls, id);
        expect(pickVehicleVariant(cls, id)).toBe(idx); // deterministic per id
        const spec = VEHICLE_VARIANTS[idx]!;
        expect(spec.vehicleClass).toBe(cls);
        seen.add(spec.id);
      }
      // Every class with multiple variants should show rich visual diversity across 300 vehicles.
      expect(seen.size).toBeGreaterThanOrEqual(4);
    }
  });
});
