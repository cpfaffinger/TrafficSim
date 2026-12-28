import { describe, expect, it } from 'vitest';
import { loadGoldenFixture } from '../test/goldenFixture';
import type { VehiclePose } from './driverView';
import {
  blendCameraState,
  evaluateShotCamera,
  extractShowcaseLocations,
  findTrafficHotspot,
  isKioskQuery,
  pickShowcaseVehicle,
  planNextShot,
  sampleCorridor,
} from './showcaseDirector';

const pose = (id: number, x: number, y: number, speed: number, vehicleClass: VehiclePose['vehicleClass'] = 'car'): VehiclePose => ({
  id,
  x,
  y,
  z: 0,
  heading: 0,
  speed,
  length: vehicleClass === 'truck' ? 12 : 4.5,
  vehicleClass,
  flags: 0,
});

describe('showcaseDirector', () => {
  const pkg = loadGoldenFixture();
  const catalogue = extractShowcaseLocations(pkg);

  it('extracts overview bounds, POIs (signal junctions, bridges) and flyover corridors from a package', () => {
    expect(catalogue.radius).toBeGreaterThan(100);
    expect(catalogue.pois.some((p) => p.category === 'signal')).toBe(true);
    expect(catalogue.pois.some((p) => p.category === 'bridge')).toBe(true);
    expect(catalogue.corridors.length).toBeGreaterThan(0);
  });

  it('picks moving interior vehicles and rotates away from recently featured ones', () => {
    const vehicles = [
      pose(1, 0, 0, 0.2), // almost stopped
      pose(2, 10, 5, 16, 'car'), // fast moving
      pose(3, -15, 0, 14, 'truck'), // fast moving heavy vehicle
    ];
    const first = pickShowcaseVehicle(vehicles, catalogue, [], 1);
    expect(first?.id).toBe(2);
    const second = pickShowcaseVehicle(vehicles, catalogue, [2], 3);
    expect(second?.id).toBe(3);
  });

  it('finds the densest live traffic hotspot cluster', () => {
    const vehicles = [
      pose(1, 10, 10, 8),
      pose(2, 20, 15, 7),
      pose(3, 25, 12, 6),
      pose(4, 300, 300, 20),
    ];
    const hot = findTrafficHotspot(vehicles);
    expect(hot).not.toBeNull();
    expect(hot!.count).toBe(3);
    expect(hot!.east).toBeCloseTo(18.33, 1);
  });

  it('cycles across overview, POI orbit, driver cam, flyover, chase cam, heatmap and hotspot shots', () => {
    const vehicles = [
      pose(10, 0, 0, 15, 'car'),
      pose(11, 5, 5, 14, 'truck'),
      pose(12, 8, 2, 12, 'bus'),
    ];
    const kinds = new Set<string>();
    for (let i = 0; i < 9; i++) {
      const shot = planNextShot({
        catalogue,
        vehicles,
        recentShotKinds: [],
        recentPoiIds: [],
        recentVehicleIds: [],
        recentCorridorIds: [],
        shotIndex: i,
        seed: 1,
        networkTitle: 'Test City',
      });
      kinds.add(shot.kind);
      if (shot.kind === 'driver') {
        expect(shot.recommendedSpeed).toBe(1);
        expect(shot.vehicleId).toBeDefined();
      }
      if (shot.kind === 'heatmap') {
        expect(shot.showHeatmap).toBe(true);
      }
    }
    expect(kinds).toEqual(new Set(['overview', 'poi_orbit', 'driver', 'flyover', 'chase', 'heatmap', 'hotspot']));
  });

  it('falls back gracefully from driver/chase to aerial shots when no vehicles are active yet', () => {
    const shot = planNextShot({
      catalogue,
      vehicles: [],
      recentShotKinds: [],
      recentPoiIds: [],
      recentVehicleIds: [],
      recentCorridorIds: [],
      shotIndex: 2, // driver slot
      seed: 1,
      networkTitle: 'Test City',
    });
    expect(shot.kind).not.toBe('driver');
    expect(shot.kind).not.toBe('chase');
    expect(evaluateShotCamera(shot, 2)).not.toBeNull();
  });

  it('evaluates smooth corridor flyovers, chase tracking and shortest-arc camera blending', () => {
    const corridor: [number, number, number][] = [
      [0, 0, 0],
      [200, 0, 0],
    ];
    const s0 = sampleCorridor(corridor, 0.25);
    const s1 = sampleCorridor(corridor, 0.75);
    expect(s0.point[0]).toBeCloseTo(50, 5);
    expect(s1.point[0]).toBeCloseTo(150, 5);

    const blended = blendCameraState(
      { target: [0, 0], distance: 400, yaw: Math.PI - 0.1, pitch: 0.6 },
      { target: [100, -100], distance: 200, yaw: -Math.PI + 0.1, pitch: 0.8 },
      0.5,
    );
    expect(blended.target[0]).toBeCloseTo(50, 5);
    expect(blended.distance).toBeCloseTo(300, 5);
    // Shortest arc across +-PI goes through PI rather than sweeping 350 degrees around 0.
    expect(Math.abs(blended.yaw)).toBeCloseTo(Math.PI, 4);
  });

  it('parses kiosk/showcase URL query flags', () => {
    expect(isKioskQuery('?kiosk=1')).toBe(true);
    expect(isKioskQuery('?showcase=true')).toBe(true);
    expect(isKioskQuery('?kiosk')).toBe(true);
    expect(isKioskQuery('?kiosk=0')).toBe(false);
    expect(isKioskQuery('')).toBe(false);
  });
});
