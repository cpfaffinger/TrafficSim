import * as THREE from 'three';
import type { ShowcaseShotKind } from '../lib/showcaseDirector';

export interface BuildingOccluderUniforms {
  uOccActive: { value: number };
  uOccCam: { value: THREE.Vector3 };
  uOccTarget: { value: THREE.Vector3 };
  uOccRadius: { value: number };
  uOccMinAlpha: { value: number };
}

/** Shared uniforms updated per-frame by `NetworkScene` so all building materials fade in sync. */
export const BUILDING_OCCLUDER_UNIFORMS: BuildingOccluderUniforms = {
  uOccActive: { value: 0 },
  uOccCam: { value: new THREE.Vector3() },
  uOccTarget: { value: new THREE.Vector3() },
  uOccRadius: { value: 26 },
  uOccMinAlpha: { value: 0.22 },
};

/**
 * Sightline cutout radius (metres) for low/mid-altitude Showcase Director shots where foreground
 * buildings may cross between the camera and the focus subject; `null` keeps all buildings solid.
 */
export function occluderRadiusForShot(kind: ShowcaseShotKind): number | null {
  switch (kind) {
    case 'chase':
      return 24;
    case 'flyover':
      return 30;
    case 'poi_orbit':
    case 'hotspot':
      return 28;
    default:
      return null;
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Pure CPU mirror of the fragment-shader sightline cutout math (used by unit tests).
 * Returns resulting opacity in `[minAlpha, 1]` for a building point `worldPos`.
 */
export function computeBuildingOcclusionAlpha(
  worldPos: readonly [number, number, number],
  camPos: readonly [number, number, number],
  targetPos: readonly [number, number, number],
  radius: number,
  active: number,
  minAlpha = 0.22,
): number {
  if (active <= 0.001) return 1;
  const sx = targetPos[0] - camPos[0];
  const sy = targetPos[1] - camPos[1];
  const sz = targetPos[2] - camPos[2];
  const lenSq = Math.max(sx * sx + sy * sy + sz * sz, 1);
  const t = ((worldPos[0] - camPos[0]) * sx + (worldPos[1] - camPos[1]) * sy + (worldPos[2] - camPos[2]) * sz) / lenSq;
  if (t <= -0.02 || t >= 0.98) return 1;
  const tc = Math.max(0, Math.min(1, t));
  const dx = worldPos[0] - (camPos[0] + sx * tc);
  const dy = worldPos[1] - (camPos[1] + sy * tc);
  const dz = worldPos[2] - (camPos[2] + sz * tc);
  const dist = Math.hypot(dx, dy, dz);
  const coneR = radius * (0.7 + 0.3 * tc);
  const radial = 1 - smoothstep(coneR * 0.45, coneR, dist);
  const axial = smoothstep(-0.02, 0.06, t) * (1 - smoothstep(0.8, 0.98, t));
  const fade = radial * axial * active;
  return 1 + (minAlpha - 1) * fade;
}

const VERT_HEADER = /* glsl */ `
#include <common>
varying vec3 vOccWorldPos;
`;

const VERT_PROJECT = /* glsl */ `
#include <project_vertex>
vOccWorldPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
`;

const FRAG_HEADER = /* glsl */ `
#include <common>
varying vec3 vOccWorldPos;
uniform float uOccActive;
uniform vec3 uOccCam;
uniform vec3 uOccTarget;
uniform float uOccRadius;
uniform float uOccMinAlpha;

float occBayer4x4( vec2 p ) {
  vec2 f = floor( mod( p, 4.0 ) );
  float x0 = mod( f.x, 2.0 );
  float y0 = mod( f.y, 2.0 );
  float x1 = floor( f.x * 0.5 );
  float y1 = floor( f.y * 0.5 );
  float b0 = mod( x0 + y0, 2.0 ) * 2.0 + y0;
  float b1 = mod( x1 + y1, 2.0 ) * 2.0 + y1;
  return ( b0 * 4.0 + b1 + 0.5 ) / 16.0;
}
`;

const FRAG_COLOR = /* glsl */ `
#include <color_fragment>
if ( uOccActive > 0.001 ) {
  vec3 occSeg = uOccTarget - uOccCam;
  float occLenSq = max( dot( occSeg, occSeg ), 1.0 );
  float occT = dot( vOccWorldPos - uOccCam, occSeg ) / occLenSq;
  if ( occT > -0.02 && occT < 0.98 ) {
    float occTc = clamp( occT, 0.0, 1.0 );
    vec3 occClosest = uOccCam + occSeg * occTc;
    float occDist = length( vOccWorldPos - occClosest );
    float occConeR = mix( uOccRadius * 0.7, uOccRadius, occTc );
    float occRadial = 1.0 - smoothstep( occConeR * 0.45, occConeR, occDist );
    float occAxial = smoothstep( -0.02, 0.06, occT ) * smoothstep( 0.98, 0.80, occT );
    float occFade = occRadial * occAxial * uOccActive;
    if ( occFade > 0.001 ) {
      float occAlpha = mix( 1.0, uOccMinAlpha, occFade );
      if ( occAlpha < occBayer4x4( gl_FragCoord.xy ) ) discard;
      diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.86, 0.93, 0.99 ), occFade * 0.28 );
    }
  }
}
`;

/**
 * Patches a `MeshLambertMaterial` (textured or plain building) with a world-space camera-to-target
 * sightline cutout using ordered 4×4 Bayer dithering so blocking buildings smoothly turn
 * semi-transparent while preserving exact Z-buffer sorting for all solid buildings.
 */
export function applyBuildingOccluder(material: THREE.MeshLambertMaterial): THREE.MeshLambertMaterial {
  material.customProgramCacheKey = () => 'building-occluder-v1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uOccActive = BUILDING_OCCLUDER_UNIFORMS.uOccActive;
    shader.uniforms.uOccCam = BUILDING_OCCLUDER_UNIFORMS.uOccCam;
    shader.uniforms.uOccTarget = BUILDING_OCCLUDER_UNIFORMS.uOccTarget;
    shader.uniforms.uOccRadius = BUILDING_OCCLUDER_UNIFORMS.uOccRadius;
    shader.uniforms.uOccMinAlpha = BUILDING_OCCLUDER_UNIFORMS.uOccMinAlpha;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', VERT_HEADER)
      .replace('#include <project_vertex>', VERT_PROJECT);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', FRAG_HEADER)
      .replace('#include <color_fragment>', FRAG_COLOR);
  };
  material.needsUpdate = true;
  return material;
}
