import type { VehiclePose } from './driverView';
import type { RtsCameraState } from './rtsCamera';
import type { NetworkPackage, Vec3 } from '../network/types';

/** Cinematic shot categories orchestrated by the autonomous Kiosk Showcase Director. */
export type ShowcaseShotKind =
  | 'overview'
  | 'poi_orbit'
  | 'driver'
  | 'chase'
  | 'flyover'
  | 'heatmap'
  | 'hotspot';

export type PoiCategory = 'signal' | 'roundabout' | 'bridge' | 'interchange' | 'transit';

/** An automatically discovered Point of Interest in package ENU metres. */
export interface ShowcasePoi {
  id: string;
  category: PoiCategory;
  title: string;
  subtitle: string;
  /** Package ENU position `[east, north, z]`. */
  position: Vec3;
  /** Suggested orbit distance in metres. */
  distance: number;
  /** Visual interest weight (higher = picked more eagerly). */
  priority: number;
}

/** A major road corridor suitable for low-altitude sweeping flyover shots. */
export interface ShowcaseCorridor {
  id: string;
  title: string;
  points: readonly Vec3[];
  length: number;
}

/** Pre-extracted spatial catalogue of a loaded network for the Showcase Director. */
export interface ShowcaseCatalogue {
  center: [east: number, north: number];
  radius: number;
  pois: ShowcasePoi[];
  corridors: ShowcaseCorridor[];
}

/** Active shot managed by the director. */
export interface ShowcaseShot {
  id: number;
  kind: ShowcaseShotKind;
  badge: string;
  title: string;
  subtitle: string;
  /** Planned real-time duration of this shot in seconds. */
  durationSec: number;
  /** Desired playback speed multiplier for this shot (`1` for onboard/chase, `2` for aerials). */
  recommendedSpeed: number;
  /** Whether the traffic heatmap overlay should be turned on for this shot. */
  showHeatmap: boolean;
  /** Whether Smart City signal sensor beacons should be highlighted for this shot. */
  showSmartSignals: boolean;
  /** Vehicle id for `driver` or `chase` shots. */
  vehicleId?: number;
  /** Target centre in scene coordinates `[x = east, z = -north]` for orbiting shots. */
  orbitTarget?: [number, number];
  orbitDistance?: number;
  orbitPitch?: number;
  orbitStartYaw?: number;
  /** Yaw angular velocity in rad/s. */
  orbitYawRate?: number;
  /** Corridor polyline in ENU for `flyover` shots. */
  corridor?: readonly Vec3[];
  /** Flyover distance from corridor focus point. */
  flyoverDistance?: number;
  flyoverPitch?: number;
}

export interface ShowcasePlanContext {
  catalogue: ShowcaseCatalogue;
  vehicles: readonly VehiclePose[];
  recentShotKinds: readonly ShowcaseShotKind[];
  recentPoiIds: readonly string[];
  recentVehicleIds: readonly number[];
  recentCorridorIds: readonly string[];
  shotIndex: number;
  seed: number;
  networkTitle: string;
}

const SHOT_SEQUENCE: readonly ShowcaseShotKind[] = [
  'overview',
  'poi_orbit',
  'driver',
  'flyover',
  'chase',
  'heatmap',
  'poi_orbit',
  'driver',
  'hotspot',
];

const MAJOR_CLASSES = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link']);

function polylineLength(points: readonly Vec3[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
  }
  return total;
}

function polylineMidpoint(points: readonly Vec3[]): Vec3 {
  if (points.length === 0) return [0, 0, 0];
  if (points.length === 1) return points[0]!;
  const half = polylineLength(points) / 2;
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (acc + seg >= half && seg > 1e-6) {
      const t = (half - acc) / seg;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    }
    acc += seg;
  }
  return points[Math.floor(points.length / 2)]!;
}

