import { describe, expect, it } from 'vitest';
import { compassCardinal, DRIVER_EYE_HEIGHT, headingToCompassDeg, stepDriverView, wrapAngle, type VehiclePose } from './driverView';

const car = (over: Partial<VehiclePose> = {}): VehiclePose => ({
  id: 7,
  x: 100,
  y: 50,
  z: 2,
  heading: 0, // east
  speed: 15,
  length: 4.5,
  vehicleClass: 'car',
  flags: 0,
  ...over,
});

describe('driverView', () => {
  it('converts ENU headings to compass bearings and cardinals', () => {
    expect(headingToCompassDeg(0)).toBeCloseTo(90, 5); // east
    expect(headingToCompassDeg(Math.PI / 2)).toBeCloseTo(0, 5); // north
    expect(headingToCompassDeg(Math.PI)).toBeCloseTo(270, 5); // west
    expect(headingToCompassDeg(-Math.PI / 2)).toBeCloseTo(180, 5); // south
    expect(compassCardinal(0)).toBe('N');
    expect(compassCardinal(90)).toBe('E');
    expect(compassCardinal(225)).toBe('SW');
    expect(wrapAngle(Math.PI * 1.5)).toBeCloseTo(-Math.PI / 2, 5);
  });

  it('places the ego camera at driver eye height looking forward along heading', () => {
    const { camera, telemetry } = stepDriverView(car(), null, 0.016);
    expect(camera.eye[0]).toBeGreaterThan(100); // forward towards +east
    expect(camera.eye[1]).toBeCloseTo(2 + DRIVER_EYE_HEIGHT.car, 3);
    expect(camera.eye[2]).toBeCloseTo(-50, 3);
    expect(camera.lookAt[0]).toBeGreaterThan(camera.eye[0] + 40);
    expect(telemetry.speedKmh).toBeCloseTo(54, 1);
    expect(telemetry.cardinal).toBe('E');
  });

  it('computes uphill pitch and cornering roll smoothly across steps', () => {
    const first = stepDriverView(car({ x: 0, y: 0, z: 0, heading: 0, speed: 15 }), null, 0.05);
    const second = stepDriverView(car({ x: 10, y: 0, z: 0.6, heading: 0.12, speed: 15 }), first.smoother, 0.1);
    expect(second.telemetry.pitchDeg).toBeGreaterThan(0);
    expect(second.telemetry.gradePercent).toBeGreaterThan(0);
    expect(second.telemetry.rollDeg).not.toBe(0);
  });

  it('rejects impossible single-frame 180° heading reversal outliers', () => {
    const first = stepDriverView(car({ x: 0, y: 0, z: 0, heading: 0, speed: 25 }), null, 0.016);
    const glitch = stepDriverView(car({ x: 0.4, y: 0, z: 0, heading: Math.PI, speed: 25 }), first.smoother, 0.016);
    expect(glitch.telemetry.headingDeg).toBeCloseTo(90, 2);
  });
});
