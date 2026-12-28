import * as THREE from 'three';
import type { VehiclePose } from '../lib/driverView';
import { toScene } from '../network/geo';
import type { NetworkPackage } from '../network/types';
import { busColor, NETWORK_SNAPSHOT_STRIDE, VEHICLE_CLASSES, VEHICLE_DIMENSIONS, vehicleColor } from '../sim/networkProtocol';
import { aspectColor, signalMarkers, type SignalMarker } from '../sim/signalMarkers';

/** Colour of the selected vehicle (#125). */
const SELECTED: [number, number, number] = [0.15, 0.55, 1];

/**
 * Live simulation overlay (#47): one InstancedMesh for all vehicles (unit box scaled per instance)
 * and one for signal heads. Capacity grows on demand; nothing is allocated per frame otherwise.
 */
export class SimulationLayer {
  readonly group = new THREE.Group();
  private vehicles: THREE.InstancedMesh;
  private signals: THREE.InstancedMesh | null = null;
  private markers: SignalMarker[] = [];
  /** Enlargement of vehicles when the camera is far away (#80). */
  vehicleScale = 1;
  tunnelPitch: ((x: number, y: number, z: number, heading: number) => number | null) | undefined;
  private readonly pitchRotation = new THREE.Quaternion();
  private readonly lateral = new THREE.Vector3(0, 0, 1);
  /** Vehicle drawn highlighted (#125). */
  selected: number | null = null;
  /** Vehicle hidden from rendering (e.g. ego vehicle in first-person driver view). */
  private _hiddenId: number | null = null;
  private last: Float32Array | null = null;
  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly color = new THREE.Color();
  private readonly box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  private readonly material = new THREE.MeshLambertMaterial();

  constructor() {
    this.vehicles = this.createVehicles(1024);
  }

  /** Prepares signal heads for a package; group order as reported by the sim core. */
  prepare(pkg: NetworkPackage, signalGroupIds: readonly string[]): void {
    this.disposeSignals();
    this.markers = signalMarkers(pkg, signalGroupIds);
    if (this.markers.length === 0) return;
    const sphere = new THREE.SphereGeometry(0.6, 10, 8);
    this.signals = new THREE.InstancedMesh(sphere, new THREE.MeshBasicMaterial(), this.markers.length);
    this.markers.forEach((m, i) => {
      this.matrix.makeTranslation(...toScene(m.position));
      this.signals!.setMatrixAt(i, this.matrix);
      this.signals!.setColorAt(i, this.color.setRGB(...aspectColor(0)));
    });
    this.group.add(this.signals);
  }

  get hiddenId(): number | null {
    return this._hiddenId;
  }

  set hiddenId(id: number | null) {
    if (this._hiddenId === id) return;
    this._hiddenId = id;
    if (this.last) this.updateVehicles(this.last);
  }

  updateVehicles(snapshot: Float32Array): void {
    const count = snapshot.length / NETWORK_SNAPSHOT_STRIDE;
    this.last = snapshot;
    if (count > this.capacity) {
      this.group.remove(this.vehicles);
      this.vehicles.dispose();
      this.vehicles = this.createVehicles(Math.max(count, this.capacity * 2));
    }

    for (let i = 0; i < count; i++) {
      const o = i * NETWORK_SNAPSHOT_STRIDE;
      const id = Math.round(snapshot[o + 8]!);
      const cls = VEHICLE_CLASSES[Math.round(snapshot[o + 6]!)] ?? 'car';
      const dims = VEHICLE_DIMENSIONS[cls];
      const [x, y, z] = toScene([snapshot[o]!, snapshot[o + 1]!, snapshot[o + 2]! + 0.05]);
      this.position.set(x, y, z);
      // Heading is counter-clockwise from east in ENU; scene rotation about +y has the same sense.
      this.quaternion.setFromAxisAngle(this.up, snapshot[o + 3]!);
      if (id === this._hiddenId) {
        this.scale.set(0, 0, 0);
      } else {
        // Map enlargement can push traffic through the roof. Keep true dimensions in the bore.
        const pitch = this.tunnelPitch?.(x, y, z, snapshot[o + 3]!) ?? null;
        if (pitch !== null) this.quaternion.multiply(this.pitchRotation.setFromAxisAngle(this.lateral, pitch));
        const s = pitch === null ? this.vehicleScale : 1;
        this.scale.set(Math.max(0.5, snapshot[o + 5]!) * Math.min(2, s), dims.height * s, dims.width * s);
      }
      this.matrix.compose(this.position, this.quaternion, this.scale);
      this.vehicles.setMatrixAt(i, this.matrix);
      const flags = Math.round(snapshot[o + 7]!);
      const rgb: [number, number, number] =
        id === this.selected ? SELECTED : cls === 'bus' ? busColor(flags) : vehicleColor({ speed: snapshot[o + 4]!, flags });
      this.vehicles.setColorAt(i, this.color.setRGB(...rgb));
    }
    this.vehicles.count = count;
    this.vehicles.instanceMatrix.needsUpdate = true;
    if (this.vehicles.instanceColor) this.vehicles.instanceColor.needsUpdate = true;
  }