/** Samples a point and planar unit forward direction at normalized progress `u` in `[0, 1]` along an ENU polyline. */
export function sampleCorridor(points: readonly Vec3[], u: number): { point: Vec3; dir: [number, number] } {
  if (points.length === 0) return { point: [0, 0, 0], dir: [1, 0] };
  if (points.length === 1) return { point: points[0]!, dir: [1, 0] };
  const clamped = Math.max(0, Math.min(1, u));
  const total = polylineLength(points);
  if (total < 1e-6) return { point: points[0]!, dir: [1, 0] };
  const target = clamped * total;
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const seg = Math.hypot(dx, dy);
    if (acc + seg >= target || i === points.length - 1) {
      const t = seg > 1e-6 ? Math.max(0, Math.min(1, (target - acc) / seg)) : 0;
      const dir: [number, number] = seg > 1e-6 ? [dx / seg, dy / seg] : [1, 0];
      return {
        point: [a[0] + dx * t, a[1] + dy * t, a[2] + (b[2] - a[2]) * t],
        dir,
      };
    }
    acc += seg;
  }
  return { point: points.at(-1)!, dir: [1, 0] };
}

/**
 * Discovers interesting POIs (Smart City signalised junctions, roundabouts, bridges, motorway
 * interchanges, transit/crossing hubs) and major flyover corridors from any loaded network package.
 */
