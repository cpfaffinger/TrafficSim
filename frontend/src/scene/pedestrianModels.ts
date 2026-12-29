import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { PEDESTRIAN_VARIANTS } from './pedestrianCatalogue';

export interface LoadedPedestrianVariant {
  /** Standing/waiting pose normalized to `height = 1.70 m`, feet at `y = 0`, facing `+X`. */
  readonly idleGeometry: THREE.BufferGeometry;
  /** Striding/walking pose normalized to `height = 1.70 m`, feet at `y = 0`, facing `+X`. */
  readonly walkGeometry: THREE.BufferGeometry;
  /** Textured CC0 material (`colormap.webp`). */
  readonly material: THREE.Material;
}

const TARGET_HEIGHT_M = 1.7;
const KENNEY_FORWARD_YAW = Math.PI / 2; // Kenney characters face +Z -> rotate +90° around +Y to face +X.

/** Bakes a posed (possibly skinned) glTF scene into a single normalized non-indexed BufferGeometry. */
function bakePosedScene(root: THREE.Object3D): THREE.BufferGeometry {
  root.updateMatrixWorld(true);
  const rot = new THREE.Matrix4().makeRotationY(KENNEY_FORWARD_YAW);
  const parts: { pos: Float32Array; norm: Float32Array; uv: Float32Array | null; count: number }[] = [];
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();
  let totalVerts = 0;
  let allHaveUv = true;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const isSkinned = obj instanceof THREE.SkinnedMesh;
    if (isSkinned) obj.skeleton.update();

    const src = obj.geometry;
    const srcPos = src.attributes.position as THREE.BufferAttribute;
    const srcNorm = src.attributes.normal as THREE.BufferAttribute | undefined;
    const srcUv = src.attributes.uv as THREE.BufferAttribute | undefined;
    const index = src.index;
    const vertCount = index ? index.count : srcPos.count;

    // Evaluate skinned vertex positions in mesh local space first, then apply world matrix + forward yaw.
    const worldMat = new THREE.Matrix4().multiplyMatrices(rot, obj.matrixWorld);
    normalMat.getNormalMatrix(worldMat);

    const pos = new Float32Array(vertCount * 3);
    const norm = new Float32Array(vertCount * 3);
    const uv = srcUv ? new Float32Array(vertCount * 2) : null;
    if (!srcUv) allHaveUv = false;

    for (let i = 0; i < vertCount; i++) {
      const vi = index ? index.getX(i) : i;
      v.fromBufferAttribute(srcPos, vi);
      if (isSkinned) obj.applyBoneTransform(vi, v);
      v.applyMatrix4(worldMat);
      pos[i * 3] = v.x;
      pos[i * 3 + 1] = v.y;
      pos[i * 3 + 2] = v.z;
      min.min(v);
      max.max(v);

      if (srcNorm) {
        n.fromBufferAttribute(srcNorm, vi).applyMatrix3(normalMat).normalize();
        norm[i * 3] = n.x;
        norm[i * 3 + 1] = n.y;
        norm[i * 3 + 2] = n.z;
      }
      if (uv && srcUv) {
        uv[i * 2] = srcUv.getX(vi);
        uv[i * 2 + 1] = srcUv.getY(vi);
      }
    }

    parts.push({ pos, norm, uv, count: vertCount });
    totalVerts += vertCount;
  });

  const sizeY = Math.max(1e-4, max.y - min.y);
  const scale = TARGET_HEIGHT_M / sizeY;
  const midX = (min.x + max.x) * 0.5;
  const midZ = (min.z + max.z) * 0.5;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = allHaveUv ? new Float32Array(totalVerts * 2) : null;

  let off = 0;
  for (const p of parts) {
    for (let i = 0; i < p.count; i++) {
      const dst3 = (off + i) * 3;
      const src3 = i * 3;
      positions[dst3] = (p.pos[src3]! - midX) * scale;
      positions[dst3 + 1] = (p.pos[src3 + 1]! - min.y) * scale;
      positions[dst3 + 2] = (p.pos[src3 + 2]! - midZ) * scale;
      normals[dst3] = p.norm[src3]!;
      normals[dst3 + 1] = p.norm[src3 + 1]!;
      normals[dst3 + 2] = p.norm[src3 + 2]!;
      if (uvs && p.uv) {
        const dst2 = (off + i) * 2;
        const src2 = i * 2;
        uvs[dst2] = p.uv[src2]!;
        uvs[dst2 + 1] = p.uv[src2 + 1]!;
      }
    }
    off += p.count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  if (uvs) out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  out.computeBoundingSphere();
  return out;
}

async function loadCharacterGlb(loader: GLTFLoader, url: string): Promise<LoadedPedestrianVariant | null> {
  try {
    const gltf = await loader.loadAsync(url);
    let texture: THREE.Texture | null = null;
    gltf.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && !texture) {
        const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        const std = mat as THREE.MeshStandardMaterial | undefined;
        if (std?.map) texture = std.map;
      }
    });

    const bakeClip = (clipName: string, phaseRatio: number): THREE.BufferGeometry => {
      const clip = gltf.animations.find((a) => a.name === clipName);
      if (clip) {
        const mixer = new THREE.AnimationMixer(gltf.scene);
        const action = mixer.clipAction(clip);
        action.play();
        mixer.setTime(clip.duration * phaseRatio);
        const geo = bakePosedScene(gltf.scene);
        mixer.stopAllAction();
        return geo;
      }
      return bakePosedScene(gltf.scene);
    };

    const idleGeometry = bakeClip('idle', 0);
    const walkGeometry = bakeClip('walk', 0.25);

    let material: THREE.MeshLambertMaterial;
    if (texture) {
      const tex = texture as THREE.Texture;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      material = new THREE.MeshLambertMaterial({ map: tex });
    } else {
      material = new THREE.MeshLambertMaterial({ color: 0xd8d8d8 });
    }

    return { idleGeometry, walkGeometry, material };
  } catch {
    return null;
  }
}

let cachedPromise: Promise<readonly (LoadedPedestrianVariant | null)[]> | null = null;

/**
 * Asynchronously loads and normalizes all 14 CC0 Kenney Mini Character models once per browser
 * session (using Three.js's built-in MeshoptDecoder). Returns an array indexed like
 * `PEDESTRIAN_VARIANTS` (null entries fall back to cylinders).
 */
export function loadPedestrianModels(): Promise<readonly (LoadedPedestrianVariant | null)[]> {
  if (cachedPromise) return cachedPromise;
  if (typeof window === 'undefined' || typeof fetch === 'undefined' || !window.location?.origin || window.location.origin === 'null') {
    return Promise.resolve([]);
  }

  cachedPromise = (async () => {
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const base = (import.meta.env?.BASE_URL ?? '/').replace(/\/?$/, '/');
    return Promise.all(PEDESTRIAN_VARIANTS.map((v) => loadCharacterGlb(loader, `${base}models/pedestrians/${v.asset}`)));
  })();

  return cachedPromise;
}
