/** Message protocol between the UI thread and the network simulation worker (#47). */
import { cycleToTimeProfile, type DemandCycle } from '../lib/demandCycle';

export interface NetworkSimSettings {
  /** Network package v1 as JSON text. */
  packageJson: string;
  /** Simulation config (sim-core/README.md), JSON text. */
  configJson: string;
  seed: number;
}

export type ToNetworkWorker =
  | { type: 'init'; settings: NetworkSimSettings }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'speed'; factor: number }
  | { type: 'demand'; node: string; vehiclesPerHour: number }
  /** Live global demand scale (0.0–5.0) without resetting the simulation. */
  | { type: 'demandScale'; scale: number }
  /** Live 24h dynamic demand cycle (`TimeProfile` JSON, or null to revert to road-class/scenario curves). */
  | { type: 'demandCycle'; profileJson: string | null }
  /** Requests the run results (summary + all retained lane-cell buckets) for saving (#61, #73). */
  | { type: 'results' }
  /** Frames carry this vehicle's `VehicleInfo` from now on (null stops it, #125). */
  | { type: 'watch'; vehicle: number | null }
  /** Debug snapshot of a vehicle, link, lane or junction (#129), answered with `debug`. */
  | { type: 'debug'; requestId: number; kind: DebugKind; id: string; lane: number }
  | { type: 'dispose' };

export type DebugKind = 'vehicle' | 'link' | 'lane' | 'node' | 'world';

export type SignalControlMode = 'smart' | 'actuated' | 'fixed';

export type PhaseRole = 'main' | 'secondary' | 'turn';

export type SignalStage = 'green' | 'amber' | 'allRed';

export interface DetectorTelemetry {
  linkId: string;
  laneIndex: number;
  phaseIndex: number;
  isTurnLane: boolean;
  occupied: boolean;
  vehiclesInZone: number;
  queueVehicles: number;
  queueMeters: number;
  fillRatio: number;
  maxWait: number;
  detectorLength: number;
}

export interface PhaseTelemetry {
  index: number;
  role: PhaseRole;
  active: boolean;
  hasCall: boolean;
  queueVehicles: number;
  maxFillRatio: number;
  maxWait: number;
  plannedGreen: number;
  groups: string[];
}

export interface SmartSignalTelemetry {
  id: string;
  nodes: string[];
  position: [number, number, number];
  mode: SignalControlMode;
  phaseIndex: number;
  phaseCount: number;
  phaseRole: PhaseRole;
  stage: SignalStage;
  elapsed: number;
  minGreen: number;
  effectiveMaxGreen: number;
  estimatedSwitchIn: number | null;
  nextPhaseIndex: number;
  decisionReason: string;
  switches: number;
  gapOuts: number;
  maxOuts: number;
  skippedPhases: number;
  phases: PhaseTelemetry[];
  detectors: DetectorTelemetry[];
}

export type SimLogKind = 'signalSwitch' | 'spillbackAlert' | 'forcedEntry' | 'stuckRemoved' | 'stranded' | 'demandChanged';

export interface SimLogEntry {
  seq: number;
  step: number;
  time: number;
  kind: SimLogKind;
  details: Record<string, unknown>;
}

/** A navigation event of a vehicle (#129). */
export interface VehicleEvent {
  time: number;
  link: string;
  /** `accepted` / `ignored` navi proposal, `commuter` re-plan, `missedTurn`. */
  kind: 'accepted' | 'ignored' | 'commuter' | 'missedTurn';
  /** Estimated seconds saved by the proposed route. */
  gain: number;
  /** Route proposed or taken from `link` on. */
  route: string[];
}

/** One vehicle as reported by sim-core `vehicleJson()` (#125). */
export interface VehicleInfo {
  id: number;
  vehicleType: string;
  class: string;
  length: number;
  width: number;
  height: number;
  weight: number;
  depart: number;
  travelTime: number;
  distance: number;
  speed: number;
  speedLimit: number;
  lostTime: number;
  stoppedTime: number;
  stops: number;
  waiting: number;
  link: string;
  onConnector: boolean;
  route: string[];
  routePos: number;
  familiar: boolean;
  /** Navigation device and the probability its proposals are followed (#129). */
  navi: boolean;
  compliance: number;
  /** Links driven so far, the current one last. */
  trail: string[];
  /** Route at insertion. */
  originalRoute: string[];
  events: VehicleEvent[];
}