export function extractShowcaseLocations(pkg: NetworkPackage): ShowcaseCatalogue {
  let minE = Infinity;
  let maxE = -Infinity;
  let minN = Infinity;
  let maxN = -Infinity;

  const nodeNames = new Map<string, Set<string>>();
  const nodeDegree = new Map<string, number>();
  const nodeHasMajor = new Map<string, boolean>();

  for (const link of pkg.links) {
    for (const p of link.geometry) {
      if (p[0] < minE) minE = p[0];
      if (p[0] > maxE) maxE = p[0];
      if (p[1] < minN) minN = p[1];
      if (p[1] > maxN) maxN = p[1];
    }
    for (const nid of [link.from, link.to]) {
      nodeDegree.set(nid, (nodeDegree.get(nid) ?? 0) + 1);
      if (MAJOR_CLASSES.has(link.roadClass)) nodeHasMajor.set(nid, true);
      if (link.name) {
        let names = nodeNames.get(nid);
        if (!names) {
          names = new Set<string>();
          nodeNames.set(nid, names);
        }
        names.add(link.name);
      }
    }
  }

  if (!Number.isFinite(minE)) {
    minE = -100;
    maxE = 100;
    minN = -100;
    maxN = 100;
  }

  const center: [number, number] = [(minE + maxE) / 2, (minN + maxN) / 2];
  const radius = Math.max(80, Math.hypot(maxE - minE, maxN - minN) / 2);

  const labelForNode = (nodeId: string, fallback: string): string => {
    const names = [...(nodeNames.get(nodeId) ?? [])].slice(0, 2);
    return names.length > 0 ? names.join(' / ') : fallback;
  };

  const rawPois: ShowcasePoi[] = [];

  for (const node of pkg.nodes) {
    const deg = nodeDegree.get(node.id) ?? 0;
    const pos: Vec3 = [node.x, node.y, node.z];
    if (node.control === 'signal') {
      rawPois.push({
        id: `poi:signal:${node.id}`,
        category: 'signal',
        title: labelForNode(node.id, 'Smart Signal Junction'),
        subtitle: 'Adaptive smart traffic signals',
        position: pos,
        distance: 135,
        priority: 100 + deg * 5,
      });
    } else if (node.control === 'roundabout') {
      rawPois.push({
        id: `poi:roundabout:${node.id}`,
        category: 'roundabout',
        title: labelForNode(node.id, 'Roundabout'),
        subtitle: 'Circular junction flow',
        position: pos,
        distance: 155,
        priority: 85 + deg * 4,
      });
    } else if (deg >= 3 && nodeHasMajor.get(node.id)) {
      rawPois.push({
        id: `poi:interchange:${node.id}`,
        category: 'interchange',
        title: labelForNode(node.id, 'Highway Interchange'),
        subtitle: 'Merge & diverging ramps',
        position: pos,
        distance: 175,
        priority: 72 + deg * 3,
      });
    }
  }

  for (const link of pkg.links) {
    if (link.structure === 'bridge' && link.geometry.length >= 2) {
      const len = polylineLength(link.geometry);
      if (len >= 25) {
        rawPois.push({
          id: `poi:bridge:${link.id}`,
          category: 'bridge',
          title: link.name ? `${link.name} Bridge` : 'Bridge Overpass',
          subtitle: 'Grade-separated crossing',
          position: polylineMidpoint(link.geometry),
          distance: Math.max(130, Math.min(220, len * 1.6)),
          priority: 68 + Math.min(20, len / 10),
        });
      }
    }
  }

  if (pkg.transitLines) {
    for (const line of pkg.transitLines) {
      for (const stop of line.stops) {
        const link = pkg.links.find((l) => l.id === stop.link);
        if (!link || link.geometry.length < 2) continue;
        const len = polylineLength(link.geometry);
        const u = len > 1e-6 ? Math.max(0, Math.min(1, stop.pos / len)) : 0.5;
        const { point } = sampleCorridor(link.geometry, u);
        rawPois.push({
          id: `poi:transit:${stop.id}`,
          category: 'transit',
          title: stop.name || 'Transit Stop',
          subtitle: line.ref ? `Transit Line ${line.ref}` : 'Public transport hub',
          position: point,
          distance: 120,
          priority: 64,
        });
      }
    }
  }

  // Sort by visual richness and deduplicate nearby POIs (< 55 m apart) so the tour covers diverse spots.
  rawPois.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const pois: ShowcasePoi[] = [];
  for (const poi of rawPois) {
    if (pois.length >= 14) break;
    const tooClose = pois.some(
      (existing) => Math.hypot(existing.position[0] - poi.position[0], existing.position[1] - poi.position[1]) < 55,
    );
    if (!tooClose) pois.push(poi);
  }

  // Build flyover corridors from the longest major links (deduplicating opposite carriageways by name/proximity).
  const candidateLinks = pkg.links
    .filter((l) => l.structure !== 'tunnel' && l.layer >= 0 && l.geometry.length >= 2)
    .map((l) => ({
      link: l,
      length: polylineLength(l.geometry),
      score: polylineLength(l.geometry) * (MAJOR_CLASSES.has(l.roadClass) ? 1.8 : 1.0) + l.lanes.length * 40,
    }))
    .filter((c) => c.length >= 90)
    .sort((a, b) => b.score - a.score || a.link.id.localeCompare(b.link.id));

  const corridors: ShowcaseCorridor[] = [];
  for (const cand of candidateLinks) {
    if (corridors.length >= 8) break;
    const mid = polylineMidpoint(cand.link.geometry);
    const dup = corridors.some((c) => {
      const cm = polylineMidpoint(c.points);
      return Math.hypot(cm[0] - mid[0], cm[1] - mid[1]) < 85;
    });
    if (!dup) {
      corridors.push({
        id: `corridor:${cand.link.id}`,
        title: cand.link.name || `${cand.link.roadClass.replace(/_/g, ' ')} corridor`,
        points: cand.link.geometry,
        length: cand.length,
      });
    }
  }

  return { center, radius, pois, corridors };
}

/**
 * Picks a lively, visually engaging vehicle for Driver View or Chase Cam, preferring moving vehicles
 * near the interior of the map and rotating across IDs and vehicle classes.
 */
