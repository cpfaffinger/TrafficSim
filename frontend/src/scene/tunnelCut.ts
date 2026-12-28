import * as THREE from 'three';
import type { MeshData } from '../network/meshData';
import { PORTAL_HEIGHT } from '../network/structures';

/** Rasterise the actual pavement triangles in scene XZ. A coarse DEM cannot describe a portal.
 * Store floor heights so that mountains above the roof and ground below the floor remain intact. */
export function tunnelCut(floor: MeshData) {
  const p = floor.positions;
  if (!p.length) return null;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    x0 = Math.min(x0, p[i]!);
    x1 = Math.max(x1, p[i]!);
    z0 = Math.min(z0, p[i + 2]!);
    z1 = Math.max(z1, p[i + 2]!);
  }
  const cell = Math.max(0.2, (x1 - x0) / 2046, (z1 - z0) / 2046);
  x0 -= cell;
  z0 -= cell;
  const width = Math.min(2048, Math.ceil((x1 - x0) / cell) + 1);
  const height = Math.min(2048, Math.ceil((z1 - z0) / cell) + 1);
  const data = new Float32Array(width * height).fill(-1e6);
  for (let i = 0; i < floor.indices.length; i += 3) {
    const a = floor.indices[i]! * 3, b = floor.indices[i + 1]! * 3, c = floor.indices[i + 2]! * 3;
    const ax = p[a]!, az = p[a + 2]!;
    const bx = p[b]! - ax, bz = p[b + 2]! - az;
    const cx = p[c]! - ax, cz = p[c + 2]! - az;
    const det = bx * cz - bz * cx;
    if (Math.abs(det) < 1e-8) continue;
    const minX = Math.floor((ax + Math.min(0, bx, cx) - x0) / cell);
    const maxX = Math.floor((ax + Math.max(0, bx, cx) - x0) / cell);
    const minZ = Math.floor((az + Math.min(0, bz, cz) - z0) / cell);
    const maxZ = Math.floor((az + Math.max(0, bz, cz) - z0) / cell);
    for (let row = minZ; row <= maxZ; row++) {
      for (let col = minX; col <= maxX; col++) {
        const x = x0 + (col + 0.5) * cell - ax;
        const z = z0 + (row + 0.5) * cell - az;
        const u = (x * cz - z * cx) / det;
        const v = (z * bx - x * bz) / det;
        if (u < 0 || v < 0 || u + v > 1) continue;
        data[row * width + col] = (1 - u - v) * p[a + 1]! + u * p[b + 1]! + v * p[c + 1]!;
      }
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.FloatType);
  texture.needsUpdate = true;
  const sample = (x: number, z: number) => {
    const col = Math.floor((x - x0) / cell), row = Math.floor((z - z0) / cell);
    return col < 0 || col >= width || row < 0 || row >= height ? -1e6 : data[row * width + col]!;
  };
  const pitch = (x: number, y: number, z: number, heading: number) => {
    const centre = sample(x, z);
    if (Math.abs(centre - y) > 0.8) return null;
    const d = Math.max(2, cell);
    const dx = Math.cos(heading) * d, dz = -Math.sin(heading) * d;
    const front = sample(x + dx, z + dz), back = sample(x - dx, z - dz);
    if (front < -1e5 || back < -1e5) return 0;
    return Math.atan2(front - back, 2 * d);
  };
  return { texture, pitch, bounds: new THREE.Vector4(x0, z0, width * cell, height * cell) };
}

export function clipGround(material: THREE.Material, cut: ReturnType<typeof tunnelCut>): void {
  material.needsUpdate = true;
  if (!cut) {
    material.onBeforeCompile = THREE.Material.prototype.onBeforeCompile;
    return;
  }
  material.onBeforeCompile = (shader) => {
    shader.uniforms.tunnelFloor = { value: cut.texture };
    shader.uniforms.tunnelBounds = { value: cut.bounds };
    shader.uniforms.tunnelClearance = { value: PORTAL_HEIGHT - 1 };
    shader.vertexShader = 'varying vec3 groundPos;\n' + shader.vertexShader.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
       vec4 localGround = vec4(transformed, 1.);
       #ifdef USE_INSTANCING
         localGround = instanceMatrix * localGround;
       #endif
       groundPos = (modelMatrix * localGround).xyz;`,
    );
    shader.fragmentShader = `
      varying vec3 groundPos;
      uniform sampler2D tunnelFloor;
      uniform vec4 tunnelBounds;
      uniform float tunnelClearance;
    ` + shader.fragmentShader.replace('#include <clipping_planes_fragment>', `
      #include <clipping_planes_fragment>
      vec2 tunnelUV = (groundPos.xz - tunnelBounds.xy) / tunnelBounds.zw;
      float floorY = texture2D(tunnelFloor, tunnelUV).r;
      // Extend the cut half a texel at edges so slanted walls have no sawtooth intrusions.
      if (floorY < -1e5 && all(greaterThan(tunnelUV, vec2(0.))) && all(lessThan(tunnelUV, vec2(1.)))) {
        vec2 d = 0.51 / vec2(textureSize(tunnelFloor, 0));
        floorY = max(max(texture2D(tunnelFloor, tunnelUV + d).r, texture2D(tunnelFloor, tunnelUV - d).r),
                     max(texture2D(tunnelFloor, tunnelUV + vec2(d.x, -d.y)).r, texture2D(tunnelFloor, tunnelUV + vec2(-d.x, d.y)).r));
      }
      float clearance = groundPos.y - floorY;
      if (clearance > -0.5 && clearance < tunnelClearance) discard;
    `);
  };
}