/** Statistics reported by sim-core `statsJson()`. */
export interface SimStats {
  time: number;
  spawned: number;
  arrived: number;
  active: number;
  waitingToEnter: number;
  rerouted: number;
  stranded: number;
  unroutable: number;
  laneChanges: number;
  forcedEntries: number;
  meanTravelTime: number;
  meanSpeed: number;
  /** Present when pedestrians run (ADR-0020). */
  pedestrians?: { served: number; waiting: number; crossing: number; meanDelay: number };
  [key: string]: unknown;
}

export interface NetworkFrame {
  type: 'frame';
  time: number;
  /** Simulated time of day in seconds (start time of the scenario + elapsed). */
  timeOfDay: number;
  /** Packed vehicles, NETWORK_SNAPSHOT_STRIDE floats each; null when shared memory is used (#79). */
  snapshot: Float32Array | null;
  vehicles: number;
  /** One aspect per signal group (0 red, 1 amber, 2 green), order of `ready.signalGroupIds`. */
  signals: Uint8Array;
  stats: SimStats | null;
  /** Pedestrians at crossings (`pedestrianSnapshot()`, 5 floats each, ADR-0020); absent without crossings. */
  pedestrians?: Float32Array;
  /** The watched vehicle (#125): its state, or null once it left; absent when none is watched. */
  vehicle?: VehicleInfo | null;
  /** Smart City signal cluster telemetry (sent alongside stats frames). */
  smartSignals?: SmartSignalTelemetry[];
  /** Latest structured simulation event log (sent alongside stats frames). */
  simLog?: SimLogEntry[];
  /** Current state checksum hex (sent alongside stats frames for reproducibility). */
  checksum?: string;
  /** Current effective demand factor at `timeOfDay` (cycle/curve × global scale). */
  demandFactor?: number;
}

export type FromNetworkWorker =
  | { type: 'ready'; timeStep: number; signalGroupIds: string[]; entries: string[] }
  | NetworkFrame
  /** Newly finished lane-cell buckets (`lane-cells-v1`, #59/#60). */
  | { type: 'cells'; blob: ArrayBuffer }
  /** Run results: sim-core summary JSON and the lane-cell history. */
  | { type: 'results'; summaryJson: string; cells: ArrayBuffer; time: number }
  /** Answer to a `debug` request: the snapshot as JSON text, or an error. */
  | { type: 'debug'; requestId: number; json: string | null; error: string | null }
  /** A (new) shared snapshot buffer; frames then carry no snapshot copy (see snapshotBuffer.ts). */
  | { type: 'buffer'; buffer: SharedArrayBuffer }
  | { type: 'error'; message: string };

export const NETWORK_SNAPSHOT_STRIDE = 9;

export const VEHICLE_FLAGS = { braking: 1, waiting: 2, changingLane: 4, inJunction: 8, holding: 16, dwelling: 32 } as const;

export const VEHICLE_CLASSES = ['car', 'van', 'truck', 'bus', 'motorcycle'] as const;
export type VehicleClassName = (typeof VEHICLE_CLASSES)[number];

/** Rendered width and height per class id (length comes from the snapshot). */
export const VEHICLE_DIMENSIONS: Record<VehicleClassName, { width: number; height: number }> = {
  car: { width: 1.8, height: 1.45 },
  van: { width: 2.0, height: 2.2 },
  truck: { width: 2.5, height: 3.4 },
  bus: { width: 2.55, height: 3.1 },
  motorcycle: { width: 0.8, height: 1.4 },
};

export interface VehicleView {
  x: number;
  y: number;
  z: number;
  heading: number;
  speed: number;
  length: number;
  vehicleClass: VehicleClassName;
  flags: number;
  id: number;
}

export function vehicleCount(snapshot: Float32Array): number {
  if (snapshot.length % NETWORK_SNAPSHOT_STRIDE !== 0) {
    throw new Error(`Snapshot length ${snapshot.length} is not a multiple of ${NETWORK_SNAPSHOT_STRIDE}`);
  }
  return snapshot.length / NETWORK_SNAPSHOT_STRIDE;
}