export function pickShowcaseVehicle(
  vehicles: readonly VehiclePose[],
  catalogue: ShowcaseCatalogue,
  recentIds: readonly number[],
  shotIndex: number,
): VehiclePose | null {
  if (vehicles.length === 0) return null;
  const recentSet = new Set(recentIds.slice(-6));
  const preferHeavy = shotIndex % 3 === 0;
  let best: VehiclePose | null = null;
  let bestScore = -Infinity;

  for (const v of vehicles) {
    let score = 0;
    // Strongly prefer vehicles that are actively moving (not stuck at an edge or stopped).
    if (v.speed >= 6) score += 50 + Math.min(35, v.speed * 1.4);
    else if (v.speed >= 2) score += 25 + v.speed * 4;
    else score += v.speed * 2;

    if (!recentSet.has(v.id)) score += 45;

    // Prefer vehicles well inside the network so they stay on-screen for the full shot.
    const distFromCenter = Math.hypot(v.x - catalogue.center[0], v.y - catalogue.center[1]);
    const normDist = distFromCenter / Math.max(100, catalogue.radius);
    score += Math.max(0, 1 - normDist) * 25;

    // Sprinkle variety across buses, trucks and vans so cockpit height & feel vary.
    if (preferHeavy && (v.vehicleClass === 'truck' || v.vehicleClass === 'bus' || v.vehicleClass === 'van')) {
      score += 18;
    }

    // Deterministic tie-break rotating by shotIndex.
    score += ((v.id * 2654435761 + shotIndex * 1013904223) % 97) * 0.05;

    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}

/** Finds the densest active cluster of vehicles on an 80 m grid for a dynamic Live Traffic Hotspot orbit. */
export function findTrafficHotspot(vehicles: readonly VehiclePose[]): { east: number; north: number; count: number } | null {
  if (vehicles.length < 3) return null;
  const cellSize = 80;
  const buckets = new Map<string, { sumE: number; sumN: number; count: number }>();
  for (const v of vehicles) {
    const cx = Math.floor(v.x / cellSize);
    const cy = Math.floor(v.y / cellSize);
    const key = `${cx},${cy}`;
    const b = buckets.get(key);
    if (b) {
      b.sumE += v.x;
      b.sumN += v.y;
      b.count += 1;
    } else {
      buckets.set(key, { sumE: v.x, sumN: v.y, count: 1 });
    }
  }
  let best: { sumE: number; sumN: number; count: number } | null = null;
  for (const b of buckets.values()) {
    if (!best || b.count > best.count) best = b;
  }
  if (!best || best.count < 2) return null;
  return { east: best.sumE / best.count, north: best.sumN / best.count, count: best.count };
}

function vehicleClassLabel(cls: VehiclePose['vehicleClass']): string {
  switch (cls) {
    case 'truck':
      return 'Truck';
    case 'bus':
      return 'Bus';
    case 'van':
      return 'Van';
    case 'motorcycle':
      return 'Motorcycle';
    default:
      return 'Car';
  }
}

/** Plans the next diverse cinematic shot based on the current network catalogue and live traffic state. */
export function planNextShot(ctx: ShowcasePlanContext): ShowcaseShot {
  const { catalogue, vehicles, shotIndex, networkTitle } = ctx;
  const desired = SHOT_SEQUENCE[shotIndex % SHOT_SEQUENCE.length]!;
  const startYaw = ((shotIndex * 1.15) % (Math.PI * 2)) - Math.PI;
  const yawSign = shotIndex % 2 === 0 ? 1 : -1;

  const makeOverview = (heatmap: boolean): ShowcaseShot => {
    const dist = Math.max(260, Math.min(1800, catalogue.radius * 1.85));
    return {
      id: shotIndex + 1,
      kind: heatmap ? 'heatmap' : 'overview',
      badge: heatmap ? 'TRAFFIC HEATMAP' : 'AERIAL OVERVIEW',
      title: heatmap ? `Live Density · ${networkTitle}` : networkTitle,
      subtitle: heatmap ? 'Real-time speed & congestion overlay' : `Wide orbital panorama · Seed #${ctx.seed}`,
      durationSec: heatmap ? 13 : 14,
      recommendedSpeed: 2,
      showHeatmap: heatmap,
      showSmartSignals: !heatmap,
      orbitTarget: [catalogue.center[0], -catalogue.center[1]],
      orbitDistance: dist,
      orbitPitch: heatmap ? 0.88 : 0.64,
      orbitStartYaw: startYaw,
      orbitYawRate: 0.085 * yawSign,
    };
  };

  if (desired === 'driver' || desired === 'chase') {
    const v = pickShowcaseVehicle(vehicles, catalogue, ctx.recentVehicleIds, shotIndex);
    if (v) {
      if (desired === 'driver') {
        return {
          id: shotIndex + 1,
          kind: 'driver',
          badge: 'DRIVER CAM',
          title: `Driver View · #${v.id} (${vehicleClassLabel(v.vehicleClass)})`,
          subtitle: 'First-person cockpit with artificial horizon',
          durationSec: 14,
          recommendedSpeed: 1,
          showHeatmap: false,
          showSmartSignals: true,
          vehicleId: v.id,
        };
      }
      return {
        id: shotIndex + 1,
        kind: 'chase',
        badge: 'CHASE CAM',
        title: `Tracking · #${v.id} (${vehicleClassLabel(v.vehicleClass)})`,
        subtitle: 'Low-angle dynamic vehicle pursuit',
        durationSec: 13,
        recommendedSpeed: 1,
        showHeatmap: false,
        showSmartSignals: true,
        vehicleId: v.id,
        orbitTarget: [v.x, -v.y],
        orbitDistance: 78,
        orbitPitch: 0.48,
        orbitStartYaw: Math.PI / 2 - v.heading + 0.35 * yawSign,
        orbitYawRate: 0.09 * yawSign,
      };
    }
  }

  if (desired === 'flyover' && catalogue.corridors.length > 0) {
    const recentSet = new Set(ctx.recentCorridorIds.slice(-3));
    const corridor =
      catalogue.corridors.find((c) => !recentSet.has(c.id)) ??
      catalogue.corridors[shotIndex % catalogue.corridors.length]!;
    return {
      id: shotIndex + 1,
      kind: 'flyover',
      badge: 'CORRIDOR FLYOVER',
      title: corridor.title,
      subtitle: 'Low-altitude sweeping corridor pass',
      durationSec: 14,
      recommendedSpeed: 2,
      showHeatmap: false,
      showSmartSignals: true,
      corridor: corridor.points,
      flyoverDistance: Math.max(95, Math.min(180, corridor.length * 0.35)),
      flyoverPitch: 0.46,
    };
  }

  if (desired === 'hotspot') {
    const hotspot = findTrafficHotspot(vehicles);
    if (hotspot) {
      return {
        id: shotIndex + 1,
        kind: 'hotspot',
        badge: 'LIVE HOTSPOT',
        title: `Active Traffic Cluster (${hotspot.count} vehicles)`,
        subtitle: 'Auto-detected busiest live road zone',
        durationSec: 12,
        recommendedSpeed: 2,
        showHeatmap: false,
        showSmartSignals: true,
        orbitTarget: [hotspot.east, -hotspot.north],
        orbitDistance: 145,
        orbitPitch: 0.58,
        orbitStartYaw: startYaw,
        orbitYawRate: 0.14 * yawSign,
      };
    }
  }

  if (desired === 'heatmap') {
    return makeOverview(true);
  }

  if ((desired === 'poi_orbit' || desired === 'driver' || desired === 'chase' || desired === 'hotspot') && catalogue.pois.length > 0) {
    const recentSet = new Set(ctx.recentPoiIds.slice(-4));
    const poi = catalogue.pois.find((p) => !recentSet.has(p.id)) ?? catalogue.pois[shotIndex % catalogue.pois.length]!;
    return {
      id: shotIndex + 1,
      kind: 'poi_orbit',
      badge: poi.category === 'signal' ? 'SMART JUNCTION' : 'POI ORBIT',
      title: poi.title,
      subtitle: poi.subtitle,
      durationSec: 13,
      recommendedSpeed: 2,
      showHeatmap: false,
      showSmartSignals: true,
      orbitTarget: [poi.position[0], -poi.position[1]],
      orbitDistance: poi.distance,
      orbitPitch: poi.category === 'bridge' ? 0.48 : 0.62,
      orbitStartYaw: startYaw,
      orbitYawRate: 0.14 * yawSign,
    };
  }

  return makeOverview(false);
}

function wrapAngleDiff(a: number): number {
  let d = a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Smooth cubic ease-in-out interpolation between two RTS camera states. */
export function blendCameraState(from: RtsCameraState, to: RtsCameraState, t: number): RtsCameraState {
  const u = Math.max(0, Math.min(1, t));
  const ease = u * u * (3 - 2 * u);
  return {
    target: [
      from.target[0] + (to.target[0] - from.target[0]) * ease,
      from.target[1] + (to.target[1] - from.target[1]) * ease,
    ],
    distance: from.distance + (to.distance - from.distance) * ease,
    yaw: from.yaw + wrapAngleDiff(to.yaw - from.yaw) * ease,
    pitch: from.pitch + (to.pitch - from.pitch) * ease,
  };
}

/**
 * Evaluates the target RTS camera state at `elapsedSec` into an aerial / chase shot.
 * Returns `null` for `driver` shots (which use the first-person Driver View camera directly)
 * or if a `chase` vehicle has left the network.
 */
export function evaluateShotCamera(
  shot: ShowcaseShot,
  elapsedSec: number,
  vehiclePose?: VehiclePose | null,
): RtsCameraState | null {
  if (shot.kind === 'driver') return null;

  if (shot.kind === 'chase') {
    if (!vehiclePose) return null;
    // Camera yaw = 0 looks north; ENU heading = 0 faces east -> align behind vehicle with subtle sweep.
    const behindYaw = Math.PI / 2 - vehiclePose.heading + Math.sin(elapsedSec * 0.25) * 0.45;
    return {
      target: [vehiclePose.x, -vehiclePose.y],
      distance: shot.orbitDistance ?? 78,
      yaw: behindYaw,
      pitch: shot.orbitPitch ?? 0.48,
    };
  }

  if (shot.kind === 'flyover' && shot.corridor && shot.corridor.length >= 2) {
    const progress = Math.max(0, Math.min(1, elapsedSec / Math.max(1, shot.durationSec)));
    // Gentle ease-in-out across 12%..88% of the corridor so we stay cleanly inside the road span.
    const u = 0.12 + 0.76 * (progress * progress * (3 - 2 * progress));
    const { point, dir } = sampleCorridor(shot.corridor, u);
    const heading = Math.atan2(dir[1], dir[0]);
    // Slight oblique angle (~28°) off the corridor axis for dramatic 3D depth.
    const yaw = Math.PI / 2 - heading + 0.48;
    return {
      target: [point[0], -point[1]],
      distance: shot.flyoverDistance ?? 125,
      yaw,
      pitch: shot.flyoverPitch ?? 0.46,
    };
  }

  const target = shot.orbitTarget ?? [0, 0];
  const distance = shot.orbitDistance ?? 400;
  const pitch = shot.orbitPitch ?? 0.65;
  const yaw = (shot.orbitStartYaw ?? 0) + (shot.orbitYawRate ?? 0.1) * elapsedSec;
  return { target, distance, yaw, pitch };
}

/** Detects `?kiosk=1` or `?showcase=1` (case-insensitive) in a URL search string. */
export function isKioskQuery(search: string): boolean {
  const params = new URLSearchParams(search);
  const raw = params.get('kiosk') ?? params.get('showcase');
  if (raw === null) return false;
  return raw === '' || raw === '1' || raw.toLowerCase() === 'true';
}
