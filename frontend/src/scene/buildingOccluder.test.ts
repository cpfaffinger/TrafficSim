import { describe, expect, it } from 'vitest';
import { computeBuildingOcclusionAlpha, occluderRadiusForShot } from './buildingOccluder';

describe('buildingOccluder', () => {
  const cam: [number, number, number] = [0, 35, 100];
  const target: [number, number, number] = [0, 2, 0];

  it('fades buildings blocking the sightline between camera and target to semi-transparent', () => {
    // Directly between camera and target (t = 0.5, dist = 0)
    const blocking = computeBuildingOcclusionAlpha([0, 18.5, 50], cam, target, 26, 1, 0.22);
    expect(blocking).toBeCloseTo(0.22, 4);

    // Building behind the target (t > 1) stays 100% solid.
    const behind = computeBuildingOcclusionAlpha([0, 10, -25], cam, target, 26, 1, 0.22);
    expect(behind).toBe(1);

    // Building well outside the sightline cone stays 100% solid.
    const aside = computeBuildingOcclusionAlpha([60, 15, 50], cam, target, 26, 1, 0.22);
    expect(aside).toBe(1);

    // When inactive (normal viewing / overview), everything stays 100% solid.
    const inactive = computeBuildingOcclusionAlpha([0, 18.5, 50], cam, target, 26, 0, 0.22);
    expect(inactive).toBe(1);
  });

  it('enables sightline occlusion only for low/mid-altitude Showcase shots', () => {
    expect(occluderRadiusForShot('chase')).toBeGreaterThan(0);
    expect(occluderRadiusForShot('flyover')).toBeGreaterThan(0);
    expect(occluderRadiusForShot('poi_orbit')).toBeGreaterThan(0);
    expect(occluderRadiusForShot('hotspot')).toBeGreaterThan(0);
    expect(occluderRadiusForShot('overview')).toBeNull();
    expect(occluderRadiusForShot('heatmap')).toBeNull();
    expect(occluderRadiusForShot('driver')).toBeNull();
  });
});