export function readVehicle(snapshot: Float32Array, index: number): VehicleView {
  const o = index * NETWORK_SNAPSHOT_STRIDE;
  const classId = Math.round(snapshot[o + 6]!);
  return {
    x: snapshot[o]!,
    y: snapshot[o + 1]!,
    z: snapshot[o + 2]!,
    heading: snapshot[o + 3]!,
    speed: snapshot[o + 4]!,
    length: snapshot[o + 5]!,
    vehicleClass: VEHICLE_CLASSES[classId] ?? 'car',
    flags: Math.round(snapshot[o + 7]!),
    id: Math.round(snapshot[o + 8]!),
  };
}

/** Colour of a bus (#85): violet, lighter while dwelling at a stop, so buses stand out from traffic. */
export function busColor(flags: number): [number, number, number] {
  return flags & VEHICLE_FLAGS.dwelling ? [0.8, 0.6, 0.95] : [0.55, 0.27, 0.78];
}

/** Colour of a vehicle: red when braking or holding, otherwise green→yellow by speed (km/h bands). */
export function vehicleColor(v: Pick<VehicleView, 'speed' | 'flags'>): [number, number, number] {
  if (v.flags & (VEHICLE_FLAGS.braking | VEHICLE_FLAGS.holding)) return [0.86, 0.18, 0.16];
  const kmh = v.speed * 3.6;
  if (kmh < 10) return [0.93, 0.45, 0.13];
  if (kmh < 30) return [0.96, 0.78, 0.2];
  return [0.2, 0.62, 0.86];
}

/**
 * Simulation config from UI settings and an optional scenario demand (#115). Without a scenario the
 * sim core's road-class profiles drive the boundary demand. `demandScale` is resolved by the worker.
 */
export function buildConfig(
  options: {
    demandScale: number;
    truckShare: number;
    heterogeneity: number;
    signalMode?: SignalControlMode;
    priorityBias?: number;
    demandCycle?: DemandCycle;
    startTimeOfDay?: number | null;
  },
  scenarioDemand?: unknown,
): string {
  const base: Record<string, unknown> =
    scenarioDemand && typeof scenarioDemand === 'object' && !Array.isArray(scenarioDemand) ? structuredClone(scenarioDemand as Record<string, unknown>) : {};
  if (!('vehicleMix' in base)) {
    const truck = clamp(options.truckShare, 0, 0.5);
    base.vehicleMix = { car: Math.max(0, 0.9 - truck), van: 0.07, truck, motorcycle: 0.03 };
    base.heterogeneity = clamp(options.heterogeneity, 0, 0.5);
  }
  base.demandScale = clamp(options.demandScale, 0, 500) / 100;
  if (typeof options.startTimeOfDay === 'number' && Number.isFinite(options.startTimeOfDay)) {
    base.startTimeOfDay = clamp(Math.floor(options.startTimeOfDay), 0, 86_399);
  }
  const cycleProfile = cycleToTimeProfile(options.demandCycle);
  if (cycleProfile) {
    base.demandCycleProfile = cycleProfile;
  }
  if (options.signalMode && options.signalMode !== 'fixed') {
    const existing =
      base.signalControl && typeof base.signalControl === 'object' && !Array.isArray(base.signalControl)
        ? (base.signalControl as Record<string, unknown>)
        : {};
    base.signalControl = {
      ...existing,
      actuated: true,
      mode: options.signalMode,
      priorityBias: clamp(options.priorityBias ?? 1.25, 0.5, 2.0),
      detectorLength: typeof existing.detectorLength === 'number' ? existing.detectorLength : 35,
      turnMaxGreen: typeof existing.turnMaxGreen === 'number' ? existing.turnMaxGreen : 20,
    };
  }
  return JSON.stringify(base);
}

/** Entry nodes of a package: boundary nodes with at least one outgoing link. */
export function entryNodes(pkg: { nodes: readonly { id: string; control: string }[]; links: readonly { from: string }[] }): string[] {
  const from = new Set(pkg.links.map((l) => l.from));
  return pkg.nodes.filter((n) => n.control === 'boundary' && from.has(n.id)).map((n) => n.id);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
