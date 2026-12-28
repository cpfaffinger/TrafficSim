import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { uniqueVehicleAssets, VEHICLE_VARIANTS, type PaletteCell } from './vehicleCatalogue';

export interface LoadedVehicleVariant {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
}

interface RawAsset {
  geometry: THREE.BufferGeometry;
  texture: THREE.Texture | null;
  hasVertexColors: boolean;
}

/**
 * Merges a list of non-indexed geometries (sharing positions, normals and optional UVs or vertex
 * colors) into a single `BufferGeometry`, normalized to the unit TrafficSim vehicle box
 * (`x ∈ [-0.5, 0.5]` forward `+X`, `y ∈ [0, 1]` ground at `0`, `z ∈ [-0.5, 0.5]`).
 */
function mergeAndNormalize(
  parts: { geometry: THREE.BufferGeometry; color?: THREE.Color }[],
  forwardYaw: number,
  bakeVertexColors: boolean,
): THREE.BufferGeometry {
  const rot = new THREE.Matrix4().makeRotationY(forwardYaw);
  const transformed: { pos: Float32Array; norm: Float32Array; uv: Float32Array | null; color?: THREE.Color; count: number }[] = [];

  let totalVerts = 0;
  let hasUv = true;
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  const v = new THREE.Vector3();

  for (const part of parts) {
    const g = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone();
    g.applyMatrix4(rot);
    if (!g.attributes.normal) g.computeVertexNormals();
    const posAttr = g.attributes.position as THREE.BufferAttribute;
    const normAttr = g.attributes.normal as THREE.BufferAttribute;
    const uvAttr = g.attributes.uv as THREE.BufferAttribute | undefined;
    if (!uvAttr) hasUv = false;

    const count = posAttr.count;
    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const uv = uvAttr ? new Float32Array(count * 2) : null;

    for (let i = 0; i < count; i++) {
      v.fromBufferAttribute(posAttr, i);
      pos[i * 3] = v.x;
      pos[i * 3 + 1] = v.y;
      pos[i * 3 + 2] = v.z;
      min.min(v);
      max.max(v);

      norm[i * 3] = normAttr.getX(i);
      norm[i * 3 + 1] = normAttr.getY(i);
      norm[i * 3 + 2] = normAttr.getZ(i);
      if (uv && uvAttr) {
        uv[i * 2] = uvAttr.getX(i);
        uv[i * 2 + 1] = uvAttr.getY(i);
      }
    }

    transformed.push({ pos, norm, uv, color: part.color, count });
    totalVerts += count;
    g.dispose();
  }

  const sizeX = Math.max(1e-4, max.x - min.x);
  const sizeY = Math.max(1e-4, max.y - min.y);
  const sizeZ = Math.max(1e-4, max.z - min.z);
  const midX = (min.x + max.x) * 0.5;
  const midZ = (min.z + max.z) * 0.5;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = !bakeVertexColors && hasUv ? new Float32Array(totalVerts * 2) : null;
  const colors = bakeVertexColors ? new Float32Array(totalVerts * 3) : null;

  let offset = 0;
  for (const part of transformed) {
    for (let i = 0; i < part.count; i++) {
      const dst3 = (offset + i) * 3;
      const src3 = i * 3;
      positions[dst3] = (part.pos[src3]! - midX) / sizeX;
      positions[dst3 + 1] = (part.pos[src3 + 1]! - min.y) / sizeY;
      positions[dst3 + 2] = (part.pos[src3 + 2]! - midZ) / sizeZ;
      normals[dst3] = part.norm[src3]!;
      normals[dst3 + 1] = part.norm[src3 + 1]!;
      normals[dst3 + 2] = part.norm[src3 + 2]!;
      if (uvs && part.uv) {
        const dst2 = (offset + i) * 2;
        const src2 = i * 2;
        uvs[dst2] = part.uv[src2]!;
        uvs[dst2 + 1] = part.uv[src2 + 1]!;
      }
      if (colors) {
        const c = part.color;
        colors[dst3] = c ? c.r : 0.8;
        colors[dst3 + 1] = c ? c.g : 0.8;
        colors[dst3 + 2] = c ? c.b : 0.8;
      }
    }
    offset += part.count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  if (uvs) merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Clones a textured Kenney vehicle geometry and shifts ONLY the UVs inside palette swatch `from`
 * into swatch `to` inside Kenney's 8×4 `colormap.png`, producing clean fleet paint variants without
 * tinting tires, windshields, headlights or taillights.
 */
function remapBodyPaintSwatch(geometry: THREE.BufferGeometry, from: PaletteCell, to: PaletteCell): THREE.BufferGeometry {
  const clone = geometry.clone();
  const uvAttr = clone.attributes.uv as THREE.BufferAttribute | undefined;
  if (!uvAttr) return clone;
  const arr = new Float32Array(uvAttr.array as Float32Array);
  const du = (to[0] - from[0]) / 8;
  const dv = (to[1] - from[1]) / 4;
  for (let i = 0; i < arr.length; i += 2) {
    const u = arr[i]!;
    const v = arr[i + 1]!;
    const col = Math.min(7, Math.max(0, Math.floor(u * 8)));
    const row = Math.min(3, Math.max(0, Math.floor(v * 4)));
    if (col === from[0] && row === from[1]) {
      arr[i] = u + du;
      arr[i + 1] = v + dv;
    }
  }
  clone.setAttribute('uv', new THREE.BufferAttribute(arr, 2));
  return clone;
}

/** Stylized low-poly motorcycle + rider geometry matching Kenney's crisp low-poly aesthetic. */
function buildProceduralMotorcycle(): LoadedVehicleVariant {
  const parts: { geometry: THREE.BufferGeometry; color: THREE.Color }[] = [];
  const addBox = (sx: number, sy: number, sz: number, tx: number, ty: number, tz: number, hex: number, rotZ = 0) => {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    if (rotZ !== 0) g.rotateZ(rotZ);
    g.translate(tx, ty, tz);
    parts.push({ geometry: g, color: new THREE.Color(hex) });
  };
  const addWheel = (tx: number) => {
    const g = new THREE.CylinderGeometry(0.32, 0.32, 0.16, 12);
    g.rotateX(Math.PI / 2);
    g.translate(tx, 0.32, 0);
    parts.push({ geometry: g, color: new THREE.Color(0x1f242b) });
  };

  addWheel(0.72); // front wheel
  addWheel(-0.72); // rear wheel
  addBox(1.1, 0.34, 0.28, 0.0, 0.56, 0, 0x334155); // engine/frame
  addBox(0.55, 0.28, 0.34, 0.28, 0.82, 0, 0xdc2626, -0.15); // fuel tank / fairing
  addBox(0.62, 0.16, 0.28, -0.32, 0.76, 0, 0x1e293b); // seat
  addBox(0.14, 0.65, 0.12, 0.62, 0.66, 0, 0x94a3b8, 0.32); // front fork
  addBox(0.12, 0.12, 0.68, 0.52, 0.96, 0, 0x1e293b); // handlebars
  addBox(0.12, 0.16, 0.2, 0.76, 0.88, 0, 0xfef9c3); // headlight
  addBox(0.1, 0.12, 0.2, -0.82, 0.78, 0, 0xef4444); // taillight
  // Stylized rider torso & helmet
  addBox(0.34, 0.44, 0.36, -0.12, 1.06, 0, 0x1d4ed8, -0.22);
  addBox(0.24, 0.24, 0.24, -0.02, 1.38, 0, 0xf8fafc);

  const geometry = mergeAndNormalize(parts, 0, true);
  for (const p of parts) p.geometry.dispose();
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  return { geometry, material };
}

async function loadRawGlb(loader: GLTFLoader, url: string, forwardYaw: number): Promise<RawAsset | null> {
  try {
    const gltf = await loader.loadAsync(url);
    gltf.scene.updateMatrixWorld(true);
    const parts: { geometry: THREE.BufferGeometry; color?: THREE.Color }[] = [];
    let texture: THREE.Texture | null = null;
    let hasTexturedMesh = false;

    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
      if (Array.isArray(obj.material) && obj.geometry.groups.length > 0) {
        const nonIdx = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
        nonIdx.applyMatrix4(obj.matrixWorld);
        const pos = nonIdx.attributes.position as THREE.BufferAttribute;
        const norm = nonIdx.attributes.normal as THREE.BufferAttribute | undefined;
        for (const group of obj.geometry.groups) {
          const mat = obj.material[group.materialIndex ?? 0] as THREE.MeshStandardMaterial | undefined;
          if (mat?.map) {
            hasTexturedMesh = true;
            if (!texture) texture = mat.map;
          }
          const sub = new THREE.BufferGeometry();
          const start = group.start;
          const count = Math.min(group.count, pos.count - start);
          if (count <= 0) continue;
          sub.setAttribute('position', new THREE.BufferAttribute((pos.array as Float32Array).slice(start * 3, (start + count) * 3), 3));
          if (norm) {
            sub.setAttribute('normal', new THREE.BufferAttribute((norm.array as Float32Array).slice(start * 3, (start + count) * 3), 3));
          }
          parts.push({ geometry: sub, color: mat?.color ? mat.color.clone() : new THREE.Color(0xd0d4da) });
        }
        nonIdx.dispose();
        return;
      }
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      const std = mat as THREE.MeshStandardMaterial | undefined;
      if (std?.map) {
        hasTexturedMesh = true;
        if (!texture) texture = std.map;
      }
      const g = obj.geometry.clone();
      g.applyMatrix4(obj.matrixWorld);
      parts.push({ geometry: g, color: std?.color ? std.color.clone() : new THREE.Color(0xd0d4da) });
    });

    if (parts.length === 0) return null;
    const bakeVertexColors = !hasTexturedMesh;
    const geometry = mergeAndNormalize(parts, forwardYaw, bakeVertexColors);
    for (const p of parts) p.geometry.dispose();
    return { geometry, texture, hasVertexColors: bakeVertexColors };
  } catch {
    return null;
  }
}

