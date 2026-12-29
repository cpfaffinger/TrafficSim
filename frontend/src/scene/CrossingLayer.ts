import * as THREE from 'three';
import { crossingMarkings, pedestrianViews, PEDESTRIAN_STATES } from '../network/crossings';
import { toScene } from '../network/geo';
import type { Crossing, NetworkPackage } from '../network/types';
import { PEDESTRIAN_VARIANTS, pedestrianHeightScale, pickPedestrianVariant } from './pedestrianCatalogue';
import type { LoadedPedestrianVariant } from './pedestrianModels';

const PEDESTRIAN_COLORS: Record<number, number> = {
  [PEDESTRIAN_STATES.waiting]: 0xf28c28,
  [PEDESTRIAN_STATES.walking]: 0x2f6fd6,
  [PEDESTRIAN_STATES.waitingOnCrossing]: 0xf5c400,
};

interface PedestrianBucket {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  mesh: THREE.InstancedMesh;
  capacity: number;
  count: number;
}

/**
 * Pedestrian crossings (ADR-0020, #86): instanced marking rectangles (zebra stripes, crosswalk edge
 * lines) per package, and instanced 3D CC0 character figures (idle when waiting, striding when
 * walking) with toggleable 3D models & textures and a cylinder fallback.
 */
export class CrossingLayer {
  /** Road markings (static per package). */
  readonly markings = new THREE.Group();
  /** Pedestrians (per frame). */
  readonly pedestrians = new THREE.Group();
  private crossings: readonly Crossing[] = [];
  private fallbackFigures: THREE.InstancedMesh | null = null;
  private fallbackCapacity = 0;
  private idleBuckets: (PedestrianBucket | null)[] = [];
  private walkBuckets: (PedestrianBucket | null)[] = [];
  private hasVariants = false;
  private _use3dModels = true;
  private _pedestrianTextures = true;
  private lastSnapshot: Float32Array | null = null;
  private readonly figure = new THREE.CylinderGeometry(0.22, 0.28, 1.7, 8).translate(0, 0.85, 0);
  private readonly figureMaterial = new THREE.MeshLambertMaterial();
  private readonly plainModelMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff });
  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly color = new THREE.Color();

  /** Attaches loaded CC0 3D pedestrian variants (indexed like `PEDESTRIAN_VARIANTS`). */
  setPedestrianVariants(variants: readonly (LoadedPedestrianVariant | null)[]): void {
    this.disposeBuckets();
    const makeBucket = (geo: THREE.BufferGeometry, mat: THREE.Material): PedestrianBucket => {
      const cap = 8;
      const mesh = this.createInstanced(geo, this._pedestrianTextures ? mat : this.plainModelMaterial, cap);
      return { geometry: geo, material: mat, mesh, capacity: cap, count: 0 };
    };
    this.idleBuckets = PEDESTRIAN_VARIANTS.map((_, i) => {
      const v = variants[i];
      return v ? makeBucket(v.idleGeometry, v.material) : null;
    });
    this.walkBuckets = PEDESTRIAN_VARIANTS.map((_, i) => {
      const v = variants[i];
      return v ? makeBucket(v.walkGeometry, v.material) : null;
    });
    this.hasVariants = this.idleBuckets.some((b) => b !== null);
    if (this.lastSnapshot) this.updatePedestrians(this.lastSnapshot);
  }

  get use3dModels(): boolean {
    return this._use3dModels;
  }

  set use3dModels(enabled: boolean) {
    if (this._use3dModels === enabled) return;
    this._use3dModels = enabled;
    if (this.lastSnapshot) this.updatePedestrians(this.lastSnapshot);
  }

  get pedestrianTextures(): boolean {
    return this._pedestrianTextures;
  }

  set pedestrianTextures(enabled: boolean) {
    if (this._pedestrianTextures === enabled) return;
    this._pedestrianTextures = enabled;
    for (const b of [...this.idleBuckets, ...this.walkBuckets]) {
      if (b) b.mesh.material = enabled ? b.material : this.plainModelMaterial;
    }
    if (this.lastSnapshot) this.updatePedestrians(this.lastSnapshot);
  }

  load(pkg: NetworkPackage): void {
    this.clear();
    this.crossings = pkg.crossings ?? [];
    const rects = this.crossings.flatMap(crossingMarkings);
    if (rects.length === 0) return;
    const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const material = new THREE.MeshLambertMaterial({ color: 0xf4f4f0, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const mesh = new THREE.InstancedMesh(plane, material, rects.length);
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    rects.forEach((r, i) => {
      position.set(...toScene([r.centre[0], r.centre[1], r.centre[2] + 0.03]));
      this.quaternion.setFromAxisAngle(this.up, r.angle);
      scale.set(r.length, 1, r.width);
      this.matrix.compose(position, this.quaternion, scale);
      mesh.setMatrixAt(i, this.matrix);
    });
    mesh.renderOrder = 2;
    this.markings.add(mesh);
  }

  /** Draws the pedestrians of a `pedestrianSnapshot()` (stride 5). */
  updatePedestrians(snapshot: Float32Array): void {
    this.lastSnapshot = snapshot;
    const views = pedestrianViews(this.crossings, snapshot);

    for (const b of this.idleBuckets) if (b) b.count = 0;
    for (const b of this.walkBuckets) if (b) b.count = 0;
    let fallbackCount = 0;

    const renderModels = this._use3dModels && this.hasVariants;
    if (!renderModels && views.length > this.fallbackCapacity) {
      this.disposeFallback();
      this.fallbackCapacity = Math.max(64, views.length * 2);
      this.fallbackFigures = this.createInstanced(this.figure, this.figureMaterial, this.fallbackCapacity);
    }

    for (let i = 0; i < views.length; i++) {
      const v = views[i]!;
      this.position.set(...toScene(v.position));
      this.quaternion.setFromAxisAngle(this.up, v.heading);

      const variantIdx = renderModels ? pickPedestrianVariant(v.crossing, v.slot, v.dir) : -1;
      const bucket =
        variantIdx >= 0
          ? (v.state === PEDESTRIAN_STATES.walking ? this.walkBuckets[variantIdx] : this.idleBuckets[variantIdx]) ?? null
          : null;

      if (bucket) {
        if (bucket.count >= bucket.capacity) {
          this.growBucket(bucket, Math.max(bucket.count + 1, bucket.capacity * 2));
        }
        const hs = pedestrianHeightScale(v.crossing, v.slot, v.dir);
        this.scale.set(hs, hs, hs);
        this.matrix.compose(this.position, this.quaternion, this.scale);
        bucket.mesh.setMatrixAt(bucket.count, this.matrix);
        if (this._pedestrianTextures) {
          bucket.mesh.setColorAt(bucket.count, this.color.setRGB(1, 1, 1));
        } else {
          bucket.mesh.setColorAt(bucket.count, this.color.setHex(PEDESTRIAN_COLORS[v.state] ?? 0xffffff));
        }
        bucket.count += 1;
      } else {
        if (!this.fallbackFigures || fallbackCount >= this.fallbackCapacity) {
          this.growFallback(Math.max(64, fallbackCount + 1, this.fallbackCapacity * 2), fallbackCount);
        }
        this.scale.set(1, 1, 1);
        this.matrix.compose(this.position, this.quaternion, this.scale);
        this.fallbackFigures!.setMatrixAt(fallbackCount, this.matrix);
        this.fallbackFigures!.setColorAt(fallbackCount, this.color.setHex(PEDESTRIAN_COLORS[v.state] ?? 0xffffff));
        fallbackCount += 1;
      }
    }

    if (this.fallbackFigures) {
      this.fallbackFigures.count = fallbackCount;
      this.fallbackFigures.visible = fallbackCount > 0;
      if (fallbackCount > 0) {
        this.fallbackFigures.instanceMatrix.needsUpdate = true;
        if (this.fallbackFigures.instanceColor) this.fallbackFigures.instanceColor.needsUpdate = true;
      }
    }

    for (const b of [...this.idleBuckets, ...this.walkBuckets]) {
      if (!b) continue;
      b.mesh.count = b.count;
      b.mesh.visible = b.count > 0;
      if (b.count > 0) {
        b.mesh.instanceMatrix.needsUpdate = true;
        if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  clearPedestrians(): void {
    this.lastSnapshot = null;
    if (this.fallbackFigures) {
      this.fallbackFigures.count = 0;
      this.fallbackFigures.visible = false;
    }
    for (const b of [...this.idleBuckets, ...this.walkBuckets]) {
      if (b) {
        b.count = 0;
        b.mesh.count = 0;
        b.mesh.visible = false;
      }
    }
  }

  clear(): void {
    for (const child of [...this.markings.children]) {
      const mesh = child as THREE.InstancedMesh;
      this.markings.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
    this.clearPedestrians();
    this.crossings = [];
  }

  dispose(): void {
    this.clear();
    this.disposeFallback();
    this.disposeBuckets();
    this.figure.dispose();
    this.figureMaterial.dispose();
    this.plainModelMaterial.dispose();
  }

  private createInstanced(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, this.color.setHex(0xffffff));
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    this.pedestrians.add(mesh);
    return mesh;
  }

  private growFallback(newCapacity: number, copyCount: number): void {
    const prev = this.fallbackFigures;
    const next = this.createInstanced(this.figure, this.figureMaterial, newCapacity);
    if (prev) {
      for (let i = 0; i < copyCount; i++) {
        prev.getMatrixAt(i, this.matrix);
        next.setMatrixAt(i, this.matrix);
        if (prev.instanceColor) {
          prev.getColorAt(i, this.color);
          next.setColorAt(i, this.color);
        }
      }
      this.pedestrians.remove(prev);
      prev.dispose();
    }
    this.fallbackFigures = next;
    this.fallbackCapacity = newCapacity;
  }

  private growBucket(bucket: PedestrianBucket, newCapacity: number): void {
    const prev = bucket.mesh;
    const mat = this._pedestrianTextures ? bucket.material : this.plainModelMaterial;
    const next = this.createInstanced(bucket.geometry, mat, newCapacity);
    for (let i = 0; i < bucket.count; i++) {
      prev.getMatrixAt(i, this.matrix);
      next.setMatrixAt(i, this.matrix);
      if (prev.instanceColor) {
        prev.getColorAt(i, this.color);
        next.setColorAt(i, this.color);
      }
    }
    this.pedestrians.remove(prev);
    prev.dispose();
    bucket.mesh = next;
    bucket.capacity = newCapacity;
  }

  private disposeFallback(): void {
    if (this.fallbackFigures) {
      this.pedestrians.remove(this.fallbackFigures);
      this.fallbackFigures.dispose();
      this.fallbackFigures = null;
      this.fallbackCapacity = 0;
    }
  }

  private disposeBuckets(): void {
    for (const b of [...this.idleBuckets, ...this.walkBuckets]) {
      if (!b) continue;
      this.pedestrians.remove(b.mesh);
      // Shared cached geometries/materials are owned by pedestrianModels.ts.
      b.mesh.dispose();
    }
    this.idleBuckets = [];
    this.walkBuckets = [];
    this.hasVariants = false;
  }
}
