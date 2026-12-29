import * as THREE from 'three';
import type { VehiclePose } from '../lib/driverView';
import { toScene } from '../network/geo';
import type { NetworkPackage } from '../network/types';
import { busColor, NETWORK_SNAPSHOT_STRIDE, VEHICLE_CLASSES, VEHICLE_DIMENSIONS, vehicleColor } from '../sim/networkProtocol';
import { aspectColor, signalMarkers, type SignalMarker } from '../sim/signalMarkers';
import { pickVehicleVariant, VEHICLE_VARIANTS } from './vehicleCatalogue';
import type { LoadedVehicleVariant } from './vehicleModels';

/** Colour of the selected vehicle in status/box mode (#125). */
const SELECTED: [number, number, number] = [0.15, 0.55, 1];
/** Bright highlight tint for the selected 3D vehicle model. */
const SELECTED_MODEL: [number, number, number] = [0.45, 0.85, 1.35];
/** Neutral white tint preserving a 3D model's authentic CC0 paint & details. */
const AUTHENTIC_PAINT: [number, number, number] = [1, 1, 1];

interface VariantBucket {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  mesh: THREE.InstancedMesh;
  capacity: number;
  count: number;
  instanceIds: number[];
}

/**
 * Live simulation overlay (#47): renders vehicles with instanced CC0 3D models (one InstancedMesh
 * per vehicle model/paint variant for minimal draw calls, falling back to unit boxes until models
 * load or when 3D models are disabled) and one InstancedMesh for signal heads.
 */
