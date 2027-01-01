import type { VehicleClassName } from '../sim/networkProtocol';

/** Full instantaneous vehicle pose from the simulation snapshot (package ENU metres). */
export interface VehiclePose {
  id: number;
  x: number;
  y: number;
  z: number;
  /** Counter-clockwise from +east (radians). */
  heading: number;
  speed: number;
  length: number;
  vehicleClass: VehicleClassName;
  flags: number;
}

/** Smoothed driver-seat camera pose in Three.js scene coordinates (x=east, y=up, z=-north). */
export interface DriverCameraPose {
  eye: [number, number, number];
  lookAt: [number, number, number];
  /** Slight camera roll for realism (radians). */
  roll: number;
}

/** Live telemetry driving the Artificial Horizon & cockpit HUD. */
export interface DriverTelemetry {
  vehicleId: number;
  speedKmh: number;
  /** Compass bearing in degrees [0, 360): 0 = N, 90 = E, 180 = S, 270 = W. */
  headingDeg: number;
  cardinal: string;
  /** Road pitch angle in degrees (+ = climbing uphill, - = downhill). */
  pitchDeg: number;
  /** Simulated lateral roll/bank angle in degrees (+ = right turn lean). */
  rollDeg: number;
  /** Road grade in percent (`tan(pitch) * 100`). */
  gradePercent: number;
  flags: number;
  vehicleClass: VehicleClassName;
}

/** Far clipping plane (m) of the camera in driver view. */
export const DRIVER_CAMERA_FAR = 3500;

/**
 * Radius (m) of the sky dome around the driver: it has to lie inside the far clipping plane of the driver
 * camera, otherwise the renderer clips it away and only the corners of the sky are left.
 */
export const SKY_DOME_RADIUS = 2600;

/** Seated driver eye height above ground per vehicle class (m). */
export const DRIVER_EYE_HEIGHT: Record<VehicleClassName, number> = {
  car: 1.38,
  van: 1.9,
  truck: 2.65,
  bus: 2.55,
  motorcycle: 1.4,
};

/** Persistent smoothing state across animation frames for one driven vehicle. */
export interface DriverSmoother {
  vehicleId: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  pitchRad: number;
  rollRad: number;
  yawRate: number;
}

/** Wraps an angle difference into `[-π, π]`. */
export function wrapAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Converts ENU heading (rad, 0 = east, CCW) to compass degrees [0, 360) where 0 = north, CW. */
export function headingToCompassDeg(headingRad: number): number {
  const deg = (90 - (headingRad * 180) / Math.PI) % 360;
  return deg < 0 ? deg + 360 : deg;
}

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export function compassCardinal(deg: number): string {
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return CARDINALS[idx]!;
}

/**
 * Advances the smoothed driver ego-camera state by `dt` seconds and returns both the 3D camera
 * pose (with optional head look-around `lookYaw` / `lookPitch`) and the artificial horizon telemetry.
 */
export function stepDriverView(
  pose: VehiclePose,
  prev: DriverSmoother | null,
  dt: number,
  lookYaw = 0,
  lookPitch = 0,
): { smoother: DriverSmoother; camera: DriverCameraPose; telemetry: DriverTelemetry } {
  const safeDt = Math.max(0.004, Math.min(0.15, dt));
  let smoother: DriverSmoother;

  if (!prev || prev.vehicleId !== pose.id) {
    smoother = {
      vehicleId: pose.id,
      x: pose.x,
      y: pose.y,
      z: pose.z,
      heading: pose.heading,
      pitchRad: 0,
      rollRad: 0,
      yawRate: 0,
    };
  } else {
    const posAlpha = 1 - Math.exp(-safeDt * 18);
    const rotAlpha = 1 - Math.exp(-safeDt * 12);
    const attAlpha = 1 - Math.exp(-safeDt * 6);

    const dx = pose.x - prev.x;
    const dy = pose.y - prev.y;
    const dz = pose.z - prev.z;
    const ds = Math.hypot(dx, dy);
    const rawDHeading = wrapAngle(pose.heading - prev.heading);
    // Defense-in-depth: reject physically impossible single-frame reversals (> ~105° in < 100 ms).
    const dHeading = Math.abs(rawDHeading) > 1.8 && safeDt < 0.1 ? 0 : rawDHeading;

    const instPitch = ds > 0.05 ? Math.max(-0.35, Math.min(0.35, Math.atan2(dz, ds))) : prev.pitchRad * 0.96;
    const instYawRate = ds > 0.02 ? Math.max(-1.5, Math.min(1.5, dHeading / safeDt)) : 0;
    // Subtle cornering roll proportional to lateral acceleration (yawRate * speed).
    const latAccel = instYawRate * pose.speed;
    const targetRoll = Math.max(-0.22, Math.min(0.22, -latAccel * 0.032));

    smoother = {
      vehicleId: pose.id,
      x: prev.x + dx * posAlpha,
      y: prev.y + dy * posAlpha,
      z: prev.z + dz * posAlpha,
      heading: prev.heading + dHeading * rotAlpha,
      pitchRad: prev.pitchRad + (instPitch - prev.pitchRad) * attAlpha,
      rollRad: prev.rollRad + (targetRoll - prev.rollRad) * attAlpha,
      yawRate: prev.yawRate + (instYawRate - prev.yawRate) * attAlpha,
    };
  }

  const eyeHeight = DRIVER_EYE_HEIGHT[pose.vehicleClass];
  // Place camera just behind the windshield near the front of the vehicle.
  const forwardOffset = Math.max(0.3, pose.length * 0.24);
  const cosH = Math.cos(smoother.heading);
  const sinH = Math.sin(smoother.heading);
  const eyeEast = smoother.x + cosH * forwardOffset;
  const eyeNorth = smoother.y + sinH * forwardOffset;
  const eyeUp = smoother.z + eyeHeight;

  const viewYaw = smoother.heading + lookYaw;
  const viewPitch = Math.max(-0.45, Math.min(0.45, smoother.pitchRad + lookPitch - 0.03));
  const lookDist = 45;
  const horiz = lookDist * Math.cos(viewPitch);
  const targetEast = eyeEast + Math.cos(viewYaw) * horiz;
  const targetNorth = eyeNorth + Math.sin(viewYaw) * horiz;
  const targetUp = eyeUp + Math.sin(viewPitch) * lookDist;

  const headingDeg = headingToCompassDeg(smoother.heading);
  const pitchDeg = (smoother.pitchRad * 180) / Math.PI;
  const rollDeg = (smoother.rollRad * 180) / Math.PI;

  return {
    smoother,
    camera: {
      eye: [eyeEast, eyeUp, -eyeNorth],
      lookAt: [targetEast, targetUp, -targetNorth],
      roll: smoother.rollRad * 0.35,
    },
    telemetry: {
      vehicleId: pose.id,
      speedKmh: Math.max(0, pose.speed * 3.6),
      headingDeg,
      cardinal: compassCardinal(headingDeg),
      pitchDeg,
      rollDeg,
      gradePercent: Math.tan(smoother.pitchRad) * 100,
      flags: pose.flags,
      vehicleClass: pose.vehicleClass,
    },
  };
}