  /** Position (east, north in m) of a vehicle in the latest snapshot, or null (#130). */
  positionOf(id: number): [number, number] | null {
    const s = this.last;
    if (!s) return null;
    for (let o = 0; o + NETWORK_SNAPSHOT_STRIDE <= s.length; o += NETWORK_SNAPSHOT_STRIDE) {
      if (Math.round(s[o + 8]!) === id) return [s[o]!, s[o + 1]!];
    }
    return null;
  }

  /** Full pose of a vehicle in the latest snapshot (package ENU metres), or null. */
  poseOf(id: number): VehiclePose | null {
    const s = this.last;
    if (!s) return null;
    for (let o = 0; o + NETWORK_SNAPSHOT_STRIDE <= s.length; o += NETWORK_SNAPSHOT_STRIDE) {
      if (Math.round(s[o + 8]!) === id) {
        return {
          id,
          x: s[o]!,
          y: s[o + 1]!,
          z: s[o + 2]!,
          heading: s[o + 3]!,
          speed: s[o + 4]!,
          length: s[o + 5]!,
          vehicleClass: VEHICLE_CLASSES[Math.round(s[o + 6]!)] ?? 'car',
          flags: Math.round(s[o + 7]!),
        };
      }
    }
    return null;
  }

  /** Full poses of all active vehicles in the latest snapshot (package ENU metres). */
  allPoses(): VehiclePose[] {
    const s = this.last;
    if (!s) return [];
    const out: VehiclePose[] = [];
    for (let o = 0; o + NETWORK_SNAPSHOT_STRIDE <= s.length; o += NETWORK_SNAPSHOT_STRIDE) {
      out.push({
        id: Math.round(s[o + 8]!),
        x: s[o]!,
        y: s[o + 1]!,
        z: s[o + 2]!,
        heading: s[o + 3]!,
        speed: s[o + 4]!,
        length: s[o + 5]!,
        vehicleClass: VEHICLE_CLASSES[Math.round(s[o + 6]!)] ?? 'car',
        flags: Math.round(s[o + 7]!),
      });
    }
    return out;
  }

  /** Id of the vehicle nearest along the ray, or null (#125). */
  vehicleAt(raycaster: THREE.Raycaster): number | null {
    if (!this.last || this.vehicles.count === 0) return null;
    // three.js caches the bounding sphere of all instances at the first raycast; vehicles move.
    this.vehicles.computeBoundingSphere();
    const hit = raycaster.intersectObject(this.vehicles, false)[0];
    if (hit?.instanceId === undefined) return null;
    const id = this.last[hit.instanceId * NETWORK_SNAPSHOT_STRIDE + 8];
    return id === undefined ? null : Math.round(id);
  }

  updateSignals(aspects: Uint8Array): void {
    if (!this.signals) return;
    this.markers.forEach((m, i) => this.signals!.setColorAt(i, this.color.setRGB(...aspectColor(aspects[m.groupIndex] ?? 0))));
    if (this.signals.instanceColor) this.signals.instanceColor.needsUpdate = true;
  }

  clear(): void {
    this.vehicles.count = 0;
    this.last = null;
    this.disposeSignals();
  }

  dispose(): void {
    this.clear();
    this.vehicles.dispose();
    this.box.dispose();
    this.material.dispose();
  }

  private capacity = 0;

  private createVehicles(capacity: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.box, this.material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, this.color.setRGB(1, 1, 1));
    mesh.count = 0;
    mesh.frustumCulled = false;
    this.capacity = capacity;
    this.group.add(mesh);
    return mesh;
  }

  private disposeSignals(): void {
    if (this.signals) {
      this.group.remove(this.signals);
      this.signals.geometry.dispose();
      (this.signals.material as THREE.Material).dispose();
      this.signals.dispose();
      this.signals = null;
    }
    this.markers = [];
  }
}