export class SimulationLayer {
  readonly group = new THREE.Group();
  private fallbackVehicles: THREE.InstancedMesh;
  private fallbackCapacity = 0;
  private fallbackInstanceIds: number[] = [];
  private buckets: (VariantBucket | null)[] = [];
  private hasVariants = false;
  private _use3dModels = true;
  private _vehicleTextures = true;
  private _statusColors = false;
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
  private readonly plainModelMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff });

  constructor() {
    this.fallbackVehicles = this.createInstanced(this.box, this.material, 1024);
    this.fallbackCapacity = 1024;
  }

  /** Attaches loaded CC0 3D vehicle model variants (indexed like `VEHICLE_VARIANTS`). */
  setVehicleVariants(variants: readonly (LoadedVehicleVariant | null)[]): void {
    this.disposeBuckets();
    this.buckets = VEHICLE_VARIANTS.map((_, i) => {
      const v = variants[i];
      if (!v) return null;
      const cap = 16;
      const mat = this._vehicleTextures ? v.material : this.plainModelMaterial;
      const mesh = this.createInstanced(v.geometry, mat, cap);
      mesh.visible = this._use3dModels;
      return { geometry: v.geometry, material: v.material, mesh, capacity: cap, count: 0, instanceIds: [] };
    });
    this.hasVariants = this.buckets.some((b) => b !== null);
    if (this.last) this.updateVehicles(this.last);
  }

  get use3dModels(): boolean {
    return this._use3dModels;
  }

  set use3dModels(enabled: boolean) {
    if (this._use3dModels === enabled) return;
    this._use3dModels = enabled;
    if (this.last) this.updateVehicles(this.last);
  }

  get vehicleTextures(): boolean {
    return this._vehicleTextures;
  }

  set vehicleTextures(enabled: boolean) {
    if (this._vehicleTextures === enabled) return;
    this._vehicleTextures = enabled;
    for (const b of this.buckets) {
      if (b) b.mesh.material = enabled ? b.material : this.plainModelMaterial;
    }
    if (this.last) this.updateVehicles(this.last);
  }

  get statusColors(): boolean {
    return this._statusColors;
  }

  set statusColors(enabled: boolean) {
    if (this._statusColors === enabled) return;
    this._statusColors = enabled;
    if (this.last) this.updateVehicles(this.last);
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

    // Reset counts on all meshes.
    let fallbackCount = 0;
    this.fallbackInstanceIds.length = 0;
    for (const b of this.buckets) {
      if (b) {
        b.count = 0;
        b.instanceIds.length = 0;
      }
    }

    const renderModels = this._use3dModels && this.hasVariants;
    if (!renderModels && count > this.fallbackCapacity) {
      this.growFallback(Math.max(count, this.fallbackCapacity * 2));
    }

    for (let i = 0; i < count; i++) {
      const o = i * NETWORK_SNAPSHOT_STRIDE;
      const id = Math.round(snapshot[o + 8]!);
      if (id === this._hiddenId) continue;

      const cls = VEHICLE_CLASSES[Math.round(snapshot[o + 6]!)] ?? 'car';
      const dims = VEHICLE_DIMENSIONS[cls];
      const [x, y, z] = toScene([snapshot[o]!, snapshot[o + 1]!, snapshot[o + 2]! + 0.05]);
      this.position.set(x, y, z);
      // Heading is counter-clockwise from east in ENU; scene rotation about +y has the same sense.
      this.quaternion.setFromAxisAngle(this.up, snapshot[o + 3]!);
      // Map enlargement can push traffic through the roof. Keep true dimensions in the bore.
      const pitch = this.tunnelPitch?.(x, y, z, snapshot[o + 3]!) ?? null;
      if (pitch !== null) this.quaternion.multiply(this.pitchRotation.setFromAxisAngle(this.lateral, pitch));
      const s = pitch === null ? this.vehicleScale : 1;
      this.scale.set(Math.max(0.5, snapshot[o + 5]!) * Math.min(2, s), dims.height * s, dims.width * s);
      this.matrix.compose(this.position, this.quaternion, this.scale);

      const flags = Math.round(snapshot[o + 7]!);
      const bucket = renderModels ? this.buckets[pickVehicleVariant(cls, id)] ?? null : null;

      if (bucket) {
        if (bucket.count >= bucket.capacity) {
          this.growBucket(bucket, Math.max(bucket.count + 1, bucket.capacity * 2));
        }
        const useStatus = this._statusColors || !this._vehicleTextures;
        const rgb: [number, number, number] =
          id === this.selected
            ? useStatus
              ? SELECTED
              : SELECTED_MODEL
            : useStatus
              ? cls === 'bus'
                ? busColor(flags)
                : vehicleColor({ speed: snapshot[o + 4]!, flags })
              : AUTHENTIC_PAINT;
        bucket.mesh.setMatrixAt(bucket.count, this.matrix);
        bucket.mesh.setColorAt(bucket.count, this.color.setRGB(...rgb));
        bucket.instanceIds.push(id);
        bucket.count += 1;
      } else {
        if (fallbackCount >= this.fallbackCapacity) {
          this.growFallback(Math.max(fallbackCount + 1, this.fallbackCapacity * 2));
        }
        const rgb: [number, number, number] =
          id === this.selected ? SELECTED : cls === 'bus' ? busColor(flags) : vehicleColor({ speed: snapshot[o + 4]!, flags });
        this.fallbackVehicles.setMatrixAt(fallbackCount, this.matrix);
        this.fallbackVehicles.setColorAt(fallbackCount, this.color.setRGB(...rgb));
        this.fallbackInstanceIds.push(id);
        fallbackCount += 1;
      }
    }

    this.fallbackVehicles.count = fallbackCount;
    this.fallbackVehicles.visible = fallbackCount > 0;
    this.fallbackVehicles.instanceMatrix.needsUpdate = true;
    if (this.fallbackVehicles.instanceColor) this.fallbackVehicles.instanceColor.needsUpdate = true;

    for (const b of this.buckets) {
      if (!b) continue;
      b.mesh.count = b.count;
      b.mesh.visible = b.count > 0;
      if (b.count > 0) {
        b.mesh.instanceMatrix.needsUpdate = true;
        if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
      }
    }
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
    if (!this.last) return null;
    let bestDist = Infinity;
    let bestId: number | null = null;

    const testMesh = (mesh: THREE.InstancedMesh, ids: readonly number[]) => {
      if (!mesh.visible || mesh.count === 0) return;
      // three.js caches the bounding sphere of all instances at the first raycast; vehicles move.
      mesh.computeBoundingSphere();
      const hit = raycaster.intersectObject(mesh, false)[0];
      if (hit?.instanceId === undefined || hit.distance >= bestDist) return;
      const id = ids[hit.instanceId];
      if (id !== undefined) {
        bestDist = hit.distance;
        bestId = id;
      }
    };

    testMesh(this.fallbackVehicles, this.fallbackInstanceIds);
    for (const b of this.buckets) {
      if (b) testMesh(b.mesh, b.instanceIds);
    }
    return bestId;
  }

  updateSignals(aspects: Uint8Array): void {
    if (!this.signals) return;
    this.markers.forEach((m, i) => this.signals!.setColorAt(i, this.color.setRGB(...aspectColor(aspects[m.groupIndex] ?? 0))));
    if (this.signals.instanceColor) this.signals.instanceColor.needsUpdate = true;
  }

  clear(): void {
    this.fallbackVehicles.count = 0;
    this.fallbackVehicles.visible = false;
    this.fallbackInstanceIds.length = 0;
    for (const b of this.buckets) {
      if (b) {
        b.count = 0;
        b.mesh.count = 0;
        b.mesh.visible = false;
        b.instanceIds.length = 0;
      }
    }
    this.last = null;
    this.disposeSignals();
  }

  dispose(): void {
    this.clear();
    this.disposeBuckets();
    this.group.remove(this.fallbackVehicles);
    this.fallbackVehicles.dispose();
    this.box.dispose();
    this.material.dispose();
    this.plainModelMaterial.dispose();
  }

  private createInstanced(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, this.color.setRGB(1, 1, 1));
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    this.group.add(mesh);
    return mesh;
  }

  private growFallback(newCapacity: number): void {
    const prev = this.fallbackVehicles;
    const next = this.createInstanced(this.box, this.material, newCapacity);
    const copyCount = this.fallbackInstanceIds.length;
    for (let i = 0; i < copyCount; i++) {
      prev.getMatrixAt(i, this.matrix);
      next.setMatrixAt(i, this.matrix);
      if (prev.instanceColor) {
        prev.getColorAt(i, this.color);
        next.setColorAt(i, this.color);
      }
    }
    this.group.remove(prev);
    prev.dispose();
    this.fallbackVehicles = next;
    this.fallbackCapacity = newCapacity;
  }

  private growBucket(bucket: VariantBucket, newCapacity: number): void {
    const prev = bucket.mesh;
    const mat = this._vehicleTextures ? bucket.material : this.plainModelMaterial;
    const next = this.createInstanced(bucket.geometry, mat, newCapacity);
    for (let i = 0; i < bucket.count; i++) {
      prev.getMatrixAt(i, this.matrix);
      next.setMatrixAt(i, this.matrix);
      if (prev.instanceColor) {
        prev.getColorAt(i, this.color);
        next.setColorAt(i, this.color);
      }
    }
    this.group.remove(prev);
    prev.dispose();
    bucket.mesh = next;
    bucket.capacity = newCapacity;
  }

  private disposeBuckets(): void {
    for (const b of this.buckets) {
      if (!b) continue;
      this.group.remove(b.mesh);
      // Do not dispose shared cached geometries/materials owned by vehicleModels.ts.
      b.mesh.dispose();
    }
    this.buckets = [];
    this.hasVariants = false;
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
