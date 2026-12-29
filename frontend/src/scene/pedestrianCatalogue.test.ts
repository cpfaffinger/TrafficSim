import { describe, expect, it } from 'vitest';
import { PEDESTRIAN_VARIANTS, pedestrianHeightScale, pickPedestrianVariant } from './pedestrianCatalogue';

describe('pedestrianCatalogue', () => {
  it('distributes all 14 CC0 pedestrian variants deterministically across crossings and slots', () => {
    const seen = new Set<number>();
    for (let crossing = 0; crossing < 25; crossing++) {
      for (let slot = 0; slot < 8; slot++) {
        const idx = pickPedestrianVariant(crossing, slot, 1);
        expect(pickPedestrianVariant(crossing, slot, 1)).toBe(idx);
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(PEDESTRIAN_VARIANTS.length);
        seen.add(idx);
        const h = pedestrianHeightScale(crossing, slot, 1);
        expect(h).toBeGreaterThanOrEqual(0.94);
        expect(h).toBeLessThanOrEqual(1.08);
      }
    }
    expect(seen.size).toBe(PEDESTRIAN_VARIANTS.length);
  });
});