let cachedPromise: Promise<readonly (LoadedVehicleVariant | null)[]> | null = null;

/**
 * Asynchronously loads and normalizes all CC0 3D vehicle models once per browser session.
 * Returns an array indexed identically to `VEHICLE_VARIANTS` (null entries fall back to boxes).
 */
export function loadVehicleModels(): Promise<readonly (LoadedVehicleVariant | null)[]> {
  if (cachedPromise) return cachedPromise;
  // Skip network loading in headless/Node test environments where fetch cannot resolve relative URLs.
  if (typeof window === 'undefined' || typeof fetch === 'undefined' || !window.location?.origin || window.location.origin === 'null') {
    return Promise.resolve([]);
  }

  cachedPromise = (async () => {
    const loader = new GLTFLoader();
    const base = (import.meta.env?.BASE_URL ?? '/').replace(/\/?$/, '/');
    const assets = uniqueVehicleAssets();
    const rawMap = new Map<string, RawAsset | null>();

    await Promise.all(
      assets.map(async (file) => {
        const spec = VEHICLE_VARIANTS.find((v) => v.asset === file);
        const yaw = spec?.forwardYaw ?? Math.PI / 2;
        const raw = await loadRawGlb(loader, `${base}models/vehicles/${file}`, yaw);
        rawMap.set(file, raw);
      }),
    );

    // Share a single MeshLambertMaterial across all Kenney textured models (identical colormap.png).
    let sharedKenneyMat: THREE.MeshLambertMaterial | null = null;
    for (const raw of rawMap.values()) {
      if (raw?.texture && !sharedKenneyMat) {
        raw.texture.colorSpace = THREE.SRGBColorSpace;
        raw.texture.needsUpdate = true;
        sharedKenneyMat = new THREE.MeshLambertMaterial({ map: raw.texture });
      }
    }
    const vertexColorMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const motorcycle = buildProceduralMotorcycle();

    return VEHICLE_VARIANTS.map((spec): LoadedVehicleVariant | null => {
      if (spec.asset === 'procedural:motorcycle') return motorcycle;
      const raw = rawMap.get(spec.asset);
      if (!raw) return null;
      if (raw.hasVertexColors) {
        return { geometry: raw.geometry, material: vertexColorMat };
      }
      const geometry = spec.paintRemap
        ? remapBodyPaintSwatch(raw.geometry, spec.paintRemap.from, spec.paintRemap.to)
        : raw.geometry;
      return { geometry, material: sharedKenneyMat ?? vertexColorMat };
    });
  })();

  return cachedPromise;
}
